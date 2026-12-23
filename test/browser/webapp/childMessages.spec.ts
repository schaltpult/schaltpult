// 56-08 (SUB-10, SUB-05, SUB-07, AC-12, UI-SPEC §7.2/§7.3/§10): directed
// messages, revalidated counterpart links, the restricted child shell and the
// work-state matrix in real Chromium against the real built server and bundle.
// No DOM stubs, no route interception.
import { expect, type Page } from "@playwright/test";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sentFrames } from "./support/frames";
import { startServerWith, test } from "./support/serverHarness";
import { tokenColor } from "./support/styles";
import { card, designation, openRoot } from "./support/childPage";
import { createMarkerReader } from "../../support/serverWaits.js";

const SUBAGENT_AGENT = join(process.cwd(), "test/browser/webapp/support/subagentSmokeAgent.ts");

type WireFrame = { command?: string; [key: string]: unknown };

async function childServer() {
  const configDir = await mkdtemp(join(tmpdir(), "acp-child-messages-"));
  const configPath = join(configDir, "agents.json");
  const markerPath = join(configDir, "subagent-marker.log");
  const project = await mkdtemp(join(tmpdir(), "acp-child-messages-project-"));
  await writeFile(configPath, JSON.stringify({
    smoke: {
      command: process.execPath,
      args: [SUBAGENT_AGENT],
      displayName: "Subagent Agent",
      env: { SUB_MARKER: markerPath, UPLOAD_MARKER: markerPath },
    },
  }));
  const server = await startServerWith({ env: { SCHALTPULT_CONFIG: configPath } });
  const markerLines = createMarkerReader(markerPath);
  return {
    server,
    project,
    markerLines,
    closes: async (): Promise<void> => { /* sessions are never closed here */ },
    dispose: () => server.dispose(),
  };
}

type Ctx = Awaited<ReturnType<typeof childServer>>;

const composer = (page: Page) => page.locator("textarea[data-role='composer-input']");
const timeline = (page: Page) => page.locator("[data-role='timeline']");
const breadcrumb = (page: Page) => page.locator("[data-role='child-breadcrumb'] .crumb");
const childRow = (page: Page, title: string) =>
  card(page).locator(".card-children .child-row").filter({
    has: page.locator(".child-title", { hasText: new RegExp(`^${title.replace(/[()]/g, "\\$&")}$`) }),
  });
const rowState = (page: Page, title: string) => childRow(page, title).locator(".child-state");
const directedRows = (page: Page) => page.locator("[data-role='timeline'] .row.directed");

const navigationLines = (lines: readonly string[]): string[] =>
  lines.filter(line => line.startsWith("session-new")
    || line.startsWith("session-load")
    || line.startsWith("session-resume")
    || line.startsWith("prompt-start"));

/** Every client command this surface may legitimately emit (no client-decided
 * authority, no child content and no participant/session ids). */
const KNOWN_COMMANDS = new Set([
  "projects/feed-subscribe",
  "welcome/click",
  "consent/accept",
  "webview/ready",
  "roots/ack",
  "receipt/ack",
  "chat/anchor",
  "chat/draft",
  "chat/send",
  "chat/stop",
  "chat/partial-form",
  "overview/activate",
  "overview/close-request",
  "overview/close-confirm",
  "overview/select-child",
  "overview/toggle-expand",
  "overview/toggle-idle-group",
  "overview/next-input",
  "child/select",
  "child/cancel-work",
  "directed/open",
  "child/viewport",
]);

async function send(page: Page, text: string): Promise<void> {
  await composer(page).fill(text);
  await composer(page).press("Enter");
}

async function openChild(page: Page, title: string): Promise<void> {
  await expect(childRow(page, title)).toBeVisible({ timeout: 30_000 });
  await childRow(page, title).locator(".child-row-main").click();
  await expect(designation(page)).toHaveText(`Subagent · ${title}`, { timeout: 20_000 });
}

async function backToRoot(page: Page): Promise<void> {
  await breadcrumb(page).first().click();
  await expect(designation(page)).toHaveCount(0, { timeout: 20_000 });
}

test("directed reports render as host-labeled rows and only the host-revalidated counterpart opens", async ({ page }) => {
  test.setTimeout(240_000);
  const ctx = await childServer();
  const sent = sentFrames<WireFrame>(page);
  const pageErrors: string[] = [];
  const consoleErrors: string[] = [];
  page.on("pageerror", error => pageErrors.push(error.message));
  page.on("console", message => { if (message.type() === "error") consoleErrors.push(message.text()); });
  try {
    await openRoot(page, ctx);
    await send(page, "child:message");

    // One row per message id — the same-id upsert and the chunk patch it.
    await expect(directedRows(page)).toHaveCount(4, { timeout: 30_000 });
    const report = directedRows(page).filter({ hasText: "Researcher report v2 (appended)" });
    await expect(report).toHaveCount(1);
    await expect(report.locator(".directed-link")).toHaveText("From Researcher");
    // Conflicting references keep the content, lose the link.
    const conflict = directedRows(page).filter({ hasText: "Conflicting references" });
    await expect(conflict.locator(".directed-link")).toHaveCount(0);
    // An unannounced sender renders its raw id, never a roster name.
    const unknown = directedRows(page).filter({ hasText: "Unannounced report" });
    await expect(unknown.locator(".directed-label")).toHaveText("From smoke-child-ghost");
    await expect(unknown.locator(".directed-link")).toHaveCount(0);
    // A child↔child exchange on the root transcript is not a root link either.
    const peer = directedRows(page).filter({ hasText: "Peer report" });
    await expect(peer.locator(".directed-label")).toHaveText("Inter-session message");
    await expect(peer.locator(".directed-link")).toHaveCount(0);

    // The click carries row identity only and the host resolves the target.
    const markersBefore = navigationLines(await ctx.markerLines()).length;
    const sentFrom = sent.length;
    await report.locator(".directed-link").click();
    await expect(designation(page)).toHaveText("Subagent · Researcher", { timeout: 20_000 });
    expect(navigationLines(await ctx.markerLines()).length).toBe(markersBefore);
    expect(sent.slice(sentFrom).map(frame => frame.command)).toContain("directed/open");
    const directedOpen = sent.slice(sentFrom).find(frame => frame.command === "directed/open");
    expect(Object.keys(directedOpen ?? {}).sort()).toEqual(["chatId", "command", "messageId", "projectId"]);

    // A root→child report on the child's own transcript links back to the root.
    await expect(timeline(page)).toContainText("Root note to the researcher", { timeout: 20_000 });
    const childNote = page.locator("[data-role='timeline'] .row.directed").filter({ hasText: "Root note to the researcher" });
    await expect(childNote.locator(".directed-link")).toHaveText("From Root conversation");
    const childSentFrom = sent.length;
    await childNote.locator(".directed-link").click();
    await expect(designation(page)).toHaveCount(0, { timeout: 20_000 });
    expect(sent.slice(childSentFrom).map(frame => frame.command)).toContain("child/select");

    for (const frame of sent.filter(entry => typeof entry.command === "string")) {
      expect(KNOWN_COMMANDS.has(frame.command as string), String(frame.command)).toBe(true);
    }
    expect(pageErrors).toEqual([]);
    expect(consoleErrors).toEqual([]);
  } finally {
    await ctx.dispose();
  }
});

test("the child frame carries no root surfaces and the root draft is untouched", async ({ page }) => {
  test.setTimeout(240_000);
  const ctx = await childServer();
  const pageErrors: string[] = [];
  const consoleErrors: string[] = [];
  page.on("pageerror", error => pageErrors.push(error.message));
  page.on("console", message => { if (message.type() === "error") consoleErrors.push(message.text()); });
  try {
    await openRoot(page, ctx);
    await send(page, "child:message");
    await expect(directedRows(page)).toHaveCount(4, { timeout: 30_000 });
    // A typed-but-unsent root draft must survive the displayed-child detour.
    await composer(page).fill("root draft kept");
    await openChild(page, "Researcher");

    // UI-SPEC §7.2: every prompt-affecting surface is physically absent.
    for (const selector of [
      "[data-role='composer']",
      "[data-role='composer-input']",
      "[data-role='composer-btn']",
      "[data-role='composer-attach']",
      "[data-role='queue-preview']",
      "[data-role='slash-popup']",
      "[data-role='options-opener']",
      "[data-role='options-panel']",
      "[data-role='status-bar']",
      "input[type='file']",
    ]) {
      await expect(page.locator(selector), selector).toHaveCount(0);
    }
    await expect(page.locator("[data-role='timeline'][aria-label='Subagent conversation']")).toBeVisible();

    // The root draft, queue and title survive the displayed-child detour.
    await backToRoot(page);
    await expect(composer(page)).toHaveValue("root draft kept");
    expect(pageErrors).toEqual([]);
    expect(consoleErrors).toEqual([]);
  } finally {
    await ctx.dispose();
  }
});

test("every work-state discriminator is its own host label and root completion infers nothing", async ({ page }) => {
  test.setTimeout(300_000);
  const ctx = await childServer();
  const pageErrors: string[] = [];
  const consoleErrors: string[] = [];
  page.on("pageerror", error => pageErrors.push(error.message));
  page.on("console", message => { if (message.type() === "error") consoleErrors.push(message.text()); });
  try {
    await openRoot(page, ctx);
    await send(page, "child:states");
    await expect(rowState(page, "Researcher")).toHaveText("Running", { timeout: 30_000 });

    const steps: { prompt: string; label: string }[] = [
      { prompt: "child:step", label: "Needs input" },
      { prompt: "child:step", label: "Idle · finished" },
      { prompt: "child:step", label: "Idle · error" },
      { prompt: "child:step", label: "Idle · cancelled" },
      { prompt: "child:step", label: "Idle · max tokens" },
      // A late stream chunk after idle changes content, never the state word.
      { prompt: "child:step", label: "Idle · max tokens" },
      { prompt: "child:step", label: "Unknown" },
      { prompt: "child:step", label: "Unrecognized" },
      { prompt: "child:step", label: "Idle · exploded" },
      { prompt: "child:step", label: "Unconfirmed" },
      // A sibling's idle and another late chunk infer nothing for this child.
      { prompt: "child:step", label: "Unconfirmed" },
    ];
    for (const step of steps) {
      await send(page, step.prompt);
      await expect(rowState(page, "Researcher")).toHaveText(step.label, { timeout: 30_000 });
      if (step.label === "Idle · error") {
        // 56-19 (UI-SPEC §5/§14.4): the reported-error word names the error
        // token, and forced colors keeps it on CanvasText.
        const errorRow = childRow(page, "Researcher");
        const errorColor = await tokenColor(page, "--vscode-errorForeground");
        await expect(errorRow).toHaveClass(/error/);
        await expect(errorRow.locator(".child-state")).toHaveCSS("color", errorColor);
        await page.emulateMedia({ forcedColors: "active" });
        const canvasText = await page.evaluate(() => {
          const probe = document.createElement("span");
          probe.style.color = "CanvasText";
          document.body.appendChild(probe);
          const value = getComputedStyle(probe).color;
          probe.remove();
          return value;
        });
        await expect(errorRow.locator(".child-state")).toHaveCSS("color", canvasText);
        await page.emulateMedia({ forcedColors: "none" });
      }
      // The root's own turn completion is not a child state fact.
      await expect(card(page).locator(".card-state")).toHaveText("Ready", { timeout: 30_000 });
      await expect(rowState(page, "Researcher")).toHaveText(step.label);
    }

    // The reported error outcome is the host's error tag, not a string heuristic.
    await send(page, "child:step");
    await expect(rowState(page, "Researcher")).toHaveText("Unconfirmed", { timeout: 30_000 });
    expect(pageErrors).toEqual([]);
    expect(consoleErrors).toEqual([]);
  } finally {
    await ctx.dispose();
  }
});
