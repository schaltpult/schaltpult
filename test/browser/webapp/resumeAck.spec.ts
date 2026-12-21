// 49-13 (D-18..D-22, VIEW-01/VIEW-02, UI-SPEC §12): read and return
// continuity through a resume. A resumed install never acknowledges read
// state, never fires the hidden→visible reveal and never snaps the reader; the
// inherited precedence and the return cue survive it. Real server, real stdio
// agent, real Chromium; no DOM stubs.
import { expect, type Page, type WebSocketRoute } from "@playwright/test";
import { mkdtemp, realpath, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { receivedFrames as sharedReceivedFrames, sentFrames } from "./support/frames";
import { openChat, openProject } from "./support/openChat";
import { startServerWith, test } from "./support/serverHarness";
import { expectNoStatus } from "../support/messageBar";
import { presentedChatId, renderedRevision, rowIds, timeline, topRowId } from "./support/readPosition";
import { SMOKE_AGENT } from "../../support/smokeAgents.js";


test.setTimeout(120_000);

async function resumeServer() {
  const configDir = await mkdtemp(join(tmpdir(), "acp-resumeack-"));
  const configPath = join(configDir, "agents.json");
  const agentDefinition = { command: process.execPath, args: [SMOKE_AGENT], displayName: "Smoke Agent" };
  await writeFile(configPath, JSON.stringify({ smoke: agentDefinition }));
  const project = await realpath(await mkdtemp(join(tmpdir(), "acp-resumeack-project-")));
  const server = await startServerWith({ env: { SCHALTPULT_CONFIG: configPath } });
  return { server, project, dispose: () => server.dispose() };
}

type Frame = { command?: string; t?: string; view?: string; chatId?: string; rev?: number; childId?: string; [key: string]: unknown };

/** Headless Chromium never hides a page, so the test owns the visibility truth
 * the app reads (same shim as 48-16's read-ack evidence). */
const VISIBILITY_SHIM = `(() => {
  let state = document.visibilityState;
  const realRaf = window.requestAnimationFrame.bind(window);
  const queued = [];
  window.requestAnimationFrame = callback => {
    if (state !== "visible") { queued.push(callback); return queued.length; }
    return realRaf(callback);
  };
  Object.defineProperty(document, "visibilityState", { configurable: true, get: () => state });
  Object.defineProperty(document, "hidden", { configurable: true, get: () => state === "hidden" });
  window.__setVisibility = next => {
    state = next;
    document.dispatchEvent(new Event("visibilitychange"));
    if (next === "visible") for (const callback of queued.splice(0)) realRaf(callback);
  };
})();`;

async function prepare(page: Page): Promise<void> {
  await page.addInitScript({ content: VISIBILITY_SHIM });
}

const receivedFrames = (page: Page): Frame[] => sharedReceivedFrames<Frame>(page, { binary: true });

const collected = new WeakMap<Page, { sent: Frame[]; received: Frame[] }>();
function collect(page: Page): { sent: Frame[]; received: Frame[] } {
  const existing = collected.get(page);
  if (existing !== undefined) return existing;
  const entry = { sent: sentFrames<Frame>(page), received: receivedFrames(page) };
  collected.set(page, entry);
  return entry;
}

const acks = (frames: Frame[]): Frame[] => frames.filter(frame => frame.command === "roots/ack");

const chatRegion = (page: Page) => page.locator("#chat-region");
const marker = (page: Page) => page.locator("#app .chat-unseen-marker");
const pill = (page: Page) => page.locator("#app button.jump-to-latest");
const cue = (page: Page) => page.locator("#app .jump-to-latest-cue");
const composer = (page: Page) => page.locator("textarea[data-role='composer-input']");
const cards = (page: Page) => page.locator("#running-region .card");

async function setVisible(page: Page, visible: boolean): Promise<void> {
  await page.evaluate(next => (window as unknown as { __setVisibility(s: string): void }).__setVisibility(next), visible ? "visible" : "hidden");
}

/** Fill and send without waiting for the turn to settle (a permission prompt
 * deliberately keeps the turn open). */
async function submit(page: Page, text: string): Promise<void> {
  await expect(composer(page)).toBeEnabled({ timeout: 30_000 });
  await composer(page).fill(text);
  await composer(page).press("Enter");
}

async function sendPrompt(page: Page, text: string): Promise<void> {
  await submit(page, text);
  await expect(timeline(page)).toContainText(text, { timeout: 20_000 });
  await expect(page.locator("[data-role='composer-btn']")).toHaveText("Send", { timeout: 30_000 });
}

/** The one delegated scroll interaction that opens the read gate. */
async function wheelTimeline(page: Page): Promise<void> {
  await timeline(page).hover();
  await page.mouse.wheel(0, 160);
}

async function markerNextId(page: Page): Promise<string | null> {
  return page.evaluate(() => {
    const node = document.querySelector("#app .chat-unseen-marker");
    return (node?.nextElementSibling as HTMLElement | null)?.dataset.id ?? null;
  });
}

/** Open a second document on the same root (the appender / second reader). */
async function secondDocument(
  context: { newPage(): Promise<Page> },
  url: string,
  dir: string,
  errors: string[],
  onPage?: (page: Page) => Promise<void>,
): Promise<Page> {
  const second = await context.newPage();
  await prepare(second);
  collect(second);
  second.on("pageerror", error => errors.push(error.message));
  if (onPage !== undefined) await onPage(second);
  await second.goto(`${new URL(url).origin}/`);
  await openProject(second, url, dir);
  return second;
}

/** Present the one open root from the rail (the click is outside the mount). */
async function presentRoot(page: Page): Promise<void> {
  if (await page.locator("#shell-drawer").isVisible()) await page.locator("#shell-drawer-close").click();
  await expect(cards(page)).toHaveCount(1, { timeout: 30_000 });
  await cards(page).nth(0).locator(".card-main").click();
  await expect(chatRegion(page)).toHaveAttribute("data-display", "live", { timeout: 20_000 });
  await expect(page.locator("#app")).toHaveAttribute("data-connection", "live", { timeout: 20_000 });
}

/** Owns the page's stream sockets: detach closes the live one and holds the
 * retry at the edge, release connects it. Installed BEFORE navigation so the
 * first socket is proxied too — no reload, so renderer state survives. */
type StreamHost = { detach(): Promise<void>; release(): Promise<void> };
async function holdStreams(page: Page): Promise<StreamHost> {
  let current: WebSocketRoute | undefined;
  let upstream: WebSocketRoute | undefined;
  let held: WebSocketRoute | undefined;
  let holdNext = false;
  await page.routeWebSocket(/\/api\/stream$/, ws => {
    if (holdNext) { holdNext = false; held = ws; return; }
    current = ws;
    upstream = ws.connectToServer();
  });
  return {
    async detach() {
      expect(current).toBeDefined();
      holdNext = true;
      await current!.close({ code: 1011, reason: "transient test close" });
      await upstream?.close();
      await expect(page.locator("#app")).toHaveAttribute("data-connection", "reconnecting", { timeout: 15_000 });
      await expect.poll(() => held !== undefined, { timeout: 15_000 }).toBe(true);
    },
    async release() {
      current = held!;
      held = undefined;
      upstream = current.connectToServer();
      await expect(page.locator("#app")).toHaveAttribute("data-connection", "live", { timeout: 30_000 });
      await expectNoStatus(page);
    },
  };
}

test("the read-ack gate starts closed after a resume install", async ({ page, context }) => {
  const ctx = await resumeServer();
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  try {
    await prepare(page);
    collect(page);
    await openChat(page, ctx.server.url, ctx.project);
    await expect(chatRegion(page)).toHaveAttribute("data-display", "live");
    await sendPrompt(page, "seed the transcript");

    let host: StreamHost | undefined;
    const b = await secondDocument(context, ctx.server.url, ctx.project, errors, async second => {
      host = await holdStreams(second);
    });
    const bb = collect(b);
    await presentRoot(b);

    // Unread content while the tab is hidden: the marker appears, no ack.
    await setVisible(b, false);
    await sendPrompt(page, "appended while the reading tab is away");
    await expect(timeline(b)).toContainText("appended while the reading tab is away", { timeout: 20_000 });
    await expect(marker(b)).toHaveCount(1);
    expect(acks(bb.sent)).toEqual([]);

    // D-18/D-19: the resume install keeps the unread marker and acks nothing.
    await host!.detach();
    await host!.release();
    await expect(marker(b)).toHaveCount(1);
    await expect(chatRegion(b)).toHaveAttribute("data-display", "live");
    await b.waitForTimeout(700);
    expect(acks(bb.sent)).toEqual([]);

    // A visibility transition is not an interaction either.
    await setVisible(b, true);
    await b.waitForTimeout(700);
    expect(acks(bb.sent)).toEqual([]);

    // The first qualifying interaction acks the rendered revision, once.
    const chatId = presentedChatId(bb.received);
    expect(chatId.length).toBeGreaterThan(0);
    const revision = renderedRevision(bb.received, chatId);
    expect(revision).toBeGreaterThan(0);
    await wheelTimeline(b);
    await expect.poll(() => acks(bb.sent).length).toBe(1);
    const ack = acks(bb.sent)[0];
    expect(ack.chatId).toBe(chatId);
    expect(ack.revision).toBe(revision);
    expect(errors).toEqual([]);
  } finally { await ctx.dispose(); }
});

test("first unseen outranks the saved anchor across a refresh", async ({ page, context }) => {
  const ctx = await resumeServer();
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  try {
    await prepare(page);
    await openChat(page, ctx.server.url, ctx.project);
    await expect(chatRegion(page)).toHaveAttribute("data-display", "live");
    await sendPrompt(page, "corpus: seed the transcript");

    const b = await secondDocument(context, ctx.server.url, ctx.project, errors);
    const bb = collect(b);
    // A short reading window keeps the unread row reachable above the pin edge.
    await b.setViewportSize({ width: 1000, height: 460 });
    await presentRoot(b);
    // The reader parks at the top of the transcript and reports the anchor.
    await timeline(b).evaluate(el => { el.scrollTop = 0; });
    await expect.poll(() => bb.sent.some(frame => frame.command === "chat/anchor"), { timeout: 15_000 }).toBe(true);
    const anchorBefore = await topRowId(b);
    expect(anchorBefore).not.toBeNull();

    // New content arrives while the reader sits above it: unread for B.
    await sendPrompt(page, "corpus: appended after the anchor");
    await expect(timeline(b)).toContainText("appended after the anchor", { timeout: 20_000 });
    await expect(marker(b)).toHaveCount(1);
    const unseenId = await markerNextId(b);
    expect(unseenId).not.toBeNull();
    expect(await rowIds(b)).toContain(anchorBefore!);

    await b.reload();
    await expect(chatRegion(b)).toHaveAttribute("data-display", "live", { timeout: 30_000 });
    await expect(marker(b)).toHaveCount(1);
    // D-20: the unread marker wins over the saved anchor above it.
    expect(await markerNextId(b)).toBe(unseenId);
    await expect.poll(() => topRowId(b), { timeout: 15_000 }).toBe(unseenId);
    expect(errors).toEqual([]);
  } finally { await ctx.dispose(); }
});

test("the return cue survives a reconnect and the reader does not move", async ({ page, context }) => {
  const ctx = await resumeServer();
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  try {
    await prepare(page);
    await openChat(page, ctx.server.url, ctx.project);
    await expect(chatRegion(page)).toHaveAttribute("data-display", "live");
    await sendPrompt(page, "corpus: seed the transcript");

    let host: StreamHost | undefined;
    const b = await secondDocument(context, ctx.server.url, ctx.project, errors, async second => {
      host = await holdStreams(second);
    });
    const bb = collect(b);
    await b.setViewportSize({ width: 1000, height: 460 });
    await presentRoot(b);
    // Detach above the bottom, then let content grow below: the cue latches.
    await expect.poll(() => timeline(b).evaluate(el => el.scrollHeight - el.clientHeight), { timeout: 15_000 }).toBeGreaterThan(100);
    await timeline(b).evaluate(el => { el.scrollTop = Math.max(0, el.scrollHeight - el.clientHeight - 60); });
    await expect(pill(b)).toBeVisible({ timeout: 15_000 });
    await expect.poll(() => bb.sent.some(frame => frame.command === "chat/anchor"), { timeout: 15_000 }).toBe(true);
    await sendPrompt(page, "corpus: growth below the reader");
    await expect(cue(b)).toBeVisible({ timeout: 20_000 });
    await expect(pill(b)).toHaveAttribute("aria-label", "New activity below — jump to latest message");
    // Acknowledge without scrolling, so the resume restores the saved anchor
    // instead of the (now read) unread marker.
    await b.evaluate(() => {
      document.querySelector("#app [data-role='timeline']")?.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
    });
    await expect.poll(() => acks(bb.sent).length, { timeout: 15_000 }).toBeGreaterThan(0);
    await expect(marker(b)).toHaveCount(0, { timeout: 15_000 });
    const scrollBefore = await timeline(b).evaluate(el => el.scrollTop);
    const topBefore = await topRowId(b);

    await host!.detach();
    await host!.release();
    await b.waitForTimeout(400);
    // D-21: the detached state and the cue survive the install untouched.
    await expect(pill(b)).toBeVisible();
    await expect(cue(b)).toBeVisible();
    await expect(pill(b)).toHaveAttribute("aria-label", "New activity below — jump to latest message");
    // The same reading position: the same top row, and within one row's pixels
    // (the restore lands on the saved anchor's top, not on the raw offset).
    expect(await topRowId(b)).toBe(topBefore);
    expect(Math.abs(await timeline(b).evaluate(el => el.scrollTop) - scrollBefore)).toBeLessThanOrEqual(20);
    expect(errors).toEqual([]);
  } finally { await ctx.dispose(); }
});

test("the cue clears silently at the pin edge after a resume", async ({ page, context }) => {
  const ctx = await resumeServer();
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  try {
    await prepare(page);
    await openChat(page, ctx.server.url, ctx.project);
    await expect(chatRegion(page)).toHaveAttribute("data-display", "live");
    // The corpus seed (not a bare reply) gives the short window below enough
    // content: UI refresh 3d collapses the agent's stderr noise into one row.
    await sendPrompt(page, "corpus: seed the transcript");

    let host: StreamHost | undefined;
    const b = await secondDocument(context, ctx.server.url, ctx.project, errors, async second => {
      host = await holdStreams(second);
    });
    await b.setViewportSize({ width: 1000, height: 460 });
    await presentRoot(b);
    // Detached with the cue, exactly as in the case above.
    await expect.poll(() => timeline(b).evaluate(el => el.scrollHeight - el.clientHeight), { timeout: 15_000 }).toBeGreaterThan(100);
    await timeline(b).evaluate(el => { el.scrollTop = Math.max(0, el.scrollHeight - el.clientHeight - 60); });
    await expect(pill(b)).toBeVisible({ timeout: 15_000 });
    await sendPrompt(page, "corpus: growth below the reader");
    await expect(cue(b)).toBeVisible({ timeout: 20_000 });
    const detachedBefore = await timeline(b).evaluate(el => el.scrollHeight - el.scrollTop - el.clientHeight);
    expect(detachedBefore).toBeGreaterThan(40);

    await host!.detach();
    // The reader comes back to a taller window: the saved anchor now ends
    // within the pin edge, so the install must land on it without announcing.
    await b.setViewportSize({ width: 1000, height: 1000 });
    await host!.release();
    await b.waitForTimeout(500);

    // D-21/§7.5: the pill hides and no cue lingers, with no announcement.
    await expect(pill(b)).toBeHidden();
    await expect(cue(b)).toBeHidden();
    await expect(pill(b)).toHaveAttribute("aria-label", "Jump to latest message");
    await expectNoStatus(page);
    expect(errors).toEqual([]);
  } finally { await ctx.dispose(); }
});

test("a reconnect produces no reveal frame", async ({ page }) => {
  const ctx = await resumeServer();
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  try {
    await prepare(page);
    const wire = collect(page);
    const host = await holdStreams(page);
    await openChat(page, ctx.server.url, ctx.project);
    await expect(chatRegion(page)).toHaveAttribute("data-display", "live");
    await sendPrompt(page, "seed the transcript");
    const scrollBefore = await timeline(page).evaluate(el => el.scrollTop);
    const receivedBefore = wire.received.length;
    const sentBefore = wire.sent.length;

    // A hidden→visible transition DURING the reconnect window is the one
    // transition a reveal would be tempted to produce (D-22, OQ-3).
    await host.detach();
    await setVisible(page, false);
    await setVisible(page, true);
    await host.release();
    await page.waitForTimeout(500);

    expect(wire.received.slice(receivedBefore).filter(frame => frame.t === "reveal")).toEqual([]);
    expect(wire.sent.slice(sentBefore).filter(frame => frame.t === "reveal")).toEqual([]);
    // No scroll-to-bottom: the reader keeps its position.
    expect(await timeline(page).evaluate(el => el.scrollTop)).toBe(scrollBefore);
    expect(errors).toEqual([]);
  } finally { await ctx.dispose(); }
});
