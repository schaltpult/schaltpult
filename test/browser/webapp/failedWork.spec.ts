// 51-09 (FAIL-01..03, QUEUE-02/04, UI-SPEC §7-§12): real-Chromium evidence for
// the shared `Failed to send` workflow — frame routing, recovery destinations,
// conflict and discard, the stop sentence and reconnect reconciliation.
// Real server + real stdio agent; no DOM stubs.
import { expect, type BrowserContext, type Page, type WebSocketRoute } from "@playwright/test";
import { receivedFrames as sharedReceivedFrames, sentFrames, type WireFrame } from "./support/frames";
import { openChat as openChatShared, openProject } from "./support/openChat";
import { mkdtemp, writeFile, readFile, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startServerWith, test } from "./support/serverHarness";
import { expectStatusNot, statusLine } from "../support/messageBar";
import { createMarkerReader } from "../../support/serverWaits.js";

const SMOKE_AGENT = join(process.cwd(), "test/browser/webapp/support/receiptSmokeAgent.ts");

/** One project, one receipt agent definition and two controllable answer gates. */
async function receiptServer(env: Record<string, string> = {}) {
  const configDir = await mkdtemp(join(tmpdir(), "acp-failed-work-"));
  const configPath = join(configDir, "agents.json");
  const markerPath = join(configDir, "smoke-marker.log");
  const releasePath = join(configDir, "release");
  const release2Path = join(configDir, "release2");
  const project = await realpath(await mkdtemp(join(tmpdir(), "acp-project-")));
  await writeFile(configPath, JSON.stringify({
    smoke: {
      command: process.execPath,
      args: [SMOKE_AGENT],
      displayName: "Receipt Agent",
      env: { SMOKE_MARKER: markerPath, SMOKE_RELEASE: releasePath, SMOKE_RELEASE_2: release2Path, ...env },
    },
  }));
  const server = await startServerWith({ env: { SCHALTPULT_CONFIG: configPath } });
  const markerLines = createMarkerReader(markerPath);
  return {
    server,
    project,
    markerLines,
    release: async (): Promise<void> => { await writeFile(releasePath, "go"); },
    hold: async (): Promise<void> => { await rm(releasePath, { force: true }); },
    release2: async (): Promise<void> => { await writeFile(release2Path, "go"); },
    dispose: () => server.dispose(),
  };
}

type Ctx = Awaited<ReturnType<typeof receiptServer>>;

const composer = (page: Page) => page.locator("textarea[data-role='composer-input']");
const failed = (page: Page) => page.locator("#failed-work");
const failedRows = (page: Page) => page.locator("#failed-work .failed-work-row");
const failedStatus = (page: Page) => page.locator("#failed-work-status");
const rejected = (page: Page) => page.locator("#rejected-work");
const deliveryNotice = (page: Page) => page.locator("#delivery-notice");

async function send(page: Page, text: string): Promise<void> {
  await composer(page).fill(text);
  await composer(page).press("Enter");
}

const receivedFrames = (page: Page): WireFrame[] => sharedReceivedFrames<WireFrame>(page);

const countCommand = (frames: WireFrame[], command: string, from = 0): number =>
  frames.slice(from).filter(frame => frame.command === command).length;

const promptStarts = async (ctx: Ctx): Promise<number> =>
  (await ctx.markerLines()).filter(line => line.startsWith("prompt-start:")).length;

const activeRole = (page: Page): Promise<string | null> =>
  page.evaluate(() => document.activeElement?.getAttribute("data-role") ?? null);

/** A second tab joins the live conversation the first tab already presents. */
async function joinExisting(context: BrowserContext, ctx: Ctx): Promise<Page> {
  const second = await context.newPage();
  await second.goto(ctx.server.url);
  await expect(second.locator("#app")).toHaveAttribute("data-state", "authorized");
  await openProject(second, second.url(), ctx.project);
  if (await second.locator("#shell-drawer").isVisible()) await second.locator("#shell-drawer-close").click();
  await expect(second.locator("#app [data-role='timeline']")).toHaveCount(1);
  await expect(second.locator("#stop-chat")).toBeVisible();
  return second;
}

test("direct failure recover: one shared row, no restore, and Recover fills this tab's empty composer", async ({ page }) => {
  test.setTimeout(120_000);
  const ctx = await receiptServer();
  const frames = sentFrames<WireFrame>(page);
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  try {
    await openChatShared(page, ctx.server.url, ctx.project);
    await expect(page.locator("[data-role='composer-btn']")).toBeEnabled({ timeout: 30_000 });

    await send(page, "refuse once");
    await expect(statusLine(page)).toHaveText("Sending…");
    await ctx.release();

    // One row, one announcement, and the inherited Phase 49 settles do not fire.
    await expect(failed(page)).toBeVisible({ timeout: 30_000 });
    await expect(failed(page)).toHaveAttribute("data-count", "1");
    await expect(failedRows(page)).toHaveCount(1);
    await expect(failedRows(page).first().locator(".failed-work-outcome")).toHaveText("Not delivered");
    await expect(failedRows(page).first().locator(".failed-work-preview")).toHaveText("refuse once");
    await expect(failedStatus(page)).toHaveText("A message failed to send. It is under Failed to send.");
    await expectStatusNot(page, "This message was not sent", { contains: true });
    await expect(rejected(page)).toBeHidden();
    await expect(deliveryNotice(page)).toBeHidden();
    await expect(composer(page)).toHaveValue("");

    // Full detail is verbatim.
    await failedRows(page).first().locator(".failed-work-detail").click();
    await expect(failedRows(page).first().locator(".failed-work-text")).toHaveText("refuse once");
    await expect(failedRows(page).first().locator(".failed-work-meaning")).toHaveText("The agent did not run this message.");

    // Privacy: no host identity or failed text in storage.
    const html = await page.content();
    expect(html).not.toContain("data-action-id");
    expect(html).not.toContain("data-item-id");
    expect(html).not.toContain("data-recovery-id");
    const storage = await page.evaluate(() => JSON.stringify(sessionStorage));
    expect(storage.includes("refuse once")).toBe(false);

    const promptsBefore = await promptStarts(ctx);
    await failedRows(page).first().locator(".failed-work-recover").click();

    await expect(composer(page)).toHaveValue("refuse once");
    await expect.poll(() => activeRole(page)).toBe("composer-input");
    await expect(failed(page)).toBeHidden();
    await expect(failedStatus(page)).toHaveText("Recovered the failed message into this tab's draft. It is not sent.");
    expect(await promptStarts(ctx)).toBe(promptsBefore);
    expect(errors).toEqual([]);
  } finally { await ctx.dispose(); }
});

test("conflict: Replace/Append/Cancel and Escape never commit without a choice", async ({ page }) => {
  test.setTimeout(120_000);
  const ctx = await receiptServer();
  const frames = sentFrames<WireFrame>(page);
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  try {
    await openChatShared(page, ctx.server.url, ctx.project);
    await expect(page.locator("[data-role='composer-btn']")).toBeEnabled({ timeout: 30_000 });

    // First failure, then a non-empty destination draft.
    await send(page, "refuse one");
    await ctx.release();
    await expect(failedRows(page)).toHaveCount(1, { timeout: 30_000 });
    await composer(page).fill("mine");
    await expect.poll(() => frames.some(f => f.command === "chat/draft" && f.text === "mine"), { timeout: 10_000 }).toBe(true);

    await failedRows(page).first().locator(".failed-work-recover").click();
    const conflict = failedRows(page).first().locator(".failed-work-conflict");
    await expect(conflict).toBeVisible();
    await expect(conflict.locator(".failed-work-conflict-heading")).toHaveText("This tab already has a draft");
    await expect.poll(() => activeRole(page)).toBeNull(); // focus is a button, not the composer
    await expect(conflict.locator(".failed-work-replace")).toBeFocused();
    // Nothing commits before a choice.
    expect(countCommand(frames, "failed/recover")).toBe(1);

    await conflict.locator(".failed-work-append").click();
    await expect(composer(page)).toHaveValue("mine\nrefuse one");
    await expect(failedStatus(page)).toHaveText("Appended the failed message to this tab's draft. It is not sent.");
    await expect(failedRows(page)).toHaveCount(0);

    // A second row: Escape cancels exactly like Cancel and never touches the running turn.
    await send(page, "refuse two");
    await expect(failedRows(page)).toHaveCount(1, { timeout: 30_000 });
    await composer(page).fill("blocking");
    await expect.poll(() => frames.some(f => f.command === "chat/draft" && f.text === "blocking"), { timeout: 10_000 }).toBe(true);
    const cancelsBefore = countCommand(frames, "chat/cancel-turn");
    await failedRows(page).first().locator(".failed-work-recover").click();
    await expect(failedRows(page).first().locator(".failed-work-conflict")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(failedRows(page).first().locator(".failed-work-conflict")).toBeHidden();
    await expect(failedStatus(page)).toHaveText("Recovery cancelled. The failed message and this tab's draft were not changed.");
    await expect(composer(page)).toHaveValue("blocking");
    expect(countCommand(frames, "chat/cancel-turn")).toBe(cancelsBefore);

    // Cancel is the same event with the same copy.
    await failedRows(page).first().locator(".failed-work-recover").click();
    await failedRows(page).first().locator(".failed-work-cancel").click();
    await expect(failedStatus(page)).toHaveText("Recovery cancelled. The failed message and this tab's draft were not changed.");
    await expect(composer(page)).toHaveValue("blocking");
    expect(errors).toEqual([]);
  } finally { await ctx.dispose(); }
});

test("discard: Keep cancels, Discard removes the row and announces once", async ({ page }) => {
  test.setTimeout(120_000);
  const ctx = await receiptServer();
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  try {
    await openChatShared(page, ctx.server.url, ctx.project);
    await expect(page.locator("[data-role='composer-btn']")).toBeEnabled({ timeout: 30_000 });
    await send(page, "refuse kill");
    await ctx.release();
    await expect(failedRows(page)).toHaveCount(1, { timeout: 30_000 });

    await failedRows(page).first().locator(".failed-work-discard").first().click();
    const confirm = failedRows(page).first().locator(".failed-work-confirm");
    await expect(confirm).toBeVisible();
    await expect(confirm.locator(".failed-work-confirm-prompt")).toHaveText("Discard this message? It cannot be recovered.");
    await confirm.locator(".failed-work-keep").click();
    await expect(failedStatus(page)).toHaveText("Discard cancelled. The failed message is still listed.");
    await expect(failedRows(page)).toHaveCount(1);

    await failedRows(page).first().locator(".failed-work-discard").first().click();
    await failedRows(page).first().locator(".failed-work-confirm .failed-work-discard").click();
    await expect(failedRows(page)).toHaveCount(0);
    await expect(failed(page)).toBeHidden();
    await expect(failedStatus(page)).toHaveText("Discarded the failed message.");
    expect(errors).toEqual([]);
  } finally { await ctx.dispose(); }
});

test("stopped: the stop queue sentence keeps failed rows and routing lands in retained work", async ({ page }) => {
  test.setTimeout(150_000);
  const ctx = await receiptServer();
  const frames = sentFrames<WireFrame>(page);
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  try {
    await openChatShared(page, ctx.server.url, ctx.project);
    await expect(page.locator("[data-role='composer-btn']")).toBeEnabled({ timeout: 30_000 });

    // One earlier failed row.
    await send(page, "refuse once");
    await ctx.release();
    await expect(failedRows(page)).toHaveCount(1, { timeout: 30_000 });

    // A running held turn and one still-queued message at stop time.
    await ctx.hold();
    await send(page, "hold running turn");
    await expect(page.locator("[data-role='composer-btn']")).toBeEnabled({ timeout: 20_000 });
    await send(page, "q x");
    await expect(page.locator("[data-role='queue-live']")).toHaveText("Added to the queue. 1 queued.", { timeout: 10_000 });

    await page.locator("#stop-chat").click();
    await page.locator("#stop-decision [data-role='stop-confirm']").click();

    // UI-SPEC §13 #7-#9, once.
    await expect(statusLine(page)).toHaveText(
      "Conversation stopped. Cleared 1 queued message. Failed messages are still available.",
      { timeout: 20_000 },
    );
    await expect(failed(page)).toBeVisible();
    await expect(failedRows(page)).toHaveCount(1);

    // Branch 3: the destination is this tab's retained unsent work.
    await failedRows(page).first().locator(".failed-work-recover").click();
    const stopped = page.locator("#stopped-work");
    await expect(stopped.locator("textarea[data-role='stopped-text']")).toHaveValue("refuse once");
    await expect(stopped.locator("[data-role='stopped-discard']")).toBeVisible();
    await expect(failedStatus(page)).toHaveText("Recovered the failed message into this tab's retained unsent work. It is not sent.");

    await stopped.locator("[data-role='stopped-discard']").click();
    await expect(stopped.locator("textarea[data-role='stopped-text']")).toHaveCount(0);
    await expect(stopped.locator("[data-role='stopped-empty']")).toBeVisible();
    await expect(failedStatus(page)).toHaveText("Discarded this tab's retained unsent work.");
    await expect.poll(() => page.evaluate(() => document.activeElement?.id ?? "")).toBe("new-conversation");
    expect(errors).toEqual([]);
  } finally { await ctx.dispose(); }
});

test("settle: a queued failure is announced by the queue region only", async ({ page }) => {
  test.setTimeout(150_000);
  const ctx = await receiptServer();
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  try {
    await openChatShared(page, ctx.server.url, ctx.project);
    await expect(page.locator("[data-role='composer-btn']")).toBeEnabled({ timeout: 30_000 });

    await send(page, "hold running turn");
    await expect(page.locator("[data-role='composer-btn']")).toBeEnabled({ timeout: 20_000 });
    await send(page, "refuse queued");
    await expect(page.locator("[data-role='queue-live']")).toHaveText("Added to the queue. 1 queued.", { timeout: 10_000 });

    await ctx.release();
    await expect(page.locator("[data-role='queue-live']")).toHaveText(
      "A queued message failed to send. It is under Failed to send.",
      { timeout: 30_000 },
    );
    await expect(failedRows(page)).toHaveCount(1);
    // Exactly one carrier: the shared section stays silent for a queued settle.
    await expect(failedStatus(page)).toHaveText("");
    await expectStatusNot(page, "This message was not sent", { contains: true });
    await expect(rejected(page)).toBeHidden();
    expect(errors).toEqual([]);
  } finally { await ctx.dispose(); }
});

test("uncertain: a queued delivery keeps one uncertain row and no delivery notice", async ({ page }) => {
  test.setTimeout(150_000);
  const ctx = await receiptServer();
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  try {
    await openChatShared(page, ctx.server.url, ctx.project);
    await expect(page.locator("[data-role='composer-btn']")).toBeEnabled({ timeout: 30_000 });

    await send(page, "hold running turn");
    await expect(page.locator("[data-role='composer-btn']")).toBeEnabled({ timeout: 20_000 });
    await send(page, "vanish queued");
    await expect(page.locator("[data-role='queue-live']")).toHaveText("Added to the queue. 1 queued.", { timeout: 10_000 });

    await ctx.release();
    await expect(page.locator("[data-role='queue-live']")).toHaveText(
      "A queued message's delivery is uncertain. It is under Failed to send.",
      { timeout: 30_000 },
    );
    await expect(failedRows(page)).toHaveCount(1);
    await expect(failedRows(page).first().locator(".failed-work-outcome")).toHaveText("Delivery uncertain");
    await expect(failedStatus(page)).toHaveText("");
    await expect(deliveryNotice(page)).toBeHidden();
    expect(errors).toEqual([]);
  } finally { await ctx.dispose(); }
});

test("reload: failed rows rehydrate silently and never replace a newer draft", async ({ page }) => {
  test.setTimeout(150_000);
  const ctx = await receiptServer();
  const frames = sentFrames<WireFrame>(page);
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  try {
    await openChatShared(page, ctx.server.url, ctx.project);
    await expect(page.locator("[data-role='composer-btn']")).toBeEnabled({ timeout: 30_000 });
    await send(page, "refuse once");
    await ctx.release();
    await expect(failedRows(page)).toHaveCount(1, { timeout: 30_000 });

    await composer(page).fill("newer draft");
    await expect.poll(() => frames.some(f => f.command === "chat/draft" && f.text === "newer draft"), { timeout: 10_000 }).toBe(true);

    await page.reload();
    await expect(page.locator("#app")).toHaveAttribute("data-state", "authorized");
    await expect(failedRows(page)).toHaveCount(1, { timeout: 30_000 });
    await expect(failedRows(page).first().locator(".failed-work-preview")).toHaveText("refuse once");
    await expect(composer(page)).toHaveValue("newer draft");
    // A snapshot rehydration announces nothing.
    await expect(failedStatus(page)).toHaveText("");
    expect(errors).toEqual([]);
  } finally { await ctx.dispose(); }
});

type ProxyState = { streams: WebSocketRoute[]; upstreams: WebSocketRoute[]; held?: WebSocketRoute; dropped: boolean };

/** Proxy the stream; drop the first `failed-work-outcome` and close nothing yet. */
async function dropFirstOutcome(page: Page): Promise<ProxyState> {
  const state: ProxyState = { streams: [], upstreams: [], dropped: false };
  await page.routeWebSocket(/\/api\/stream$/, ws => {
    state.streams.push(ws);
    if (state.streams.length === 1) {
      const server = ws.connectToServer();
      state.upstreams.push(server);
      ws.onMessage(message => server.send(message));
      server.onMessage(message => {
        const text = typeof message === "string" ? message : "";
        let frame: WireFrame | undefined;
        try { frame = JSON.parse(text) as WireFrame; } catch { frame = undefined; }
        if (frame?.t === "failed-work-outcome" && !state.dropped) {
          state.dropped = true;
          return; // lost response
        }
        ws.send(message);
      });
    } else {
      state.held = ws;
    }
  });
  return state;
}

test("lost response: the socket drop keeps the row, then resume confirms once", async ({ page }) => {
  test.setTimeout(180_000);
  const ctx = await receiptServer();
  const frames = sentFrames<WireFrame>(page);
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  const proxy = await dropFirstOutcome(page);
  try {
    await openChatShared(page, ctx.server.url, ctx.project);
    await expect(page.locator("[data-role='composer-btn']")).toBeEnabled({ timeout: 30_000 });
    await send(page, "refuse once");
    await ctx.release();
    await expect(failedRows(page)).toHaveCount(1, { timeout: 30_000 });

    await failedRows(page).first().locator(".failed-work-recover").click();
    await expect.poll(() => proxy.dropped, { timeout: 10_000 }).toBe(true);
    // The commit happened; only its answer was lost. Drop the connection.
    await proxy.streams[0]!.close({ code: 1011, reason: "lost response" });
    await proxy.upstreams[0]?.close();
    await expect.poll(() => proxy.streams.length, { timeout: 10_000 }).toBe(2);
    proxy.held!.connectToServer();

    await expect(page.locator("#app")).toHaveAttribute("data-connection", "live", { timeout: 15_000 });
    // One honest confirmation, no second commit, and the text once.
    await expect(failedStatus(page)).toHaveText("Recovered the failed message into this tab's draft. It is not sent.", { timeout: 15_000 });
    await expect(failed(page)).toBeHidden();
    await expect(composer(page)).toHaveValue("refuse once");
    const value = await composer(page).inputValue();
    expect(value.split("refuse once").length - 1).toBe(1);
    expect(countCommand(frames, "failed/recover")).toBe(1);
    expect(countCommand(frames, "failed/recovery-state")).toBe(1);
    expect(errors).toEqual([]);
  } finally { await ctx.dispose(); }
});

test("disconnected submitter: another tab reaches and recovers the queued failure", async ({ page, context }) => {
  test.setTimeout(150_000);
  const ctx = await receiptServer();
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  try {
    await openChatShared(page, ctx.server.url, ctx.project);
    await expect(page.locator("[data-role='composer-btn']")).toBeEnabled({ timeout: 30_000 });
    const second = await joinExisting(context, ctx);
    second.on("pageerror", error => errors.push(error.message));

    // A holds a turn and queues the message that will fail behind it.
    await send(page, "hold head");
    await expect.poll(() => promptStarts(ctx)).toBe(1);
    await send(page, "refuse late");
    await expect(page.locator("[data-role='queue-preview'] .queue-text")).toHaveText(["refuse late"]);
    await expect(second.locator("[data-role='queue-preview'] .queue-text")).toHaveText(["refuse late"]);

    // The submitting tab disconnects; the chat-owned row still lands in B.
    await page.close();
    await ctx.release();
    await expect(failedRows(second)).toHaveCount(1, { timeout: 30_000 });
    await expect(failedRows(second).first().locator(".failed-work-preview")).toHaveText("refuse late");

    // Recovery into B's own composer never re-sends the prompt.
    const before = await promptStarts(ctx);
    await failedRows(second).first().locator(".failed-work-recover").click();
    await expect(composer(second)).toHaveValue("refuse late");
    expect(await promptStarts(ctx)).toBe(before);
    expect(errors).toEqual([]);
  } finally { await ctx.dispose(); }
});

test("two-tab recovery: two Recover clicks in one moment produce exactly one destination", async ({ page, context }) => {
  test.setTimeout(150_000);
  const ctx = await receiptServer();
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  try {
    await openChatShared(page, ctx.server.url, ctx.project);
    await expect(page.locator("[data-role='composer-btn']")).toBeEnabled({ timeout: 30_000 });
    const second = await joinExisting(context, ctx);
    second.on("pageerror", error => errors.push(error.message));

    await send(page, "refuse once");
    await ctx.release();
    await expect(failedRows(page)).toHaveCount(1, { timeout: 30_000 });
    await expect(failedRows(second)).toHaveCount(1);

    // Both tabs activate Recover in one moment. The clicks run inside the page
    // so no actionability wait can serialize them.
    const clickRecover = (tab: Page): Promise<void> => tab.evaluate(() => {
      document.querySelector<HTMLButtonElement>("#failed-work .failed-work-row .failed-work-recover")?.click();
    });
    await Promise.all([clickRecover(page), clickRecover(second)]);

    await expect.poll(async () => [await composer(page).inputValue(), await composer(second).inputValue()]
      .filter(value => value === "refuse once").length, { timeout: 15_000 }).toBe(1);
    // The losing tab drops its stale row and claims nothing.
    await expect(failedRows(page)).toHaveCount(0, { timeout: 15_000 });
    await expect(failedRows(second)).toHaveCount(0, { timeout: 15_000 });
    await expect.poll(async () => {
      const statuses = [await failedStatus(page).textContent(), await failedStatus(second).textContent()];
      return statuses.filter(text => (text ?? "").includes("Recovered the failed message")).length;
    }).toBe(1);
    expect(errors).toEqual([]);
  } finally { await ctx.dispose(); }
});

test("stop keeps failed: the stop sentence names the failed rows and the row stays listed", async ({ page, context }) => {
  test.setTimeout(150_000);
  const ctx = await receiptServer();
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  try {
    await openChatShared(page, ctx.server.url, ctx.project);
    await expect(page.locator("[data-role='composer-btn']")).toBeEnabled({ timeout: 30_000 });
    await send(page, "refuse once");
    await ctx.release();
    await expect(failedRows(page)).toHaveCount(1, { timeout: 30_000 });
    const second = await joinExisting(context, ctx);
    second.on("pageerror", error => errors.push(error.message));
    await expect(failedRows(second)).toHaveCount(1);

    await second.locator("#stop-chat").click();
    // A chat with no draft, turn or queue stops without a decision; a pending
    // consequence set would ask first.
    const confirm = second.locator("#stop-decision [data-role='stop-confirm']");
    if (await confirm.waitFor({ state: "visible", timeout: 1_500 }).then(() => true, () => false)) await confirm.click();

    // §13 #7-#9: stop clears nothing here, keeps the row, and says so once.
    await expect(statusLine(page)).toHaveText(
      "Conversation stopped. Failed messages are still available.",
      { timeout: 20_000 },
    );
    await expect(failed(page)).toBeVisible();
    await expect(failedRows(page)).toHaveCount(1);
    expect(errors).toEqual([]);
  } finally { await ctx.dispose(); }
});

type ResumeState = { streams: WebSocketRoute[]; upstreams: WebSocketRoute[]; held?: WebSocketRoute };

/** Proxy the stream: the live socket connects, the resume socket waits. */
async function holdReconnect(page: Page): Promise<ResumeState> {
  const state: ResumeState = { streams: [], upstreams: [] };
  await page.routeWebSocket(/\/api\/stream$/, ws => {
    state.streams.push(ws);
    if (state.streams.length === 1) state.upstreams.push(ws.connectToServer());
    else state.held = ws;
  });
  return state;
}

/** A transient drop must close both halves: the routed client socket alone
 * leaves the server's connection (and its tab-context lease) alive. */
async function dropLiveSocket(state: ResumeState): Promise<void> {
  await state.streams[0]!.close({ code: 1011, reason: "drop" });
  await state.upstreams[0]?.close();
}

/** Drop the next `failed-work-outcome` and the socket carrying it, then hold
 * the resume socket so the caller owns the moment of resumption. */
async function loseRecoveryOutcome(page: Page): Promise<ResumeState & { dropped: boolean }> {
  const state: ResumeState & { dropped: boolean } = { streams: [], dropped: false };
  await page.routeWebSocket(/\/api\/stream$/, ws => {
    state.streams.push(ws);
    if (state.streams.length === 1) {
      const upstream = ws.connectToServer();
      ws.onMessage(message => upstream.send(message));
      upstream.onMessage(message => {
        const text = typeof message === "string" ? message : "";
        let frame: WireFrame | undefined;
        try { frame = JSON.parse(text) as WireFrame; } catch { frame = undefined; }
        if (frame?.t === "failed-work-outcome" && !state.dropped) {
          state.dropped = true;
          ws.close({ code: 1011, reason: "recovery answer lost" });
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

async function resume(page: Page, state: ResumeState): Promise<void> {
  await expect(page.locator("#app")).toHaveAttribute("data-connection", "reconnecting", { timeout: 10_000 });
  await expect.poll(() => state.held !== undefined, { timeout: 10_000 }).toBe(true);
  state.held!.connectToServer();
  await expect(page.locator("#app")).toHaveAttribute("data-connection", "live", { timeout: 20_000 });
}

const queueTexts = (page: Page) => page.locator("[data-role='queue-preview'] .queue-text");
const queueLive = (page: Page) => page.locator("[data-role='queue-live']");
const queueRemove = (page: Page) => page.locator("[data-role='queue-preview'] .queue-remove");
const queueClear = (page: Page) => page.locator("[data-role='queue-preview'] .queue-clear");

test("reconnect queue: rows rehydrate silently and Remove/Clear stay inert until live", async ({ page }) => {
  test.setTimeout(150_000);
  const ctx = await receiptServer();
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  const state = await holdReconnect(page);
  const frames = sentFrames<WireFrame>(page);
  try {
    await openChatShared(page, ctx.server.url, ctx.project);
    await expect(page.locator("[data-role='composer-btn']")).toBeEnabled({ timeout: 30_000 });
    await send(page, "hold head");
    await expect.poll(() => promptStarts(ctx)).toBe(1);
    await send(page, "q a");
    await send(page, "q b");
    await expect(queueTexts(page)).toHaveText(["q a", "q b"]);
    await expect(queueLive(page)).toHaveText("Added to the queue. 2 queued.");
    const promptsBefore = await promptStarts(ctx);
    const removeFrames = frames.filter(frame => frame.command === "chat/queue-remove").length;

    await dropLiveSocket(state);
    await expect(page.locator("#app")).toHaveAttribute("data-connection", "reconnecting", { timeout: 10_000 });
    await expect.poll(() => state.held !== undefined, { timeout: 10_000 }).toBe(true);

    // The same rows, the same announcement, and no action while not live.
    await expect(queueTexts(page)).toHaveText(["q a", "q b"]);
    await expect(queueLive(page)).toHaveText("Added to the queue. 2 queued.");
    await expect(queueRemove(page).first()).toHaveAttribute("aria-disabled", "true");
    await expect(queueClear(page)).toHaveAttribute("aria-disabled", "true");
    await queueRemove(page).first().click({ force: true });
    await expect.poll(() => frames.filter(frame => frame.command === "chat/queue-remove").length).toBe(removeFrames);

    state.held!.connectToServer();
    await expect(page.locator("#app")).toHaveAttribute("data-connection", "live", { timeout: 20_000 });
    await expect(queueTexts(page)).toHaveText(["q a", "q b"]);
    await expect(queueLive(page)).toHaveText("Added to the queue. 2 queued.");
    expect(await promptStarts(ctx)).toBe(promptsBefore);

    // Live again: the shared remove reaches the host projection.
    await expect(queueRemove(page).first()).not.toHaveAttribute("aria-disabled", "true");
    await queueRemove(page).first().click();
    await expect(queueTexts(page)).toHaveText(["q b"]);
    expect(errors).toEqual([]);
  } finally { await ctx.dispose(); }
});

test("reconnect failed: a failed row rehydrates once and a newer draft is untouched", async ({ page }) => {
  test.setTimeout(150_000);
  const ctx = await receiptServer();
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  const state = await holdReconnect(page);
  const frames = sentFrames<WireFrame>(page);
  try {
    await openChatShared(page, ctx.server.url, ctx.project);
    await expect(page.locator("[data-role='composer-btn']")).toBeEnabled({ timeout: 30_000 });
    await send(page, "refuse once");
    await ctx.release();
    await expect(failedRows(page)).toHaveCount(1, { timeout: 30_000 });
    const statusBefore = await failedStatus(page).textContent();

    await composer(page).fill("newer draft");
    await expect.poll(() => frames.some(frame => frame.command === "chat/draft" && frame.text === "newer draft"), { timeout: 10_000 }).toBe(true);

    await dropLiveSocket(state);
    await resume(page, state);

    await expect(failedRows(page)).toHaveCount(1);
    await expect(failedRows(page).first().locator(".failed-work-preview")).toHaveText("refuse once");
    await expect(composer(page)).toHaveValue("newer draft");
    // A snapshot rehydration announces nothing new.
    await expect(failedStatus(page)).toHaveText(statusBefore ?? "");
    expect(errors).toEqual([]);
  } finally { await ctx.dispose(); }
});

test("recovery backstop: a lost answer leaves exactly one owner and one announcement", async ({ page }) => {
  test.setTimeout(180_000);
  const ctx = await receiptServer();
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  const state = await loseRecoveryOutcome(page);
  const frames = sentFrames<WireFrame>(page);
  try {
    await openChatShared(page, ctx.server.url, ctx.project);
    await expect(page.locator("[data-role='composer-btn']")).toBeEnabled({ timeout: 30_000 });
    await send(page, "refuse once");
    await ctx.release();
    await expect(failedRows(page)).toHaveCount(1, { timeout: 30_000 });

    await failedRows(page).first().locator(".failed-work-recover").click();
    await expect.poll(() => state.dropped, { timeout: 10_000 }).toBe(true);
    await resume(page, state);

    // Exactly one owner: either the row is still listed or the draft holds it.
    await expect.poll(async () => (await failedRows(page).count()) + ((await composer(page).inputValue()) === "refuse once" ? 1 : 0))
      .toBe(1);
    const status = await failedStatus(page).textContent();
    expect([
      "Recovered the failed message into this tab's draft. It is not sent.",
      "Recovery was not confirmed. The failed message is still listed.",
    ]).toContain(status);
    expect(frames.filter(frame => frame.command === "failed/recover")).toHaveLength(1);
    expect(frames.filter(frame => frame.command === "failed/recovery-state")).toHaveLength(1);
    expect(errors).toEqual([]);
  } finally { await ctx.dispose(); }
});

test("stopped partial backstop: a retained destination needs Replace or Append and stays discardable", async ({ page }) => {
  test.setTimeout(180_000);
  const ctx = await receiptServer();
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  const frames = sentFrames<WireFrame>(page);
  try {
    await openChatShared(page, ctx.server.url, ctx.project);
    await expect(page.locator("[data-role='composer-btn']")).toBeEnabled({ timeout: 30_000 });
    await send(page, "refuse once");
    await ctx.release();
    await expect(failedRows(page)).toHaveCount(1, { timeout: 30_000 });

    // This tab's own unsent work is what the stop retains.
    await composer(page).fill("old retained");
    await expect.poll(() => frames.some(frame => frame.command === "chat/draft" && frame.text === "old retained"), { timeout: 10_000 }).toBe(true);
    await page.locator("#stop-chat").click();
    await page.locator("#stop-decision [data-role='stop-confirm']").click();
    const stopped = page.locator("#stopped-work");
    await expect(stopped).toBeVisible();
    await expect(failedRows(page)).toHaveCount(1);

    // The non-empty destination opens the conflict; nothing moves without a choice.
    await failedRows(page).first().locator(".failed-work-recover").click();
    const conflict = failedRows(page).first().locator(".failed-work-conflict");
    await expect(conflict).toBeVisible();
    await expect(conflict.locator(".failed-work-conflict-heading")).toHaveText("This tab already has retained unsent work");
    await expect(stopped.locator("textarea[data-role='stopped-text']")).toHaveCount(0);

    // Append is one destination with both parts, one textarea, no survivor.
    await conflict.locator(".failed-work-append").click();
    const retained = stopped.locator("textarea[data-role='stopped-text']");
    await expect(retained).toHaveCount(1);
    await expect(retained).toHaveValue("old retained\nrefuse once");
    await expect(failedStatus(page)).toHaveText("Recovered the failed message into this tab's retained unsent work. It is not sent.");

    await stopped.locator("[data-role='stopped-discard']").click();
    await expect(stopped.locator("textarea[data-role='stopped-text']")).toHaveCount(0);
    await expect(stopped.locator("[data-role='stopped-empty']")).toBeVisible();
    await expect(failedStatus(page)).toHaveText("Discarded this tab's retained unsent work.");
    expect(errors).toEqual([]);
  } finally { await ctx.dispose(); }
});

/** Add one direct failure at a time until `count` rows are listed. */
async function failures(page: Page, ctx: Ctx, count: number): Promise<void> {
  while (await failedRows(page).count() < count) {
    const next = (await failedRows(page).count()) + 1;
    await send(page, `refuse row ${next}`);
    await ctx.release();
    await expect(failedRows(page)).toHaveCount(next, { timeout: 30_000 });
  }
}

type Geometry = {
  viewport: number;
  scrollWidth: number;
  rowHeights: number[];
  listHeight: number;
  listScrolls: boolean;
  overflow: string | null;
  buttonHeight: number;
  stripHeight: number;
};

const measure = (page: Page): Promise<Geometry> => page.evaluate(() => {
  const rows = Array.from(document.querySelectorAll<HTMLElement>("#failed-work .failed-work-row"));
  const list = document.querySelector<HTMLElement>("#failed-work-list")!;
  const section = document.getElementById("failed-work")!;
  const strip = document.querySelector<HTMLElement>("[data-role='queue-preview']")!;
  const button = document.querySelector<HTMLElement>("#failed-work .failed-work-recover")!;
  return {
    viewport: window.innerWidth,
    scrollWidth: document.documentElement.scrollWidth,
    rowHeights: rows.map(row => Math.round(row.getBoundingClientRect().height)),
    listHeight: Math.round(list.getBoundingClientRect().height),
    listScrolls: list.scrollHeight > list.clientHeight,
    overflow: section.getAttribute("data-overflow"),
    buttonHeight: Math.round(button.getBoundingClientRect().height),
    stripHeight: Math.round(strip.getBoundingClientRect().height),
  };
});

/** Queue four prompts behind one held turn so the strip reaches its bound. */
async function queueFour(page: Page, ctx: Ctx): Promise<void> {
  const before = await promptStarts(ctx);
  // Earlier failures released the gate; close it again so the head really holds.
  await ctx.hold();
  await send(page, "hold geometry head");
  await expect.poll(() => promptStarts(ctx)).toBe(before + 1);
  for (const text of ["g1", "g2", "g3", "g4"]) await send(page, text);
  await expect(page.locator("[data-role='queue-preview'] .queue-item")).toHaveCount(4);
}

for (const width of [600, 480, 375, 320, 240]) {
  test(`geometry at ${width} px: collapsed rows, overflow and controls stay bounded`, async ({ page }) => {
    test.setTimeout(180_000);
    const ctx = await receiptServer();
    const errors: string[] = [];
    page.on("pageerror", error => errors.push(error.message));
    try {
      await openChatShared(page, ctx.server.url, ctx.project);
      await expect(page.locator("[data-role='composer-btn']")).toBeEnabled({ timeout: 30_000 });
      // The ≤600px shell hides the header Projects trigger for the strip nav,
      // so open the chat at the default width and then resize to measure.
      await page.setViewportSize({ width, height: 1200 });
      await failures(page, ctx, 3);

      const narrow = width <= 480;
      const rowHeight = narrow ? 120 : 40;

      // Three collapsed rows fill the bound exactly and do not scroll.
      let geometry = await measure(page);
      expect(geometry.viewport).toBe(width);
      expect(geometry.scrollWidth).toBeLessThanOrEqual(geometry.viewport);
      expect(geometry.rowHeights).toEqual([rowHeight, rowHeight, rowHeight]);
      expect(geometry.listHeight).toBe(rowHeight * 3);
      expect(geometry.listScrolls).toBe(false);
      expect(geometry.overflow).toBe("false");
      expect(geometry.buttonHeight).toBeGreaterThanOrEqual(32);

      // A fourth row is what makes the list scroll, and only then.
      await failures(page, ctx, 4);
      geometry = await measure(page);
      expect(geometry.rowHeights).toHaveLength(4);
      expect(geometry.listScrolls).toBe(true);
      expect(geometry.overflow).toBe("true");

      await queueFour(page, ctx);
      geometry = await measure(page);
      expect(geometry.stripHeight).toBeLessThanOrEqual(96);
      expect(geometry.scrollWidth).toBeLessThanOrEqual(geometry.viewport);
      expect(errors).toEqual([]);
    } finally { await ctx.dispose(); }
  });
}

test("geometry at 200% zoom: a 960 px window stays stacked and never scrolls sideways", async ({ page }) => {
  test.setTimeout(180_000);
  const ctx = await receiptServer();
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  try {
    await openChatShared(page, ctx.server.url, ctx.project);
    await expect(page.locator("[data-role='composer-btn']")).toBeEnabled({ timeout: 30_000 });
      // 200% zoom of a 960 px window is 480 CSS px: the same stacked breakpoint.
      // Resize after opening — the ≤600px shell uses the strip nav, not the
      // header Projects trigger.
      await page.setViewportSize({ width: 480, height: 900 });
    await failures(page, ctx, 4);

    const geometry = await measure(page);
    expect(geometry.viewport).toBe(480);
    expect(geometry.scrollWidth).toBeLessThanOrEqual(480);
    expect(geometry.rowHeights).toEqual([120, 120, 120, 120]);
    expect(geometry.listHeight).toBe(360);
    expect(geometry.listScrolls).toBe(true);
    expect(geometry.overflow).toBe("true");
    expect(geometry.buttonHeight).toBeGreaterThanOrEqual(32);
    await queueFour(page, ctx);
    const queued = await measure(page);
    expect(queued.stripHeight).toBeLessThanOrEqual(96);
    expect(queued.scrollWidth).toBeLessThanOrEqual(480);
    expect(errors).toEqual([]);
  } finally { await ctx.dispose(); }
});
