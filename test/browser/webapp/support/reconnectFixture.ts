// Shared fixture for the browser resume/reconnect specs: the real resume server,
// frame helpers and the stream proxy used to withhold/duplicate/answer frames.
import { expect, type Page } from "@playwright/test";
import { receivedFrames as sharedReceivedFrames } from "./frames";
import { agentServer } from "./agentServer";
import { timeline } from "./readPosition";
import { SMOKE_AGENT_NAME } from "../../support/agents.js";
import { SMOKE_AGENT } from "../../../support/smokeAgents.js";

export const resumeServer = () => agentServer({
  configPrefix: "acp-reconnect-",
  projectPrefix: "acp-project-",
  // The form capability is the 43-05 construction seam; the shipped literal
  // is the same for the real browser.
  scriptArgs: ["--port", "0", "--elicit", "form"],
  marker: { fileName: "smoke-marker.log", envName: "SMOKE_MARKER" },
  agents: [
    { key: "smoke", displayName: SMOKE_AGENT_NAME, args: [SMOKE_AGENT] },
    // 49-12: a never-granted agent definition so a consent surface can stay unanswered.
    { key: "smoke2", displayName: "Smoke Agent Two", args: [SMOKE_AGENT] },
  ],
});

export type Ctx = Awaited<ReturnType<typeof resumeServer>>;
export type WireFrame = { command?: string; [key: string]: unknown };

export const formCard = (page: Page) => page.locator("#app [data-role='elicitation-card']").filter({ hasText: "Smoke elicitation form" }).first();
export const noteField = (page: Page) => formCard(page).locator("input[data-field-name='note']");

/** Commands a non-live tab must never emit (UI-SPEC §7.3). */
export const COMMAND_COMMANDS = new Set([
  "chat/send",
  "chat/draft",
  "chat/permission-answer",
  "chat/elicitation-answer",
  "chat/stop",
  "chat/close-stop",
  "chat/close-keep",
  "chat/cancel-turn",
  "overview/activate",
  "overview/close-request",
  "consent/accept",
  "tab/duplicate",
  "receipt/restore",
]);

export function commandFrames(frames: WireFrame[], from: number): string[] {
  return frames.slice(from)
    .map(frame => frame.command)
    .filter((command): command is string => typeof command === "string" && COMMAND_COMMANDS.has(command));
}

export async function rowVisible(page: Page, id: string): Promise<boolean> {
  return timeline(page).evaluate((el, itemId) => {
    const row = el.querySelector(`[data-id="${CSS.escape(itemId)}"]`);
    if (row === null) return false;
    const box = row.getBoundingClientRect();
    const view = el.getBoundingClientRect();
    return box.bottom > view.top + 1 && box.top < view.bottom - 1;
  }, id);
}

export async function answerMarker(ctx: Ctx): Promise<Record<string, unknown> | undefined> {
  const line = (await ctx.markerLines()).find(l => l.startsWith("elicitation-answer:"));
  if (line === undefined) return undefined;
  return JSON.parse(line.slice("elicitation-answer:".length)) as Record<string, unknown>;
}

export const receivedFrames = (page: Page): WireFrame[] => sharedReceivedFrames<WireFrame>(page);

export const STALE_COPY = "This conversation could not be refreshed. Reload the page to continue.";

export const parseFrame = (message: string | Buffer): WireFrame | undefined => {
  try {
    const value = JSON.parse(message.toString()) as unknown;
    return value !== null && typeof value === "object" ? (value as WireFrame) : undefined;
  } catch { return undefined; }
};

/** A root timeline append (the only op carrying a stable row id). */
export const isRootAppend = (frame: WireFrame): boolean => {
  if (frame.t !== "op" || frame.childId !== undefined) return false;
  const op = frame.op as { kind?: unknown; item?: { id?: unknown } } | undefined;
  return op?.kind === "append" && typeof op.item?.id === "string";
};

export type ProxyRules = {
  /** Withhold a server frame from the page. */
  drop?: (frame: WireFrame) => boolean;
  /** Deliver a server frame to the page twice. */
  duplicate?: (frame: WireFrame) => boolean;
  /** Answer a page command here instead of forwarding it upstream. */
  answer?: (frame: WireFrame) => Record<string, unknown>[] | undefined;
};

/** Full-duplex proxy: every frame crosses the edge unless a rule stops,
 * doubles or replaces it. */
export async function proxyStream(page: Page, rules: ProxyRules): Promise<void> {
  await page.routeWebSocket(/\/api\/stream$/, ws => {
    const server = ws.connectToServer();
    ws.onMessage(message => {
      const frame = parseFrame(message);
      const answers = frame === undefined ? undefined : rules.answer?.(frame);
      if (answers !== undefined) {
        for (const answer of answers) ws.send(JSON.stringify(answer));
        return;
      }
      server.send(message);
    });
    server.onMessage(message => {
      const frame = parseFrame(message);
      if (frame !== undefined && rules.drop?.(frame) === true) return;
      ws.send(message);
      if (frame !== undefined && rules.duplicate?.(frame) === true) ws.send(message);
    });
  });
}

export const SUPERSEDED_COPY = "Read-only: a newer connection took over this tab.";
export const EVICTED_COPY = "This tab's saved context was released. The view starts fresh.";

/** This document's stored resume token and bound project, in memory only. */
export async function resumeIdentity(page: Page): Promise<{ projectId: string; token: string }> {
  const identity = await page.evaluate(() => {
    const projectId = document.getElementById("app")?.getAttribute("data-project") ?? "";
    let token = "";
    try {
      const parsed: unknown = JSON.parse(sessionStorage.getItem("schaltpult.resume") ?? "[]");
      if (Array.isArray(parsed)) {
        const entry = parsed.find(item => typeof item === "object" && item !== null && (item as { projectId?: unknown }).projectId === projectId);
        const value = (entry as { token?: unknown } | undefined)?.token;
        if (typeof value === "string") token = value;
      }
    } catch { /* storage is a hint */ }
    return { projectId, token };
  });
  expect(identity.projectId).not.toBe("");
  expect(identity.token).not.toBe("");
  return identity;
}
