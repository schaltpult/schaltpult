// 56-12 (SUB-16, PAR-064): child unread and acknowledgement in real Chromium.
// A real built server, a real bundle and a real agent child — no DOM stubs.
// Two tabs on one project keep independent read state: a child's dot and the
// parent rollup are projected from this connection's own unread, and only an
// installed, visible, interacted child display acknowledges that child's own
// revision. A hidden tab, a row display, a root interaction and newer content
// never clear what the user has not seen, and the other tab's draft, scroll and
// viewport stay untouched.
import { expect, type Page } from "@playwright/test";
import { receivedFrames as sharedReceivedFrames, sentFrames, type WireFrame } from "./support/frames";
import { openChat, openProject } from "./support/openChat";
import { startServerWith, test } from "./support/serverHarness";
import { otherTabMessageFrames } from "../support/messageBar";
import { startSubagentServer } from "./support/subagentServer";
import { collectErrors } from "./support/pageErrors";

test.setTimeout(240_000);

type Ctx = {
  server: Awaited<ReturnType<typeof startServerWith>>;
  project: string;
  markerLines: () => Promise<string[]>;
  release: () => Promise<void>;
  waitForMarker: (prefix: string, minCount: number) => Promise<void>;
  dispose: () => Promise<void>;
};

async function childServer(prefix: string): Promise<Ctx> {
  return startSubagentServer({ prefix: `acp-${prefix}`, release: true });
}

/** Headless Chromium never hides a page; the shim owns the truth the app reads
 * (the same one unreadAck.spec uses, including queued rAF while hidden). */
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

const receivedFrames = (page: Page): WireFrame[] => sharedReceivedFrames<WireFrame>(page, { binary: true });

const childAcks = (frames: WireFrame[]): WireFrame[] =>
  frames.filter(frame => frame.command === "roots/ack" && typeof frame.childId === "string");

const composer = (page: Page) => page.locator("textarea[data-role='composer-input']");
const card = (page: Page) => page.locator("#running-region .card").first();
const rollup = (page: Page) => card(page).locator(".card-descendant");
const childRows = (page: Page) => page.locator("#running-region .card .child-row[data-child-id]");
const rowByTitle = (page: Page, title: string) =>
  childRows(page).filter({ has: page.locator(".child-title", { hasText: title }) }).first();
const rowDot = (page: Page, title: string) => rowByTitle(page, title).locator(".unread-dot");
const childTimeline = (page: Page) => page.locator("[data-role='timeline'][aria-label='Subagent conversation']");
const rootTimeline = (page: Page) => page.locator("[data-role='timeline']").first();
const designation = (page: Page) => page.locator("[data-role='child-designation']");
const breadcrumb = (page: Page) => page.locator("[data-role='child-breadcrumb']");

const expectRowUnread = (page: Page, title: string) => expect(rowDot(page, title)).not.toHaveAttribute("hidden", /.*/);
const expectRowRead = (page: Page, title: string) => expect(rowDot(page, title)).toHaveAttribute("hidden", /.*/);

async function send(page: Page, text: string): Promise<void> {
  await composer(page).fill(text);
  await composer(page).press("Enter");
}

/** A delegated interaction inside the chat mount; the only thing that opens
 * the ack gate (never a focus restore or a background frame). */
async function interact(page: Page): Promise<void> {
  await page.evaluate(() => {
    document.querySelector("#app [data-role='chat-mount']")
      ?.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
  });
}

async function selectChild(page: Page, title: string): Promise<void> {
  await rowByTitle(page, title).locator(".child-row-main").click();
  await expect(designation(page)).toContainText(title, { timeout: 20_000 });
  await expect(page.locator("#chat-region")).toHaveAttribute("data-display", "live");
}

async function backToRoot(page: Page): Promise<void> {
  await breadcrumb(page).locator(".crumb").first().click();
  await expect(page.locator("#chat-region")).toHaveAttribute("data-display", "live");
}

async function secondTab(
  context: { newPage(): Promise<Page> },
  url: string,
  project: string,
  errors: string[],
  consoleErrors: string[],
  beforeNavigate?: (page: Page) => Promise<void>,
): Promise<Page> {
  const second = await context.newPage();
  if (beforeNavigate !== undefined) await beforeNavigate(second);
  second.on("pageerror", error => errors.push(error.message));
  second.on("console", message => { if (message.type() === "error") consoleErrors.push(message.text()); });
  // The hash token is single-use: a second tab shares this context's session
  // cookie and must not replay it (a replayed token would 401 on boot).
  await second.goto(`${new URL(url).origin}/`);
  await openProject(second, url, project);
  return second;
}

/** Open the project's one live root from the rail (never a new launch). */
async function presentRoot(page: Page, title: string): Promise<void> {
  if (await page.locator("#shell-drawer").isVisible()) await page.locator("#shell-drawer-close").click();
  await card(page).locator(".card-main").click();
  await expect(page.locator("#chat-region-title")).toHaveText(title, { timeout: 20_000 });
  await expect(page.locator("#chat-region")).toHaveAttribute("data-display", "live");
}

test("two tabs see the child dot and the parent rollup; only a visible displayed child interaction clears one tab", async ({ page, context }) => {
  const ctx = await childServer("acp-child-unread");
  const errors = collectErrors(page);
  const sentA = sentFrames<WireFrame>(page);
  try {
    await openChat(page, ctx.server.url, ctx.project);
    await expect(card(page).locator(".card-state")).toHaveText("Ready", { timeout: 30_000 });
    const title = (await card(page).locator(".card-title").textContent() ?? "").trim();

    // Both tabs exist before anything streams: unread is a per-connection
    // fact of appends this connection was live for.
    const b = await secondTab(context, ctx.server.url, ctx.project, errors.pageErrors, errors.consoleErrors);
    const receivedB = receivedFrames(b);
    const sentB = sentFrames<WireFrame>(b);
    await presentRoot(b, title);

    // (1) Two children stream with neither tab displaying a child.
    await send(page, "child:recovery");
    await expect(rowByTitle(page, "Researcher")).toHaveCount(1, { timeout: 30_000 });
    await expectRowUnread(page, "Researcher");
    await expectRowUnread(page, "Reader");
    await expect(rollup(page)).toHaveText("2 with new activity");

    await expectRowUnread(b, "Researcher");
    await expectRowUnread(b, "Reader");
    await expect(rollup(b)).toHaveText("2 with new activity");

    // B's own views are captured before A acknowledges anything.
    await composer(b).fill("tab-b draft stays put");
    const draftB = await composer(b).inputValue();
    const scrollB = await rootTimeline(b).evaluate(el => el.scrollTop);
    sentB.length = 0;

    // (2) A displays the child and interacts; only A's own slots clear.
    await selectChild(page, "Researcher");
    await expect(page.locator("#chat-region")).toHaveAttribute("data-display", "live");
    const sentAFrom = sentA.length;
    await interact(page);
    await expect.poll(() => childAcks(sentA.slice(sentAFrom)).length).toBe(1);
    const ack = childAcks(sentA.slice(sentAFrom))[0];
    expect(typeof ack.chatId).toBe("string");
    expect(typeof ack.childId).toBe("string");
    expect(typeof ack.revision).toBe("number");

    await expectRowRead(page, "Researcher");
    await expectRowUnread(page, "Reader");
    await expect(rollup(page)).toHaveText("1 with new activity");
    expect(otherTabMessageFrames(receivedB)).toEqual([]);

    // B was never acknowledged: its dot, rollup, draft, scroll and view are
    // exactly what they were.
    await b.waitForTimeout(400);
    await expectRowUnread(b, "Researcher");
    await expectRowUnread(b, "Reader");
    await expect(rollup(b)).toHaveText("2 with new activity");
    expect(await composer(b).inputValue()).toBe(draftB);
    expect(await rootTimeline(b).evaluate(el => el.scrollTop)).toBe(scrollB);
    expect(childAcks(sentB)).toEqual([]);
    expect(errors.pageErrors).toEqual([]);
    expect(errors.consoleErrors).toEqual([]);
  } finally { await ctx.dispose(); }
});

test("newer child content returns the dot and a root display never clears the child", async ({ page }) => {
  const ctx = await childServer("acp-child-late");
  const errors = collectErrors(page);
  const sent = sentFrames<WireFrame>(page);
  try {
    await openChat(page, ctx.server.url, ctx.project);
    await expect(card(page).locator(".card-state")).toHaveText("Ready", { timeout: 30_000 });

    await send(page, "child:recovery");
    await expectRowUnread(page, "Researcher");
    await selectChild(page, "Researcher");
    await interact(page);
    await expect.poll(() => childAcks(sent).length).toBe(1);
    await expectRowRead(page, "Researcher");

    // (3) Newer content for the same child arrives while it is displayed.
    await backToRoot(page);
    await send(page, "hold child:stream:3");
    await ctx.waitForMarker("prompt-hold", 1);
    await selectChild(page, "Researcher");
    await ctx.release();
    await ctx.waitForMarker("child-stream:3", 1);
    await expect(childTimeline(page)).toContainText("child chunk 3", { timeout: 20_000 });
    await expectRowUnread(page, "Researcher");
    await expect(rollup(page)).toHaveText("2 with new activity");

    // The next interaction acknowledges only the newer revision.
    const beforeNew = childAcks(sent).length;
    await interact(page);
    await expect.poll(() => childAcks(sent).length).toBe(beforeNew + 1);
    await expectRowRead(page, "Researcher");

    // (4) A root display and a root interaction never clear the child.
    await backToRoot(page);
    await interact(page);
    await page.waitForTimeout(300);
    // Reader kept its unread throughout; the root interaction acknowledged only
    // the root's own revision space.
    await expectRowUnread(page, "Reader");
    await expect(rollup(page)).toHaveText("1 with new activity");
    expect(errors.pageErrors).toEqual([]);
    expect(errors.consoleErrors).toEqual([]);
  } finally { await ctx.dispose(); }
});

test("a hidden tab never acknowledges the child it displays", async ({ page, context }) => {
  const ctx = await childServer("acp-child-hidden");
  const errors = collectErrors(page);
  try {
    await openChat(page, ctx.server.url, ctx.project);
    await expect(card(page).locator(".card-state")).toHaveText("Ready", { timeout: 30_000 });
    const title = (await card(page).locator(".card-title").textContent() ?? "").trim();

    const b = await secondTab(context, ctx.server.url, ctx.project, errors.pageErrors, errors.consoleErrors, async target => {
      await target.addInitScript({ content: VISIBILITY_SHIM });
    });
    await presentRoot(b, title);
    const sentB = sentFrames<WireFrame>(b);

    await send(page, "child:recovery");
    await expectRowUnread(b, "Researcher");
    await selectChild(b, "Researcher");
    // The child is installed and displayed, then the document goes hidden.
    await b.evaluate(() => (window as unknown as { __setVisibility(s: string): void }).__setVisibility("hidden"));
    await interact(b);
    await b.waitForTimeout(500);
    expect(childAcks(sentB)).toEqual([]);

    // New content arrives while B is hidden and B never becomes visible again.
    await send(page, "hold child:stream:1");
    await ctx.waitForMarker("prompt-hold", 1);
    await ctx.release();
    await ctx.waitForMarker("child-stream:1", 1);
    await b.waitForTimeout(500);
    expect(childAcks(sentB)).toEqual([]);
    await expectRowUnread(b, "Researcher");
    expect(errors.pageErrors).toEqual([]);
    expect(errors.consoleErrors).toEqual([]);
  } finally { await ctx.dispose(); }
});
