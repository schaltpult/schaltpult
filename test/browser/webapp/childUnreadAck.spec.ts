// 56-12 (SUB-16, PAR-064): child unread and acknowledgement in real Chromium.
// A real built server, a real bundle and a real agent child — no DOM stubs.
// Two tabs on one project keep independent read state: a child's dot and the
// parent rollup are projected from this connection's own unread, and only an
// installed, visible, interacted child display acknowledges that child's own
// revision. A hidden tab, a row display, a root interaction and newer content
// never clear what the user has not seen, and the other tab's draft, scroll and
// viewport stay untouched.
import { READY } from "../support/copy.js";
import { expect, type Page } from "@playwright/test";
import { receivedFrames as sharedReceivedFrames, sentFrames, type WireFrame } from "./support/frames";
import { openChat, openProjectTab, presentRoot as presentRootShared } from "./support/openChat";
import { test } from "./support/serverHarness";
import { otherTabMessageFrames } from "../support/messageBar";
import { startSubagentServer } from "./support/subagentServer";
import { collectErrors } from "./support/pageErrors";
import { installVisibilityShim, setVisibility } from "./support/visibility";
import { composer, typePrompt } from "./support/composer";
import { SLOW } from "./support/timeouts";
import { flushPageTasks, nextFrames } from "../support/waits.js";

// File-level Playwright timeout budget; per-test outliers keep a named override.
test.describe.configure({ timeout: SLOW });



function childServer(prefix: string) {
  return startSubagentServer({ prefix: `acp-${prefix}`, release: true });
}


const receivedFrames = (page: Page): WireFrame[] => sharedReceivedFrames<WireFrame>(page, { binary: true });

const childAcks = (frames: WireFrame[]): WireFrame[] =>
  frames.filter(frame => frame.command === "roots/ack" && typeof frame.childId === "string");

const card = (page: Page) => page.locator("#running-region [data-role='running-card']").first();
const rollup = (page: Page) => card(page).locator("[data-role='card-descendant']");
const childRows = (page: Page) => page.locator("#running-region [data-role='running-card'] [data-role='child-row'][data-child-id]");
const rowByTitle = (page: Page, title: string) =>
  childRows(page).filter({ has: page.locator("[data-role='child-title']", { hasText: title }) }).first();
const rowDot = (page: Page, title: string) => rowByTitle(page, title).locator("[data-role='unread-dot']");
const childTimeline = (page: Page) => page.locator("[data-role='timeline'][aria-label='Subagent chat']");
const rootTimeline = (page: Page) => page.locator("[data-role='timeline']").first();
const designation = (page: Page) => page.locator("[data-role='child-designation']");
const breadcrumb = (page: Page) => page.locator("[data-role='child-breadcrumb']");

const expectRowUnread = (page: Page, title: string) => expect(rowDot(page, title)).not.toHaveAttribute("hidden", /.*/);
const expectRowRead = (page: Page, title: string) => expect(rowDot(page, title)).toHaveAttribute("hidden", /.*/);

/** A delegated interaction inside the chat mount; the only thing that opens
 * the ack gate (never a focus restore or a background frame). */
async function interact(page: Page): Promise<void> {
  await page.evaluate(() => {
    document.querySelector("#app [data-role='chat-mount']")
      ?.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
  });
}

async function selectChild(page: Page, title: string): Promise<void> {
  await rowByTitle(page, title).locator("[data-role='child-row-main']").click();
  await expect(designation(page)).toContainText(title, { timeout: 20_000 });
  await expect(page.locator("#chat-region")).toHaveAttribute("data-display", "live");
}

async function backToRoot(page: Page): Promise<void> {
  await breadcrumb(page).locator("[data-role='crumb']").first().click();
  await expect(page.locator("#chat-region")).toHaveAttribute("data-display", "live");
}

async function secondTab(
  context: { newPage(): Promise<Page> },
  ctx: { server: { url: string }; project: string },
  consoleErrors: string[],
  beforeNavigate?: (page: Page) => Promise<void>,
): Promise<Page> {
  return openProjectTab(context, ctx, { install: beforeNavigate, consoleErrors });
}

/** Open the project's one live root from the rail (never a new launch). */
async function presentRoot(page: Page, title: string): Promise<void> {
  await presentRootShared(page, 0);
  await expect(page.locator("#chat-region-title")).toHaveText(title, { timeout: 20_000 });
  await expect(page.locator("#chat-region")).toHaveAttribute("data-display", "live");
}

test("two tabs see the child dot and the parent rollup; only a visible displayed child interaction clears one tab", async ({ page, context }) => {
  const ctx = await childServer("acp-child-unread");
  const errors = collectErrors(page);
  const sentA = sentFrames<WireFrame>(page);
  try {
    await openChat(page, ctx.server.url, ctx.project);
    await expect(card(page).locator("[data-role='card-state']")).toHaveText(READY, { timeout: 30_000 });
    const title = (await card(page).locator("[data-role='card-title']").textContent() ?? "").trim();

    // Both tabs exist before anything streams: unread is a per-connection
    // fact of appends this connection was live for.
    const b = await secondTab(context, ctx, errors.consoleErrors);
    const receivedB = receivedFrames(b);
    const sentB = sentFrames<WireFrame>(b);
    await presentRoot(b, title);

    // (1) Two children stream with neither tab displaying a child.
    await typePrompt(page, "child:recovery");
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
    await nextFrames(b, 2);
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
    await expect(card(page).locator("[data-role='card-state']")).toHaveText(READY, { timeout: 30_000 });

    await typePrompt(page, "child:recovery");
    await expectRowUnread(page, "Researcher");
    await selectChild(page, "Researcher");
    await interact(page);
    await expect.poll(() => childAcks(sent).length).toBe(1);
    await expectRowRead(page, "Researcher");

    // (3) Newer content for the same child arrives while it is displayed.
    await backToRoot(page);
    await typePrompt(page, "hold child:stream:3");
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
    const rootAcksBefore = sent.filter(frame => frame.command === "roots/ack" && typeof frame.childId !== "string").length;
    await backToRoot(page);
    // Only what was painted can be acknowledged, and the root has just come back.
    await nextFrames(page, 2);
    await interact(page);
    // The root interaction acks the root's own revision space; wait for that
    // explicit frame before reading the child's retained unread row.
    await expect.poll(() => sent.filter(frame => frame.command === "roots/ack" && typeof frame.childId !== "string").length)
      .toBeGreaterThan(rootAcksBefore);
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
    await expect(card(page).locator("[data-role='card-state']")).toHaveText(READY, { timeout: 30_000 });
    const title = (await card(page).locator("[data-role='card-title']").textContent() ?? "").trim();

    const b = await secondTab(context, ctx, errors.consoleErrors, async target => {
      await installVisibilityShim(target);
    });
    await presentRoot(b, title);
    const sentB = sentFrames<WireFrame>(b);

    await typePrompt(page, "child:recovery");
    await expectRowUnread(b, "Researcher");
    await selectChild(b, "Researcher");
    // The child is installed and displayed, then the document goes hidden.
    await setVisibility(b, "hidden");
    await interact(b);
    await flushPageTasks(b);
    expect(childAcks(sentB)).toEqual([]);

    // New content arrives while B is hidden and B never becomes visible again.
    await typePrompt(page, "hold child:stream:1");
    await ctx.waitForMarker("prompt-hold", 1);
    await ctx.release();
    await ctx.waitForMarker("child-stream:1", 1);
    // The frame reached the hidden page (DOM updated) without becoming an ack.
    await expect(childTimeline(b)).toContainText("child chunk 1", { timeout: 20_000 });
    await flushPageTasks(b);
    expect(childAcks(sentB)).toEqual([]);
    await expectRowUnread(b, "Researcher");
    expect(errors.pageErrors).toEqual([]);
    expect(errors.consoleErrors).toEqual([]);
  } finally { await ctx.dispose(); }
});
