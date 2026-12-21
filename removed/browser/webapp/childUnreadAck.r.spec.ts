// Extracted from ./childUnreadAck.spec.ts by scripts/extract-r-tests.mjs — R-bucket tests only.
// Review, then: node scripts/test-tiers.mjs archive --bucket R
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
import { openChat } from "./support/openChat";
import { startServerWith, test } from "./support/serverHarness";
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
const designation = (page: Page) => page.locator("[data-role='child-designation']");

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

test("acknowledging one of two children leaves the other unread and the rollup counts one", async ({ page }) => {
  const ctx = await childServer("acp-child-two");
  const errors = collectErrors(page);
  const sent = sentFrames<WireFrame>(page);
  try {
    await openChat(page, ctx.server.url, ctx.project);
    await expect(card(page).locator(".card-state")).toHaveText("Ready", { timeout: 30_000 });
    await send(page, "child:recovery");
    await expectRowUnread(page, "Researcher");
    await expectRowUnread(page, "Reader");
    await expect(rollup(page)).toHaveText("2 with new activity");

    await selectChild(page, "Reader");
    await interact(page);
    await expect.poll(() => childAcks(sent).length).toBe(1);
    await expectRowRead(page, "Reader");
    await expectRowUnread(page, "Researcher");
    await expect(rollup(page)).toHaveText("1 with new activity");

    // The sibling's unread is a real future content fact, not a display reset.
    await page.waitForTimeout(300);
    await expectRowUnread(page, "Researcher");
    expect(errors.pageErrors).toEqual([]);
    expect(errors.consoleErrors).toEqual([]);
  } finally { await ctx.dispose(); }
});
