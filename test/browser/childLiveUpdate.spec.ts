// 31-03 (POST-01): the child transcript's live-update guarantees in a real
// Chromium page — node identity across an op burst, pinned follow and
// scrolled-up offset preservation, in-place facts patching, the 240/320/480
// width ladder, and the cancelling focus fallback. Fake-DOM covers scoping and
// chrome; scroll and node identity are only trustworthy in a real browser.
import { designationFor } from "./support/copy.js";
import { type Page } from "@playwright/test";
import { expect, testWithOptions } from "./support/fixtures.js";
import { openChildView, showChild, type Renderer } from "./support/rendererHarness.js";
import { isMarked, mark, nextFrames } from "./support/domIdentity.js";
import { expectNoPageErrors } from "./support/rendererAssertions.js";

type Msg = Record<string, unknown>;

/** A child-facts patch carrying exactly the field set the renderer patches. */
function childFacts(overrides: Msg = {}): Msg {
  const v = showChild(overrides);
  return {
    t: "child-facts",
    chatId: v.chatId,
    childId: v.childId,
    designation: v.designation,
    breadcrumb: v.breadcrumb,
    pinnedNotice: v.pinnedNotice,
    cancelPermitted: v.cancelPermitted,
    cancelPending: v.cancelPending,
    historical: v.historical,
    usage: v.usage,
    usageHistorical: v.usageHistorical,
    ...(v.costLine !== undefined ? { costLine: v.costLine } : {}),
    dirs: v.dirs,
    ...(v.historicalBanner !== undefined ? { historicalBanner: v.historicalBanner } : {}),
    ...(v.gapLines !== undefined ? { gapLines: v.gapLines } : {}),
  };
}

const agentItem = (id: string, text: string): Msg => ({ type: "agent", id, html: `<p>${text}</p>` });

const appendOp = (id: string): Msg => ({
  t: "op",
  chatId: "root1",
  childId: "ch-1",
  rev: 2,
  op: { kind: "append", item: agentItem(id, `burst ${id}`) },
});

/** Activation: show-child view + a child snapshot (now carrying childId). */
async function openChild(r: Renderer, items: Msg[] = [agentItem("m1", "first child item")]): Promise<Renderer> {
  return openChildView(r, { items });
}

/** Installs a MutationObserver that records any \[data-role='timeline-empty'\] insertion. */
async function watchEmpty(page: Page): Promise<void> {
  await page.evaluate(() => {
    const timeline = document.querySelector("[data-role='timeline']");
    if (timeline === null) throw new Error("no [data-role='timeline'] to observe");
    (window as unknown as { __emptySeen: boolean }).__emptySeen = false;
    new MutationObserver((records) => {
      for (const rec of records) {
        for (const node of Array.from(rec.addedNodes)) {
          if ((node as HTMLElement).dataset.role === "timeline-empty") {
            (window as unknown as { __emptySeen: boolean }).__emptySeen = true;
          }
        }
      }
    }).observe(timeline, { childList: true });
  });
}

function emptySeen(page: Page): Promise<boolean> {
  return page.evaluate(() => (window as unknown as { __emptySeen?: boolean }).__emptySeen === true);
}

testWithOptions("a twenty-op burst keeps [data-role='timeline'] and unchanged rows identical and never shows the empty guidance", { viewport: { width: 480, height: 400 } }, async ({ renderer: r }) => {
  await openChild(r);
  await expect(r.page.locator('[data-id="m1"]')).toHaveCount(1);
  await mark(r.page, "[data-role='timeline']");
  await mark(r.page, '[data-id="m1"]');
  await watchEmpty(r.page);

  for (let i = 0; i < 20; i++) await r.receive(appendOp(`b${i}`));

  await expect(r.page.locator('[data-id="b19"]')).toHaveCount(1);
  expect(await isMarked(r.page, "[data-role='timeline']"), "[data-role='timeline'] keeps its node").toBe(true);
  expect(await isMarked(r.page, '[data-id="m1"]'), "the unchanged row keeps its node").toBe(true);
  expect(await emptySeen(r.page), "no [data-role='timeline-empty'] frame during the burst").toBe(false);
  await expect(r.page.locator("[data-role='timeline-empty']")).toHaveCount(0);
  expectNoPageErrors(r);
});

testWithOptions("a burst while pinned to the bottom keeps the view at the bottom", { viewport: { width: 480, height: 400 } }, async ({ renderer: r }) => {
  const items = Array.from({ length: 40 }, (_, i) => agentItem(`seed-${i}`, `seed ${i}`));

  
  await openChild(r, items);
  await expect(r.page.locator('[data-id="seed-39"]')).toHaveCount(1);
  const scrollable = await r.page.evaluate(() => {
    const t = document.querySelector("[data-role='timeline']") as HTMLElement;
    return t.scrollHeight > t.clientHeight + 50;
  });
  expect(scrollable, "the seed transcript is taller than the viewport").toBe(true);

  await r.page.evaluate(() => {
    const t = document.querySelector("[data-role='timeline']") as HTMLElement;
    t.scrollTop = t.scrollHeight;
  });
  await nextFrames(r.page, 1);

  for (let i = 0; i < 20; i++) {
    await r.receive(appendOp(`pin-${i}`));
    await expect(r.page.locator(`[data-id="pin-${i}"]`)).toHaveCount(1);
    await nextFrames(r.page, 1);
    const atBottom = await r.page.evaluate(() => {
      const t = document.querySelector("[data-role='timeline']") as HTMLElement;
      return t.scrollHeight - t.scrollTop - t.clientHeight <= 1;
    });
    expect(atBottom, `still pinned after append ${i}`).toBe(true);
  }
  expectNoPageErrors(r);
});

testWithOptions("a burst while scrolled up keeps the reading offset and never snaps to the bottom", { viewport: { width: 480, height: 400 } }, async ({ renderer: r }) => {
  const items = Array.from({ length: 40 }, (_, i) => agentItem(`seed-${i}`, `seed ${i}`));

  
  await openChild(r, items);
  await expect(r.page.locator('[data-id="seed-39"]')).toHaveCount(1);
  const before = await r.page.evaluate(() => {
    const t = document.querySelector("[data-role='timeline']") as HTMLElement;
    t.scrollTop = Math.floor((t.scrollHeight - t.clientHeight) / 2);
    const row = document.querySelector('[data-id="seed-0"]') as HTMLElement;
    return { scrollTop: t.scrollTop, rowTop: row.getBoundingClientRect().top };
  });
  expect(before.scrollTop, "the seed view is scrolled up").toBeGreaterThan(0);

  for (let i = 0; i < 10; i++) await r.receive(appendOp(`read-${i}`));
  await expect(r.page.locator('[data-id="read-9"]')).toHaveCount(1);
  await nextFrames(r.page, 1);

  const after = await r.page.evaluate(() => {
    const t = document.querySelector("[data-role='timeline']") as HTMLElement;
    const row = document.querySelector('[data-id="seed-0"]') as HTMLElement;
    return { scrollTop: t.scrollTop, rowTop: row.getBoundingClientRect().top, atBottom: t.scrollHeight - t.scrollTop - t.clientHeight <= 1 };
  });
  expect(after.atBottom, "the view did not snap to the bottom").toBe(false);
  expect(Math.abs(after.scrollTop - before.scrollTop)).toBeLessThanOrEqual(1);
  expect(Math.abs(after.rowTop - before.rowTop)).toBeLessThanOrEqual(1);
  expectNoPageErrors(r);
});

testWithOptions("a patch that grows a row above the viewport compensates the reading offset", { viewport: { width: 480, height: 400 } }, async ({ renderer: r }) => {
  const items = Array.from({ length: 40 }, (_, i) => agentItem(`seed-${i}`, `seed ${i}`));

  
  await openChild(r, items);
  await expect(r.page.locator('[data-id="seed-39"]')).toHaveCount(1);
  const before = await r.page.evaluate(() => {
    const t = document.querySelector("[data-role='timeline']") as HTMLElement;
    // Chrome's own scroll anchoring would mask the renderer's burst logic;
    // disable it so only timelineView's compensation can hold the anchor.
    t.style.overflowAnchor = "none";
    t.scrollTop = Math.floor((t.scrollHeight - t.clientHeight) / 2);
    const anchor = document.querySelector('[data-id="seed-20"]') as HTMLElement;
    return { scrollTop: t.scrollTop, anchorTop: anchor.getBoundingClientRect().top };
  });
  expect(before.scrollTop, "the seed view is scrolled up").toBeGreaterThan(0);

  // Growth strictly above the viewport: without offset compensation the
  // anchor row would move down by the grown row's height.
  const long = Array.from({ length: 30 }, (_, i) => `<p>grown ${i}</p>`).join("");
  await r.receive({
    t: "op", chatId: "root1", childId: "ch-1", rev: 2,
    op: { kind: "patch", id: "seed-0", patch: agentItem("seed-0", long) },
  });
  await nextFrames(r.page, 1);

  const after = await r.page.evaluate(() => {
    const t = document.querySelector("[data-role='timeline']") as HTMLElement;
    const anchor = document.querySelector('[data-id="seed-20"]') as HTMLElement;
    return { scrollTop: t.scrollTop, anchorTop: anchor.getBoundingClientRect().top };
  });
  expect(after.scrollTop, "the burst compensated the growth above").toBeGreaterThan(before.scrollTop);
  expect(Math.abs(after.anchorTop - before.anchorTop), "the reading anchor did not move").toBeLessThanOrEqual(2);
  expectNoPageErrors(r);
});

testWithOptions("a facts patch changes the strip values while [data-role='timeline'] and the row nodes survive", { viewport: { width: 480, height: 400 } }, async ({ renderer: r }) => {
  await openChild(r);
  await expect(r.page.locator('[data-id="m1"]')).toHaveCount(1);
  await mark(r.page, "[data-role='timeline']");
  await mark(r.page, '[data-id="m1"]');
  // Checklist C item 3: a facts patch never moves the timeline scroll.
  const scrollBefore = await r.page.evaluate(() => {
    const t = document.querySelector("[data-role='timeline']") as HTMLElement;
    t.scrollTop = 0;
    return t.scrollTop;
  });

  await r.receive(childFacts({
    designation: designationFor("Builder"),
    pinnedNotice: "Assigned by Main.",
    usage: { used: 8, size: 9, cost: { amount: 0.4, currency: "USD" } },
    costLine: "Cost: $0.4",
    dirs: { cwd: "/other", additionalDirectories: ["/a", "/b"] },
  }));

  await expect(r.page.locator("[data-role='child-designation']")).toHaveText(designationFor("Builder"));
  await expect(r.page.locator("[data-role='child-notice']")).toHaveText("Assigned by Main.");
  await expect(r.page.locator("[data-role='child-usage']")).toContainText("Context 8/9");
  await expect(r.page.locator("[data-role='child-cost']")).toHaveText("Cost: $0.4");
  await expect(r.page.locator("[data-role='child-dirs']")).toHaveText("/other (+2 directories)");
  expect(await isMarked(r.page, "[data-role='timeline']"), "[data-role='timeline'] survives the facts patch").toBe(true);
  expect(await isMarked(r.page, '[data-id="m1"]'), "the row survives the facts patch").toBe(true);
  const scrollAfter = await r.page.evaluate(() => {
    return (document.querySelector("[data-role='timeline']") as HTMLElement).scrollTop;
  });
  expect(scrollAfter, "a facts patch does not move the scroll").toBe(scrollBefore);
  expectNoPageErrors(r);
});

testWithOptions("width ladder 240/320/480: no page overflow, ellipsis on designation and notice, full value on title", { viewport: { width: 480, height: 400 } }, async ({ renderer: r }) => {
  const designation = `Subagent · ${"VeryLongResearchAgentName".repeat(8)}`;
  const notice = `This subagent's work is assigned by ${"AnExtremelyLongParentConversationTitle".repeat(8)}.`;

  
  await openChild(r);
  await r.receive(childFacts({ designation, pinnedNotice: notice }));
  await expect(r.page.locator("[data-role='child-designation']")).toHaveText(designation);

  for (const width of [240, 320, 480]) {
    await r.page.setViewportSize({ width, height: 400 });
    await nextFrames(r.page, 1);
    const probe = await r.page.evaluate(() => {
      const d = document.querySelector("[data-role='child-designation']") as HTMLElement;
      const n = document.querySelector("[data-role='child-notice']") as HTMLElement;
      const footer = document.querySelector(".child-footer") as HTMLElement;
      const style = (el: HTMLElement) => getComputedStyle(el);
      return {
        pageOverflow: document.documentElement.scrollWidth > window.innerWidth,
        designation: { clipped: d.scrollWidth > d.clientWidth, overflow: style(d).textOverflow, title: d.title },
        notice: { clipped: n.scrollWidth > n.clientWidth, overflow: style(n).textOverflow, title: n.title },
        footerHeight: footer.getBoundingClientRect().height,
      };
    });
    expect(probe.pageOverflow, `no horizontal page overflow at ${width}px`).toBe(false);
    expect(probe.designation.overflow, `designation ellipsizes at ${width}px`).toBe("ellipsis");
    expect(probe.notice.overflow, `notice ellipsizes at ${width}px`).toBe("ellipsis");
    expect(probe.designation.title, `designation title carries the full value at ${width}px`).toBe(designation);
    expect(probe.notice.title, `notice title carries the full value at ${width}px`).toBe(notice);
    expect(probe.footerHeight, `footer stays one line at ${width}px`).toBeLessThan(30);
    if (width === 240) {
      expect(probe.designation.clipped, "designation is clipped at 240px").toBe(true);
      expect(probe.notice.clipped, "notice is clipped at 240px").toBe(true);
    }
  }
  expectNoPageErrors(r);
});

testWithOptions("cancelling: overlay text appears, the button is gone and focus reaches [data-role='timeline']", { viewport: { width: 480, height: 400 } }, async ({ renderer: r }) => {
  await openChild(r);
  await expect(r.page.locator("[data-role='child-cancel']")).toBeVisible();
  await r.page.locator("[data-role='child-cancel']").focus();
  expect(await r.page.evaluate(() => (document.activeElement as HTMLElement | null)?.dataset.role)).toBe("child-cancel");

  await r.receive(childFacts({ cancelPermitted: false, cancelPending: true }));

  await expect(r.page.locator("[data-role='child-cancelling']")).toHaveText("Cancelling…");
  await expect(r.page.locator("[data-role='child-cancel']")).toHaveCount(0);
  await expect.poll(() => r.page.evaluate(() => (document.activeElement as HTMLElement | null)?.dataset.role)).toBe("timeline");
  expectNoPageErrors(r);
});
