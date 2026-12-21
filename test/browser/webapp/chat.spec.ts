// 40-11-01 RED→GREEN tracer: accepted browser text → one lazy ACP session →
// incremental shared semantic stream. Real HTTP/WS/Chromium against the real
// server and a real stdio agent (installedSmokeAgent). Acceptance identity is
// captured before any await; late receipts never clear newer input; busy
// submissions queue in acceptance order and drain one per settlement; page
// close never kills the live chat.
import { expect } from "@playwright/test";
import { mkdtemp, writeFile, readFile, realpath } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openChat as openChatShared } from "./support/openChat";
import { startServerWith, test } from "./support/serverHarness";
import { statusText } from "../support/messageBar";
import { receiptServer as sharedReceiptServer } from "./support/receiptAgentServer";
import { createMarkerReader } from "../../support/serverWaits.js";
import { SMOKE_AGENT } from "../../support/smokeAgents.js";


/** 51-10: the receipt agent definition with a controllable `hold` release gate. */
const receiptServer = () => sharedReceiptServer({ configPrefix: "acp-chat-receipt-", projectPrefix: "acp-project-" });

async function smokeServer(opts: { args?: string[]; env?: Record<string, string> } = {}) {
  const configDir = await mkdtemp(join(tmpdir(), "acp-chat-"));
  const configPath = join(configDir, "agents.json");
  const markerPath = join(configDir, "smoke-marker.log");
  const project = await realpath(await mkdtemp(join(tmpdir(), "acp-project-")));
  await writeFile(configPath, JSON.stringify({
    smoke: {
      command: process.execPath,
      args: [SMOKE_AGENT, ...(opts.args ?? [])],
      displayName: "Smoke Agent",
      env: { SMOKE_MARKER: markerPath, ...(opts.env ?? {}) },
    },
  }));
  const markerLines = createMarkerReader(markerPath);
  const server = await startServerWith({ env: { SCHALTPULT_CONFIG: configPath } });
  return { server, project, markerLines, dispose: () => server.dispose() };
}

async function openChat(page: import("@playwright/test").Page, ctx: { server: { url: string }; project: string }): Promise<void> {
  await openChatShared(page, ctx.server.url, ctx.project);
}

const composer = (page: import("@playwright/test").Page) => page.locator("textarea[data-role='composer-input']");
const send = async (page: import("@playwright/test").Page, text: string) => {
  await composer(page).fill(text);
  await composer(page).press("Enter");
};

test("first send streams the real semantic output through exactly one lazy session", async ({ page }) => {
  const ctx = await smokeServer();
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  try {
    await openChat(page, ctx);
    // 50-01: the cluster is mounted as soon as the bar exists. This agent
    // advertises no options before its first session response; once the
    // session is ready the refreshed bar renders no pending note (R2-1, F4),
    // no opener and no picker; controls and the opener appear only once an
    // authoritative response advertises options.
    await expect(page.locator("#app [data-role='status-bar']")).toHaveCount(1);
    await expect(page.locator("#app [data-role='ctx-footer']")).toHaveCount(1);
    await expect(page.locator("#app .status-controls")).toHaveCount(1);
    await expect(composer(page)).toBeEnabled();
    await expect(page.locator("#app .status-controls .pending-note")).toHaveCount(0);
    await expect(page.locator("#app [data-role='options-opener']")).toHaveCount(0);
    expect((await ctx.markerLines()).filter(l => l === "session-new")).toHaveLength(0);
    await send(page, "hello agent");
    // incremental semantic stream: both chunks render as real message rows
    await expect(page.locator("#app .row.md", { hasText: "Smoke stream 1." })).toHaveCount(1);
    await expect(page.locator("#app .row.md", { hasText: "Smoke stream 2." })).toHaveCount(1);
    // the accepted send consumed the draft (verbatim echo row + empty composer)
    await expect(page.locator("#app .row.user", { hasText: "hello agent" })).toHaveCount(1);
    await expect(composer(page)).toHaveValue("");
    // exactly one lazy session/new
    await expect(async () => {
      expect((await ctx.markerLines()).filter(l => l === "session-new")).toHaveLength(1);
    }).toPass();
    // a second turn reuses the session — no second session/new, no duplicate
    await expect(page.locator("[data-role='composer-btn']")).toBeEnabled();
    await send(page, "second turn");
    await expect(page.locator("#app .row.user", { hasText: "second turn" })).toHaveCount(1);
    await expect(page.locator("#app .row.md", { hasText: "Smoke stream 1." })).toHaveCount(2);
    await expect(async () => {
      expect((await ctx.markerLines()).filter(l => l === "session-new")).toHaveLength(1);
    }).toPass();
    expect(errors).toEqual([]);
  } finally { await ctx.dispose(); }
});

test("a receipt arriving after newer typing never clears the newer draft", async ({ page }) => {
  const ctx = await smokeServer({ env: { SMOKE_DELAY_NEW_MS: "1500" } });
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  try {
    await openChat(page, ctx);
    await send(page, "slow first send");
    // newer typing while session/new is still in flight
    await composer(page).fill("newer draft content");
    await expect(page.locator("#app .row.md", { hasText: "Smoke stream 2." })).toHaveCount(1);
    await expect(async () => {
      expect((await ctx.markerLines()).filter(l => l === "session-new")).toHaveLength(1);
    }).toPass();
    // the newer text survived the late receipt — nothing re-injected it
    await expect(composer(page)).toHaveValue("newer draft content");
    expect(errors).toEqual([]);
  } finally { await ctx.dispose(); }
});

test("page close before the session/new response keeps the live chat running", async ({ page }) => {
  const ctx = await smokeServer({ env: { SMOKE_DELAY_NEW_MS: "4000" } });
  try {
    await openChat(page, ctx);
    await send(page, "orphaned send");
    await composer(page).blur();
    await page.close(); // drops only the browser connection
    await expect(async () => {
      const lines = await ctx.markerLines();
      expect(lines).toContain("session-new");
      expect(lines).toContain("prompt-done");
    }).toPass({ timeout: 15_000 });
  } finally { await ctx.dispose(); }
});

test("busy submissions queue in acceptance order and drain one per settlement", async ({ page }) => {
  const ctx = await receiptServer();
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  const queueItems = page.locator("[data-role='queue-preview'] .queue-item");
  const chip = page.locator(".composer-pending-chip");
  const queueLive = page.locator("[data-role='queue-live']");
  const promptStarts = async (): Promise<string[]> =>
    (await ctx.markerLines()).filter(line => line.startsWith("prompt-start:"));
  try {
    await openChat(page, ctx);
    await expect(page.locator("[data-role='composer-btn']")).toBeEnabled({ timeout: 30_000 });

    // The first prompt is held by the agent, so the turn stays running.
    await send(page, "hold first");
    await expect.poll(async () => promptStarts()).toEqual(["prompt-start:hold first"]);
    await expect(composer(page)).toHaveValue(""); // cleared only on acceptance

    // Busy sends are accepted and queued by the host, never refused.
    await send(page, "second");
    await expect(composer(page)).toHaveValue("");
    await expect(queueItems).toHaveCount(1);
    await expect(chip).toHaveText("1 queued");
    await expect(queueLive).toHaveText("Added to the queue. 1 queued.");

    await send(page, "third");
    await expect(composer(page)).toHaveValue("");
    await expect(queueItems).toHaveCount(2);
    await expect(page.locator("[data-role='queue-preview'] .queue-text")).toHaveText(["second", "third"]);
    await expect(chip).toHaveText("2 queued");
    await expect(queueLive).toHaveText("Added to the queue. 2 queued.");

    // One per settlement, in acceptance order, no duplicate and no reorder.
    await ctx.release();
    await expect.poll(async () => promptStarts()).toEqual([
      "prompt-start:hold first",
      "prompt-start:second",
      "prompt-start:third",
    ]);
    await expect(page.locator("#app [data-role='timeline']")).toContainText("Receipt smoke stream.");
    await expect(queueItems).toHaveCount(0);
    await expect(chip).toBeHidden();
    expect(errors).toEqual([]);
  } finally { await ctx.dispose(); }
});

test("a long queued prompt stays a bounded 2-line preview and expands on demand", async ({ page }) => {
  test.setTimeout(120_000);
  const ctx = await receiptServer();
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  const tail = "TAIL-END-OF-LONG-QUEUED-PROMPT";
  const longPrompt = `first line ${"alpha beta ".repeat(30)}\nsecond line ${"gamma delta ".repeat(20)}\n${tail}`;
  const strip = page.locator("[data-role='queue-preview']");
  const text = strip.locator(".queue-text");
  const show = strip.locator(".queue-item .queue-show");
  const full = strip.locator(".queue-full-text");
  const promptStarts = async (): Promise<string[]> =>
    (await ctx.markerLines()).filter(line => line.startsWith("prompt-start:"));
  try {
    await page.setViewportSize({ width: 1440, height: 900 });
    await openChat(page, ctx);
    await expect(page.locator("[data-role='composer-btn']")).toBeEnabled({ timeout: 30_000 });
    await send(page, "hold first");
    await expect.poll(promptStarts).toEqual(["prompt-start:hold first"]);
    expect(longPrompt.length).toBeGreaterThan(600);

    await send(page, longPrompt);
    await expect(strip.locator(".queue-item")).toHaveCount(1);
    expect(await text.evaluate(el => el.textContent ?? "")).not.toContain(tail);

    const preview = await page.evaluate(() => {
      const stripEl = document.querySelector<HTMLElement>("[data-role='queue-preview']")!;
      const textEl = stripEl.querySelector<HTMLElement>(".queue-text")!;
      return {
        textHeight: textEl.getBoundingClientRect().height,
        lineHeight: Number.parseFloat(getComputedStyle(textEl).lineHeight),
        stripHeight: stripEl.getBoundingClientRect().height,
      };
    });
    expect(preview.lineHeight).toBeGreaterThan(0);
    expect(preview.textHeight, "the preview is clamped to at most two lines")
      .toBeLessThanOrEqual(preview.lineHeight * 2 + 1);
    expect(preview.stripHeight, "the collapsed strip keeps its 96px cap").toBeLessThanOrEqual(96);

    await show.click();
    await expect(full).toBeVisible();
    await expect(text, "the expanded full text replaces the clamped row preview").toHaveCount(0);
    expect(await full.evaluate(el => el.textContent ?? "")).toBe(longPrompt);
    await expect(full).toContainText(tail);
    const expanded = await page.evaluate(() => {
      const stripEl = document.querySelector<HTMLElement>("[data-role='queue-preview']")!;
      return {
        stripHeight: stripEl.getBoundingClientRect().height,
        expanded: stripEl.dataset.expanded,
        cap: Math.min(window.innerHeight * 0.4, 320),
      };
    });
    expect(expanded.expanded).toBe("true");
    expect(expanded.stripHeight, "the expanded strip stays under its bounded cap")
      .toBeLessThanOrEqual(expanded.cap + 1);

    await show.click();
    await expect(full).toHaveCount(0);
    await expect(text, "collapsing restores the clamped preview").toHaveCount(1);
    const collapsed = await page.evaluate(() => {
      const stripEl = document.querySelector<HTMLElement>("[data-role='queue-preview']")!;
      return {
        stripHeight: stripEl.getBoundingClientRect().height,
        expanded: stripEl.dataset.expanded,
      };
    });
    expect(collapsed.expanded, "collapse clears the expanded cap").toBeUndefined();
    expect(collapsed.stripHeight, "the strip returns to its 96px cap").toBeLessThanOrEqual(96);

    await ctx.release();
    expect(errors).toEqual([]);
  } finally {
    await ctx.release().catch(() => {});
    await ctx.dispose();
  }
});

test("the shared semantic corpus streams in exact order and survives a snapshot reload", async ({ page }) => {
  const ctx = await smokeServer();
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  try {
    await openChat(page, ctx);
    // host-fact composer precedence: a plain running turn has no composer
    // line — the chat head's state chip already names it
    await composer(page).fill("corpus: run 🎉");
    await composer(page).press("Enter");
    await expect(page.locator("[data-role='composer-btn']")).toHaveAttribute("data-action", "stop");
    await expect(page.locator(".composer-reason")).toBeHidden();
    // verbatim unicode echo, thought, plan, fenced markdown, tool, tail
    await expect(page.locator("#app .row.user", { hasText: "corpus: run 🎉" })).toHaveCount(1);
    await expect(page.locator("#app .row.thought", { hasText: "Thinking 🤔 début" })).toHaveCount(1);
    const plan = page.locator("#app .row.plan");
    await expect(plan).toHaveCount(1);
    await expect(plan.locator(".plan-entry").nth(0)).toContainText("run-a --flag é");
    await expect(plan.locator(".plan-entry")).toHaveCount(2);
    await expect(page.locator("#app .row.md pre code", { hasText: 'const x = "fenced 🎉";' })).toHaveCount(1);
    await expect(page.locator("#app .row.md", { hasText: "plain tail ¹²³" })).toHaveCount(1);
    // UI refresh 3d: the user turn is a right-aligned bubble, and the agent's
    // fenced block carries the Copy chrome (the browser-only presentation).
    const userRow = page.locator("#app .row.user", { hasText: "corpus: run 🎉" });
    const timeline = page.locator("#app [data-role='timeline']");
    const userBox = await userRow.boundingBox();
    const timelineBox = await timeline.boundingBox();
    expect(userBox, "the user row is laid out").not.toBeNull();
    expect(timelineBox, "the transcript is laid out").not.toBeNull();
    expect(
      timelineBox!.x + timelineBox!.width - (userBox!.x + userBox!.width),
      "the bubble hugs the transcript's right edge",
    ).toBeLessThanOrEqual(40);
    expect(
      userBox!.x - timelineBox!.x,
      "a short message never spans the transcript",
    ).toBeGreaterThan(timelineBox!.width / 3);
    const codeCopy = page.locator("#app .row.md .code-block .code-copy");
    await expect(codeCopy).toHaveCount(1);
    await expect(codeCopy).toHaveText("Copy");
    await expect(page.locator("#app [data-tool-call-id='smoke-tool']")).toHaveCount(1);
    await expect(page.locator("#app [data-tool-call-id='smoke-tool']")).toContainText("Smoke tool");
    await expect(page.locator("#app .row.md", { hasText: "after tool" })).toHaveCount(1);
    // exact semantic order: user → thought → plan → md → tool → md tail
    const tokens = await page.locator("#app .row").evaluateAll(rows =>
      rows.map(r => Array.from((r as HTMLElement).classList)));
    const at = (token: string) => tokens.findIndex(list => list.includes(token));
    const userAt = at("user");
    const thoughtAt = at("thought");
    const planAt = at("plan");
    const toolAt = at("tool");
    expect(userAt).toBeGreaterThanOrEqual(0);
    expect(thoughtAt).toBeGreaterThan(userAt);
    expect(planAt).toBeGreaterThan(thoughtAt);
    expect(toolAt).toBeGreaterThan(planAt);
    // the turn settles (end_turn): the working reason disappears
    await expect(page.locator(".composer-reason")).toHaveText("");
    // snapshot reload equals the live projection
    const liveRows = await page.locator("#app .row").allTextContents();
    await page.reload();
    await expect(page.locator("#app")).toHaveAttribute("data-state", "authorized");
    await expect(page.locator("#app [data-role='timeline']")).toHaveCount(1);
    await expect(page.locator("#stop-chat")).toBeVisible();
    await expect(page.locator("#app .row.thought", { hasText: "Thinking 🤔 début" })).toHaveCount(1);
    const reloadedRows = await page.locator("#app .row").allTextContents();
    expect(reloadedRows).toEqual(liveRows);
    expect(errors).toEqual([]);
  } finally { await ctx.dispose(); }
});

test("a refreshed tab restores its project authority and can send again", async ({ page }) => {
  // 40-CR-01: a reload must restore the project selection, not just the chat
  // hint — otherwise every command (send, stop, answer, diagnostics) is
  // silently refused by the host authority.
  const ctx = await smokeServer();
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  try {
    await openChat(page, ctx);
    await send(page, "before reload");
    await expect(page.locator("#app .row.user", { hasText: "before reload" })).toHaveCount(1);
    await page.reload();
    await expect(page.locator("#app")).toHaveAttribute("data-state", "authorized");
    await expect(page.locator("#app [data-role='timeline']")).toHaveCount(1);
    await expect(page.locator("#stop-chat")).toBeVisible();
    // Wait for the first turn to settle: a busy send is refused by design.
    await expect(page.locator("[data-role='composer-btn']")).toBeEnabled();
    await expect(page.locator("#app .row.md", { hasText: "Smoke stream 1." })).toHaveCount(1);
    await expect(page.locator(".composer-reason")).toHaveText("");
    await send(page, "after reload");
    await expect(page.locator("#app .row.user", { hasText: "after reload" })).toHaveCount(1);
    await expect(async () => {
      expect((await ctx.markerLines()).filter(l => l.startsWith("prompt-start:after reload"))).toHaveLength(1);
    }).toPass();
    expect(errors).toEqual([]);
  } finally { await ctx.dispose(); }
});

type AcceptLoss = { streams: import("@playwright/test").WebSocketRoute[]; held?: import("@playwright/test").WebSocketRoute; dropped: boolean };

/** Proxy the stream and lose the acceptance receipt: the answer is dropped and
 * the socket closes, so the composer's round trip has no verdict. */
async function loseAcceptance(page: import("@playwright/test").Page): Promise<AcceptLoss> {
  const state: AcceptLoss = { streams: [], dropped: false };
  await page.routeWebSocket(/\/api\/stream$/, ws => {
    state.streams.push(ws);
    if (state.streams.length === 1) {
      const upstream = ws.connectToServer();
      ws.onMessage(message => upstream.send(message));
      upstream.onMessage(message => {
        const text = typeof message === "string" ? message : "";
        let frame: { t?: string; outcome?: string } | undefined;
        try { frame = JSON.parse(text) as { t?: string; outcome?: string }; } catch { frame = undefined; }
        if (frame?.t === "receipt" && frame.outcome === "accepted" && !state.dropped) {
          state.dropped = true;
          ws.close({ code: 1011, reason: "acceptance lost" });
          upstream.close();
          return;
        }
        ws.send(message);
      });
    } else {
      state.held = ws;
    }
  });
  return state;
}

test("acceptance backstop: a lost acceptance never duplicates the prompt and stays honest", async ({ page }) => {
  test.setTimeout(180_000);
  const ctx = await receiptServer();
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  const state = await loseAcceptance(page);
  const promptStarts = async (): Promise<string[]> =>
    (await ctx.markerLines()).filter(line => line.startsWith("prompt-start:"));
  try {
    await openChat(page, ctx);
    await expect(page.locator("[data-role='composer-btn']")).toBeEnabled({ timeout: 30_000 });
    // Record every status write: the unconfirmed sentence is one event that the
    // reconnect announcement later replaces on the same line.
    await page.evaluate(() => {
      const bar = document.querySelector("[data-role='message-bar']")!;
      const seen: string[] = [];
      (window as unknown as { __statuses: string[] }).__statuses = seen;
      new MutationObserver(() => {
        seen.push(bar.querySelector(".mbar-line .mbar-text:not(.mbar-quiet)")?.textContent ?? "");
      }).observe(bar, { childList: true, characterData: true, subtree: true });
    });

    await send(page, "accepted but dropped");
    await expect.poll(() => state.dropped, { timeout: 15_000 }).toBe(true);

    // The round trip has no verdict: the text stays and the sentence is honest.
    await expect.poll(() => page.evaluate(() => (window as unknown as { __statuses: string[] }).__statuses))
      .toContain("Acceptance was not confirmed. The message is still in the composer.");
    await expect(composer(page)).toHaveValue("accepted but dropped");
    await expect(page.locator(".composer")).toHaveAttribute("data-submission", "unconfirmed");

    await expect(page.locator("#app")).toHaveAttribute("data-connection", "reconnecting", { timeout: 10_000 });
    await expect.poll(() => state.held !== undefined, { timeout: 15_000 }).toBe(true);
    state.held!.connectToServer();
    await expect(page.locator("#app")).toHaveAttribute("data-connection", "live", { timeout: 20_000 });

    // Either the confirmed acceptance (cleared, announced) or the kept draft.
    await expect.poll(async () => {
      const value = await composer(page).inputValue();
      const status = await statusText(page);
      if (value === "" && status === "The message was accepted.") return "accepted";
      if (value === "accepted but dropped") return "kept";
      return "pending";
    }, { timeout: 20_000 }).not.toBe("pending");
    await expect(page.locator(".composer")).not.toHaveAttribute("data-submission", /pending|unconfirmed/);

    // Never a duplicate prompt: the agent saw this text at most once.
    const starts = (await promptStarts()).filter(line => line === "prompt-start:accepted but dropped");
    expect(starts.length).toBeLessThanOrEqual(1);
    expect(errors).toEqual([]);
  } finally { await ctx.dispose(); }
});
