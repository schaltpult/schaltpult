// 29-01 (FIX-18, A-10): switch-away/switch-back must land the promised row at
// the timeline viewport top. The bug was a document-absolute offsetTop used as
// the scroll container's scrollTop, which only a real browser can expose — the
// fake DOM masked it. Geometry is measured, never hard-coded.
import { test, expect, type Page } from "@playwright/test";
import { openRenderer, type Renderer } from "./support/rendererHarness.js";
import { rowTop, topStraddlingRow } from "./support/timelineRows.js";

const CHAT = "c1";
const ROW_COUNT = 80;

function items(): Record<string, unknown>[] {
  return Array.from({ length: ROW_COUNT }, (_, i) => ({ type: "notice", id: `n${i}`, text: `row ${i}` }));
}

function assertNoErrors(r: Renderer): void {
  expect(r.pageErrors(), r.pageErrors().join("\n")).toEqual([]);
}

/** Row top relative to the timeline viewport (scroll-independent). */
async function rowOffset(page: Page, id: string): Promise<number> {
  return page.evaluate((rowId) => {
    const timeline = document.querySelector("[data-role=\"timeline\"]") as HTMLElement;
    const row = document.querySelector(`[data-id="${rowId}"]`) as HTMLElement;
    return row.getBoundingClientRect().top - timeline.getBoundingClientRect().top;
  }, id);
}

/** Row's border-box top in the timeline's content space — the same rect-based
 * coordinate the renderer's `rowTop` uses (includes the 4 px row margins). */
/** Real row pitch: consecutive row tops differ by the row height AND the
 * collapsed 4 px margin, which `offsetHeight` alone does not include. */
async function rowPitch(page: Page): Promise<number> {
  return (await rowTop(page, "n1")) - (await rowTop(page, "n0"));
}

async function metrics(page: Page): Promise<{ rowHeight: number; clientHeight: number; scrollHeight: number; scrollTop: number }> {
  return page.evaluate(() => {
    const timeline = document.querySelector("[data-role=\"timeline\"]") as HTMLElement;
    const first = timeline.querySelector("[data-id]") as HTMLElement;
    return {
      rowHeight: first.getBoundingClientRect().height,
      clientHeight: timeline.clientHeight,
      scrollHeight: timeline.scrollHeight,
      scrollTop: timeline.scrollTop,
    };
  });
}

/** Scroll by the REAL row pitch (height + margin), not the border-box height. */
async function scrollToRow(page: Page, index: number, pitch: number, baseline: number): Promise<void> {
  await page.evaluate(({ i, p, b }) => {
    const timeline = document.querySelector("[data-role=\"timeline\"]") as HTMLElement;
    // Isolate the renderer's own restore: native scroll anchoring would
    // otherwise mask a missing assignment.
    timeline.style.overflowAnchor = "none";
    timeline.scrollTop = b + i * p;
  }, { i: index, p: pitch, b: baseline });
}

async function disableNativeAnchoring(page: Page): Promise<void> {
  await page.evaluate(() => {
    (document.querySelector("[data-role=\"timeline\"]") as HTMLElement).style.overflowAnchor = "none";
  });
}

async function deliverSnapshot(r: Renderer, firstUnseenItemId?: string): Promise<void> {
  await r.receive({
    t: "snapshot", chatId: CHAT, rev: 1, items: items(),
    ...(firstUnseenItemId === undefined ? {} : { firstUnseenItemId }),
  });
}

/** An index whose content above exceeds one viewport, leaving room below. */
function targetIndex(clientHeight: number, pitch: number): number {
  return Math.ceil(clientHeight / pitch) + 2;
}

test("switch-back restores the saved anchor row at the timeline viewport top", async ({ browser }) => {
  const ctx = await browser.newContext({ viewport: { width: 360, height: 480 } });
  const r = await openRenderer(ctx);
  try {
    await r.showChat({ chatId: CHAT });
    await deliverSnapshot(r);
    await expect(r.page.locator('[data-id="n0"]')).toHaveCount(1);
    const before = await metrics(r.page);
    expect(before.scrollHeight, "fixture must overflow the timeline").toBeGreaterThan(before.clientHeight);
    const pitch = await rowPitch(r.page);
    expect(pitch, "real pitch includes the row margin").toBeGreaterThan(before.rowHeight);
    const baseline = await rowTop(r.page, "n0");
    const index = targetIndex(before.clientHeight, pitch);
    expect(index * pitch, "content above the target exceeds one viewport")
      .toBeGreaterThan(before.clientHeight);

    await scrollToRow(r.page, index, pitch, baseline);
    const expectedTop = await topStraddlingRow(r.page);
    expect(expectedTop, "the fixture must have a row at the viewport top").not.toBeNull();
    // Switch away: the outgoing chat reports its top visible row.
    await r.receive({
      t: "view", view: "show-chat", chatId: "c2", cwd: "/workspace/repo",
      bannerTitle: "agent", availableCommands: null, sessionOptions: { source: "none" },
    });
    const anchor = await r.waitForMessage((m) => m.command === "chat/anchor" && m.chatId === CHAT);
    expect(anchor.anchorItemId, "the reported anchor is the row actually at the viewport top").toBe(expectedTop);
    expect(anchor.pinned).toBe(false);

    // Switch back with that anchor and the replayed snapshot.
    await r.showChat({ chatId: CHAT, anchorItemId: anchor.anchorItemId, pinned: false });
    await disableNativeAnchoring(r.page);
    await deliverSnapshot(r);
    await expect(r.page.locator(`[data-id="${anchor.anchorItemId}"]`)).toHaveCount(1);
    expect(Math.abs(await rowOffset(r.page, anchor.anchorItemId!)), "the anchor row aligns with the viewport top")
      .toBeLessThanOrEqual(1);
    expect((await metrics(r.page)).scrollTop, "restoration actually scrolled").toBeGreaterThan(0);
    assertNoErrors(r);
  } finally { await ctx.close(); }
});

test("first-unseen wins over the saved anchor on switch-back", async ({ browser }) => {
  const ctx = await browser.newContext({ viewport: { width: 360, height: 480 } });
  const r = await openRenderer(ctx);
  try {
    await r.showChat({ chatId: CHAT });
    await deliverSnapshot(r);
    await expect(r.page.locator('[data-id="n0"]')).toHaveCount(1);
    const before = await metrics(r.page);
    expect(before.scrollHeight, "fixture must overflow the timeline").toBeGreaterThan(before.clientHeight);
    const index = targetIndex(before.clientHeight, before.rowHeight);
    const unseen = `n${index}`;
    const otherAnchor = `n${index + 8}`;

    // The anchor points elsewhere; first-unseen must still win.
    await r.showChat({ chatId: CHAT, anchorItemId: otherAnchor, pinned: false });
    await disableNativeAnchoring(r.page);
    await deliverSnapshot(r, unseen);
    await expect(r.page.locator(`[data-id="${unseen}"]`)).toHaveCount(1);
    expect(Math.abs(await rowOffset(r.page, unseen)), "the first-unseen row aligns with the viewport top")
      .toBeLessThanOrEqual(1);
    expect(Math.abs(await rowOffset(r.page, otherAnchor)), "the saved anchor is not the landing row")
      .toBeGreaterThan(1);
    assertNoErrors(r);
  } finally { await ctx.close(); }
});

test("no ids still fall back to the bottom", async ({ browser }) => {
  const ctx = await browser.newContext({ viewport: { width: 360, height: 480 } });
  const r = await openRenderer(ctx);
  try {
    await r.showChat({ chatId: CHAT });
    await disableNativeAnchoring(r.page);
    await deliverSnapshot(r);
    await expect(r.page.locator(`[data-id="n${ROW_COUNT - 1}"]`)).toHaveCount(1);
    const after = await metrics(r.page);
    expect(after.scrollHeight, "fixture must overflow the timeline").toBeGreaterThan(after.clientHeight);
    expect(after.scrollHeight - after.scrollTop - after.clientHeight, "the bottom fallback is clamped at the end")
      .toBeLessThanOrEqual(1);
    assertNoErrors(r);
  } finally { await ctx.close(); }
});
