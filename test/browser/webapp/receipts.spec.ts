// 49-14 (D-12/D-13/D-14, SEND-01..03): real-Chromium evidence for submission
// receipts — the client-minted action id, `Sending…` for an accepted receipt,
// the definite-failure copy, the persistent delivery-uncertain notice, receipt
// recovery after a resume, and the privacy boundary (no text, no id in the DOM).
// Real server + real stdio agent; no DOM stubs.
import { expect, type Page, type WebSocketRoute } from "@playwright/test";
import { join } from "node:path";
import { agentServer } from "./support/agentServer";
import { sentFrames } from "./support/frames";
import { openChat as openChatShared } from "./support/openChat";
import { test } from "./support/serverHarness";
import { expectNoSentence, statusGlyph, statusLine } from "../support/messageBar";

const SMOKE_AGENT = join(process.cwd(), "test/browser/webapp/support/receiptSmokeAgent.ts");
const PENDING_KEY = "schaltpult.pendingActions";

type WireFrame = { command?: string; [key: string]: unknown };

/** One project, one receipt agent definition, one controllable answer gate. */
const receiptServer = (env: Record<string, string> = {}) => agentServer({
  configPrefix: "acp-receipts-",
  projectPrefix: "acp-project-",
  cleanup: false,
  marker: { fileName: "smoke-marker.log", envName: "SMOKE_MARKER" },
  /** Let every gated answer (hold / refuse) proceed; `hold` re-arms the gate for the next one. */
  gate: { fileName: "release", envName: "SMOKE_RELEASE", hold: true },
  agents: [{ key: "smoke", displayName: "Receipt Agent", args: [SMOKE_AGENT], env }],
});

type Ctx = Awaited<ReturnType<typeof receiptServer>>;

const composer = (page: Page) => page.locator("textarea[data-role='composer-input']");

/** Record every distinct value of the bar's line into `window.__statusWrites`: the
 * observer fires for unrelated document mutations, so only a changed line counts as a write. */
async function recordBarLineWrites(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const sink = window as unknown as { __statusWrites: string[] };
    sink.__statusWrites = [];
    let last: string | undefined;
    new MutationObserver(() => {
      // The one bar's line: quiet (no sentence) reads as "". Nothing before the bar exists.
      const bar = document.querySelector("[data-role='message-bar']");
      if (bar === null) return;
      const text = bar.querySelector(".mbar-line .mbar-text:not(.mbar-quiet)")?.textContent ?? "";
      if (text === last) return;
      last = text;
      sink.__statusWrites.push(text);
    }).observe(document, { subtree: true, childList: true, characterData: true, attributes: true });
  });
}

async function send(page: Page, text: string): Promise<void> {
  await composer(page).fill(text);
  await composer(page).press("Enter");
}

/** The action ids this tab still holds in sessionStorage (ids only, never text). */
function pendingIds(page: Page): Promise<string[]> {
  return page.evaluate(key => {
    const raw = sessionStorage.getItem(key);
    if (raw === null) return [];
    try {
      const parsed: unknown = JSON.parse(raw);
      if (!Array.isArray(parsed)) return [];
      return parsed.map(entry => (entry as { actionId?: unknown }).actionId).filter((id): id is string => typeof id === "string");
    } catch { return []; }
  }, PENDING_KEY);
}

const sentActionId = (frames: WireFrame[]): string => {
  const frame = frames.find(candidate => candidate.command === "chat/send");
  expect(typeof frame?.actionId).toBe("string");
  return frame!.actionId as string;
};

test("one send shows Sending…, settles sent silently and forgets its action id", async ({ page }) => {
  test.setTimeout(120_000);
  const ctx = await receiptServer();
  const frames = sentFrames<WireFrame>(page);
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  try {
    await openChatShared(page, ctx.server.url, ctx.project);
    await expect(page.locator("[data-role='composer-btn']")).toBeEnabled({ timeout: 30_000 });
    await expectNoSentence(page);

    await send(page, "hold one 49-14");
    // The accepted receipt is the only in-flight state and the only sentence.
    await expect(statusLine(page)).toHaveText("Sending…");
    // UI refresh stage 5: a populated status carries its severity glyph; the empty
    // line hides it again.
    await expect(statusGlyph(page)).toBeVisible();
    await expect(statusGlyph(page)).toHaveAttribute("data-severity", "info");
    const actionId = sentActionId(frames);
    // D-12: the opaque id is stored before the frame leaves; no text joins it.
    await expect.poll(() => pendingIds(page)).toContain(actionId);
    const storage = await page.evaluate(() => JSON.stringify(sessionStorage));
    expect(storage.includes("hold one 49-14")).toBe(false);

    await ctx.release();
    // `sent` clears the line silently and is never described.
    await expectNoSentence(page, { timeout: 30_000 });
    await expect(statusGlyph(page)).toBeHidden();
    await expect.poll(() => frames.some(frame => frame.command === "receipt/ack" && frame.actionId === actionId)).toBe(true);
    await expect.poll(async () => (await pendingIds(page)).includes(actionId)).toBe(false);
    // The accepted user row is the record of a sent action.
    await expect(page.locator("#app [data-role='timeline'] .row.user", { hasText: "hold one 49-14" })).toHaveCount(1);
    await expect(page.locator("#app [data-role='timeline']")).toContainText("Held turn settled.");
    expect(errors).toEqual([]);
  } finally { await ctx.dispose(); }
});

/** 4A: the agent's own failure (a refusal, a closed connection) is now a record of its own on the
 * bar. What these rows must never carry is a delivery sentence, so the line is quiet, a pointer
 * heading, or says only that failure. */
const expectNoDeliverySentence = (page: Page) =>
  expect(statusLine(page).filter({
    hasNotText: /^(Delivery|Failed to send|Not sent)(\b.*)?$|rejected the request\.$|^prompt failed: |^Agent process exited unexpectedly$/,
  })).toHaveCount(0);

const failedRows = (page: Page) => page.locator("#failed-work .failed-work-row");

test("a definite failure becomes one Failed to send row and leaves the composer empty", async ({ page }) => {
  test.setTimeout(120_000);
  const ctx = await receiptServer();
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  try {
    await openChatShared(page, ctx.server.url, ctx.project);
    await expect(page.locator("[data-role='composer-btn']")).toBeEnabled({ timeout: 30_000 });
    await send(page, "refuse this one");
    await expect(statusLine(page)).toHaveText("Sending…");
    await ctx.release();
    // 51 (UI-SPEC §7.1): the row is the single record; no §9.2 sentence, no restore.
    await expect(failedRows(page)).toHaveCount(1, { timeout: 30_000 });
    await expect(failedRows(page).first().locator(".failed-work-outcome")).toHaveText("Not delivered");
    await expect(failedRows(page).first().locator(".failed-work-preview")).toHaveText("refuse this one");
    await expectNoDeliverySentence(page);
    await expect(composer(page)).toHaveValue("");
    await expect(page.locator("#delivery-notice")).toBeHidden();
    await expect.poll(() => pendingIds(page)).toEqual([]);
    expect(errors).toEqual([]);
  } finally { await ctx.dispose(); }
});

test("a definite failure never touches a newer draft", async ({ page }) => {
  test.setTimeout(120_000);
  const ctx = await receiptServer();
  const frames = sentFrames<WireFrame>(page);
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  try {
    await openChatShared(page, ctx.server.url, ctx.project);
    await expect(page.locator("[data-role='composer-btn']")).toBeEnabled({ timeout: 30_000 });
    await send(page, "refuse this one");
    await expect(statusLine(page)).toHaveText("Sending…");
    await composer(page).fill("kept draft 49-14");
    await expect.poll(
      () => frames.some(frame => frame.command === "chat/draft" && frame.text === "kept draft 49-14"),
      { timeout: 10_000 },
    ).toBe(true);
    await ctx.release();
    await expect(failedRows(page)).toHaveCount(1, { timeout: 30_000 });
    await expect(composer(page)).toHaveValue("kept draft 49-14");
    await expectNoDeliverySentence(page);
    expect(errors).toEqual([]);
  } finally { await ctx.dispose(); }
});

test("an uncertain delivery keeps one Failed to send row across a reload and writes no sentence", async ({ page }) => {
  test.setTimeout(180_000);
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  // WR-20 (AGENTS.md): every fallible setup step runs before the server is
  // spawned, so a throw cannot leak the detached server past the try/finally.
  // Record every distinct value of the bar's line: the observer fires for unrelated
  // document mutations, so only a changed line counts as a write.
  await recordBarLineWrites(page);
  const sentenceWrites = (target: Page): Promise<number> => target.evaluate(() =>
    (window as unknown as { __statusWrites: string[] }).__statusWrites
      .filter(text => text.startsWith("Delivery could not be confirmed")).length);
  const notice = (target: Page) => target.locator("#delivery-notice");
  const noticeText = (target: Page) => target.locator("#delivery-notice-text");
  const ctx = await receiptServer();
  try {
    await openChatShared(page, ctx.server.url, ctx.project);
    await expect(page.locator("[data-role='composer-btn']")).toBeEnabled({ timeout: 30_000 });
    await send(page, "vanish one");
    // 51 (UI-SPEC §7.1): an uncertain direct send is one Failed to send row —
    // never the §9.3 delivery notice or its sentence.
    await expect(failedRows(page)).toHaveCount(1, { timeout: 30_000 });
    await expect(failedRows(page).first().locator(".failed-work-outcome")).toHaveText("Delivery uncertain");
    await expect(notice(page)).toBeHidden();
    await expectNoDeliverySentence(page);
    expect(await sentenceWrites(page)).toBe(0);

    // Long text wraps and the shell never scrolls horizontally.
    for (const width of [240, 320, 480, 600]) {
      await page.setViewportSize({ width, height: 800 });
      await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
    }

    // The row is persistent for the runtime and rehydrates silently after a reload.
    await page.reload();
    await expect(page.locator("#app")).toHaveAttribute("data-connection", "live", { timeout: 30_000 });
    await expect(failedRows(page)).toHaveCount(1, { timeout: 30_000 });
    await expect(failedRows(page).first().locator(".failed-work-outcome")).toHaveText("Delivery uncertain");
    await expect(notice(page)).toBeHidden();
    // A late sentence would land inside this settle window.
    await page.waitForTimeout(1_000);
    expect(await sentenceWrites(page)).toBe(0);
    expect(errors).toEqual([]);
  } finally { await ctx.dispose(); }
});

test("an uncertain delivery keeps one row across a reconnect blip and never duplicates", async ({ page }) => {
  test.setTimeout(180_000);
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  // WR-20 (AGENTS.md): every fallible setup step runs before the server is
  // spawned, so a throw cannot leak the detached server past the try/finally.
  await recordBarLineWrites(page);
  const sentenceWrites = (): Promise<number> => page.evaluate(() =>
    (window as unknown as { __statusWrites: string[] }).__statusWrites
      .filter(text => text.startsWith("Delivery could not be confirmed")).length);
  const notice = page.locator("#delivery-notice");
  const streams: WebSocketRoute[] = [];
  const upstreams: (WebSocketRoute | undefined)[] = [];
  let held: WebSocketRoute | undefined;
  // Hold the retry so the blip is observable, then let it resume the context.
  await page.routeWebSocket(/\/api\/stream$/, ws => {
    streams.push(ws);
    if (streams.length === 1) upstreams.push(ws.connectToServer());
    else held = ws;
  });
  const ctx = await receiptServer();
  try {
    await openChatShared(page, ctx.server.url, ctx.project);
    await expect(page.locator("[data-role='composer-btn']")).toBeEnabled({ timeout: 30_000 });
    await send(page, "vanish blip 49-14");
    await expect(failedRows(page)).toHaveCount(1, { timeout: 30_000 });
    await expect(notice).toBeHidden();
    expect(await sentenceWrites()).toBe(0);

    // A network blip: the socket drops and the machine resumes this context.
    await streams[0]!.close({ code: 1011, reason: "transient test close" });
    await upstreams[0]?.close();
    await expect(page.locator("#app")).toHaveAttribute("data-connection", "reconnecting", { timeout: 5_000 });
    await expect.poll(() => held !== undefined, { timeout: 10_000 }).toBe(true);
    // WR-19: forward by hand so the resume `receipts` push is observed.
    let receiptPushes = 0;
    const upstream = held!.connectToServer();
    upstream.onMessage(message => {
      if (String(message).includes('"t":"receipts"')) receiptPushes += 1;
      held!.send(message);
    });
    await expect(page.locator("#app")).toHaveAttribute("data-connection", "live", { timeout: 30_000 });

    await expect.poll(() => receiptPushes, { timeout: 30_000 }).toBe(1);
    await expect(failedRows(page)).toHaveCount(1);
    await expect(notice).toBeHidden();
    // Settle window: a duplicate row or a sentence would land here.
    await page.waitForTimeout(1_000);
    expect(receiptPushes).toBe(1);
    await expect(failedRows(page)).toHaveCount(1);
    expect(await sentenceWrites()).toBe(0);
    expect(errors).toEqual([]);
  } finally { await ctx.dispose(); }
});

test("two uncertain deliveries are two Failed to send rows", async ({ page }) => {
  test.setTimeout(120_000);
  const ctx = await receiptServer({ SMOKE_RESUME: "1" });
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  try {
    await openChatShared(page, ctx.server.url, ctx.project);
    await expect(page.locator("[data-role='composer-btn']")).toBeEnabled({ timeout: 30_000 });
    await send(page, "vanish one");
    await expect(failedRows(page)).toHaveCount(1, { timeout: 30_000 });
    // A vanished agent (exit code 0) leaves the root presented and recoverable.
    await page.locator("#app [data-role='timeline'] .row.crash").getByRole("button", { name: "Reconnect" }).click();
    await expect(composer(page)).toBeEnabled({ timeout: 30_000 });
    await expect(page.locator("[data-role='composer-btn']")).toBeEnabled({ timeout: 30_000 });
    await send(page, "vanish two");
    await expect(failedRows(page)).toHaveCount(2, { timeout: 30_000 });
    await expect(failedRows(page).locator(".failed-work-outcome")).toHaveText(["Delivery uncertain", "Delivery uncertain"]);
    // Rows, not an aggregate delivery sentence.
    await expect(page.locator("#delivery-notice")).toBeHidden();
    await expectNoDeliverySentence(page);
    expect(errors).toEqual([]);
  } finally { await ctx.dispose(); }
});

test("a receipt that settled while the tab was away is acknowledged on resume", async ({ page }) => {
  test.setTimeout(180_000);
  const ctx = await receiptServer();
  const frames = sentFrames<WireFrame>(page);
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  // Hold the first retry so the settle happens while this tab owns nothing.
  const streams: WebSocketRoute[] = [];
  const upstreams: (WebSocketRoute | undefined)[] = [];
  let held: WebSocketRoute | undefined;
  await page.routeWebSocket(/\/api\/stream$/, ws => {
    streams.push(ws);
    if (streams.length === 1) upstreams.push(ws.connectToServer());
    else held = ws;
  });
  try {
    await openChatShared(page, ctx.server.url, ctx.project);
    await expect(page.locator("#app")).toHaveAttribute("data-connection", "live", { timeout: 30_000 });
    await page.evaluate(() => {
      const sink = window as unknown as { __statusWrites: string[] };
      sink.__statusWrites = [];
      const bar = document.querySelector("[data-role='message-bar']");
      const line = (): string => bar?.querySelector(".mbar-line .mbar-text:not(.mbar-quiet)")?.textContent ?? "";
      if (bar !== null) new MutationObserver(() => sink.__statusWrites.push(line()))
        .observe(bar, { childList: true, characterData: true, subtree: true });
    });
    await send(page, "hold two 49-14");
    await expect(statusLine(page)).toHaveText("Sending…");
    const actionId = sentActionId(frames);

    // The transient close: the tab is reconnecting and its retry is held.
    await streams[0]!.close({ code: 1011, reason: "transient test close" });
    await upstreams[0]?.close();
    await expect(page.locator("#app")).toHaveAttribute("data-connection", "reconnecting", { timeout: 5_000 });
    await expect.poll(() => held !== undefined, { timeout: 10_000 }).toBe(true);
    // The turn settles now: the live receipt has no connection to reach, so
    // only the resume push can carry it.
    await ctx.release();
    await expect.poll(async () => (await ctx.markerLines()).includes("prompt-held"), { timeout: 30_000 }).toBe(true);
    expect(frames.some(frame => frame.command === "receipt/ack" && frame.actionId === actionId)).toBe(false);

    held!.connectToServer();
    await expect(page.locator("#app")).toHaveAttribute("data-connection", "live", { timeout: 30_000 });
    // D-13: a recovered `sent` is acknowledged silently — no sentence at all.
    await expect.poll(
      () => frames.some(frame => frame.command === "receipt/ack" && frame.actionId === actionId),
      { timeout: 30_000 },
    ).toBe(true);
    await expect.poll(async () => (await pendingIds(page)).includes(actionId)).toBe(false);
    await expectNoSentence(page);
    // §7.1: Sending… clears in the same task as the close, before Reconnecting….
    const writes = await page.evaluate(() => (window as unknown as { __statusWrites: string[] }).__statusWrites);
    expect(writes[writes.lastIndexOf("Sending…") + 1]).toBe("");
    expect(errors).toEqual([]);
  } finally { await ctx.dispose(); }
});

test("a reload while a send is accepted restores Sending… once", async ({ page }) => {
  test.setTimeout(180_000);
  const ctx = await receiptServer();
  const frames = sentFrames<WireFrame>(page);
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  await recordBarLineWrites(page);
  try {
    await openChatShared(page, ctx.server.url, ctx.project);
    await expect(page.locator("[data-role='composer-btn']")).toBeEnabled({ timeout: 30_000 });
    await send(page, "hold three 49-14");
    await expect(statusLine(page)).toHaveText("Sending…");
    const actionId = sentActionId(frames);

    await page.reload();
    await expect(page.locator("#app")).toHaveAttribute("data-connection", "live", { timeout: 30_000 });
    await expect(statusLine(page)).toHaveText("Sending…");
    // One sentence per presentation episode, and the id survived the reload.
    await expect.poll(() => page.evaluate(() =>
      (window as unknown as { __statusWrites: string[] }).__statusWrites
        .filter(text => text === "Sending…").length)).toBe(1);
    await expect.poll(() => pendingIds(page)).toContain(actionId);
    // The uncertain notice never appears for an accepted receipt.
    await expect(page.locator("#delivery-notice")).toBeHidden();
    expect(errors).toEqual([]);
  } finally { await ctx.dispose(); }
});

test("a send that settles after its reloading connection was replaced clears Sending…", async ({ page }) => {
  test.setTimeout(180_000);
  const ctx = await receiptServer();
  const frames = sentFrames<WireFrame>(page);
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  try {
    await openChatShared(page, ctx.server.url, ctx.project);
    await expect(page.locator("[data-role='composer-btn']")).toBeEnabled({ timeout: 30_000 });
    await send(page, "hold settled after reload 49");
    await expect(statusLine(page)).toHaveText("Sending…");
    const actionId = sentActionId(frames);

    // The reload replaces the connection that owns the in-flight send; the
    // resumed push can only list the `accepted` outcome at this instant.
    await page.reload();
    await expect(page.locator("#app")).toHaveAttribute("data-connection", "live", { timeout: 30_000 });
    await expect(statusLine(page)).toHaveText("Sending…");
    await expect.poll(() => pendingIds(page)).toContain(actionId);

    // The turn settles while the resuming connection owns the context.
    await ctx.release();
    await expect.poll(async () => (await ctx.markerLines()).includes("prompt-held"), { timeout: 30_000 }).toBe(true);

    // SEND-02/D-13: the known settled outcome reaches the recovered tab, so
    // `Sending…` clears and the id is acknowledged away.
    await expectNoSentence(page, { timeout: 30_000 });
    await expect.poll(() => pendingIds(page)).toEqual([]);
    expect(await page.locator("#delivery-notice").isHidden()).toBe(true);
    expect(errors).toEqual([]);
  } finally { await ctx.dispose(); }
});

test("a stored action id the server never accepted is looked up once and dropped", async ({ page }) => {
  test.setTimeout(180_000);
  const ctx = await receiptServer();
  const frames = sentFrames<WireFrame>(page);
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  const injected = "act-never-accepted-49-14";
  try {
    await openChatShared(page, ctx.server.url, ctx.project);
    await expect(page.locator("[data-role='composer-btn']")).toBeEnabled({ timeout: 30_000 });
    await send(page, "hold four 49-14");
    await expect(statusLine(page)).toHaveText("Sending…");
    const stored = await page.evaluate(key => JSON.parse(sessionStorage.getItem(key) ?? "[]"),
      PENDING_KEY) as { projectId: string; chatId: string }[];
    expect(stored).toHaveLength(1);
    await ctx.release();
    await expectNoSentence(page, { timeout: 30_000 });

    // A tab can believe in an id the server never accepted (a refused write, a
    // pruned context). The push does not list it, so the tab asks once.
    await page.evaluate(([key, entry]) => {
      sessionStorage.setItem(key as string, JSON.stringify([entry]));
    }, [PENDING_KEY, { ...stored[0]!, actionId: injected }] as const);
    const from = frames.length;
    await page.reload();
    await expect(page.locator("#app")).toHaveAttribute("data-connection", "live", { timeout: 30_000 });
    await expect.poll(
      () => frames.slice(from).filter(frame => frame.command === "receipt/read" && frame.actionId === injected).length,
      { timeout: 30_000 },
    ).toBe(1);
    // No record is a known non-acceptance: no sentence, and the id is dropped.
    await expect.poll(() => pendingIds(page)).toEqual([]);
    await page.waitForTimeout(300);
    await expectNoSentence(page);
    expect(errors).toEqual([]);
  } finally { await ctx.dispose(); }
});

test("identical texts stay two actions with two independent receipts", async ({ page }) => {
  test.setTimeout(120_000);
  const ctx = await receiptServer({ SMOKE_REFUSE_ONCE: "same" });
  const frames = sentFrames<WireFrame>(page);
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  try {
    await openChatShared(page, ctx.server.url, ctx.project);
    await expect(page.locator("[data-role='composer-btn']")).toBeEnabled({ timeout: 30_000 });
    await send(page, "same");
    await expect(statusLine(page)).toHaveText("Sending…");
    await ctx.release();
    // The first send fails definitively and becomes a row; nothing is restored.
    await expect(failedRows(page)).toHaveCount(1, { timeout: 30_000 });
    await expect(composer(page)).toHaveValue("");
    // The same text again is a NEW user action with its own id, and it is sent.
    // The agent is released by now and answers at once, so "Sending…" may never be
    // observable here; the second frame on the wire is the durable fact.
    await send(page, "same");
    const sentIds = () => frames.filter(frame => frame.command === "chat/send").map(frame => frame.actionId);
    await expect.poll(() => sentIds().length, { timeout: 30_000 }).toBe(2);
    await expectNoSentence(page, { timeout: 30_000 });
    const ids = sentIds();
    expect(new Set(ids).size).toBe(2);
    await expect.poll(async () => (await pendingIds(page))).toEqual([]);
    expect(errors).toEqual([]);
  } finally { await ctx.dispose(); }
});

test("no draft, payload or action id crosses into a receipt surface or another tab", async ({ page, context }) => {
  test.setTimeout(180_000);
  const ctx = await receiptServer();
  const frames = sentFrames<WireFrame>(page);
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  const draft = "sentinel-draft-49-14";
  const payload = "hold sentinel-payload-49-14";
  /** §14.7: only presence/count may cross — never status/notice/attribute text. */
  const leaks = (target: Page, values: string[]): Promise<string[]> => target.evaluate(sentinels => {
    const pool: string[] = [
      document.querySelector("[data-role='message-bar']")?.textContent ?? "",
      document.querySelector("#delivery-notice")?.textContent ?? "",
    ];
    for (const element of Array.from(document.querySelectorAll("*"))) {
      for (const attribute of Array.from(element.attributes)) pool.push(attribute.value);
    }
    return sentinels.filter(value => pool.some(text => text.includes(value)));
  }, values);
  try {
    await openChatShared(page, ctx.server.url, ctx.project);
    await expect(page.locator("[data-role='composer-btn']")).toBeEnabled({ timeout: 30_000 });
    const second = await context.newPage();
    second.on("pageerror", error => errors.push(error.message));
    await second.goto(ctx.server.url);
    await expect(second.locator("#app")).toHaveAttribute("data-state", "authorized");
    await expect(second.locator("#app [data-role='timeline']", { hasText: payload })).toHaveCount(0);

    await send(page, payload);
    await expect(statusLine(page)).toHaveText("Sending…");
    const actionId = sentActionId(frames);
    await composer(page).fill(draft);
    await expect.poll(() => frames.some(frame => frame.command === "chat/draft" && frame.text === draft), { timeout: 10_000 }).toBe(true);

    for (const target of [page, second]) {
      expect(await leaks(target, [draft, payload, actionId])).toEqual([]);
      expect(await target.locator("[data-action-id]").count()).toBe(0);
      expect(await target.evaluate(() => document.querySelector("#delivery-notice")?.getAttribute("aria-live") ?? null)).toBeNull();
    }
    // Storage holds the opaque id and nothing a reader could use.
    const storage = await page.evaluate(() => JSON.stringify(sessionStorage));
    expect(storage).toContain(actionId);
    expect(storage.includes(draft)).toBe(false);
    expect(storage.includes(payload)).toBe(false);
    await second.close();
    expect(errors).toEqual([]);
  } finally { await ctx.dispose(); }
});
