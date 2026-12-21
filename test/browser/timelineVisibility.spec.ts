// 33-04: the visibility contracts only a real browser can prove — live timer
// truth across reasoning modes, focus/scroll survival on the in-place
// re-resolve path, and the 240/320/480 width ladder (normal + forced colors)
// for the thought head/body alignment and banner line 1. Chromium, workers 1.
import { test, expect, type Page } from "@playwright/test";
import { openRenderer, showChild as childView, type Renderer } from "./support/rendererHarness.js";

const WIDTHS = [240, 320, 480] as const;
const LONG_TITLE = `investigate-${"very".repeat(40)}-long-conversation-title`;
const LONG_TOKEN = `https://example.com/${"a".repeat(180)}`;

const VIEW_TOGGLE = "[data-role=view-menu-toggle]";
const VIEW_MENU = "[data-role=view-menu]";
const option = (kind: "reasoning" | "tool", mode: string): string =>
  `[data-role=visibility-option][data-kind=${kind}][data-mode=${mode}]`;
const THOUGHT_TOGGLE = '[data-id="th1"] .thought-toggle';
const THOUGHT_ELAPSED = '[data-id="th1"] .thought-elapsed';
const THOUGHT_BODY = '[data-id="th1"] .thought-body';

function assertNoErrors(r: Renderer): void {
  expect(r.pageErrors(), r.pageErrors().join("\n")).toEqual([]);
}

async function pushAppend(r: Renderer, item: Record<string, unknown>, rev = 1): Promise<void> {
  await r.receive({ t: "op", chatId: "c1", rev, op: { kind: "append", item } });
}

function thoughtItem(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    type: "thought", id: "th1", text: "thinking", html: "<p>Considering the contract</p>",
    createdAt: Date.now() - 5000, createdAtLabel: "2025-10-09 10:13:20",
    ...overrides,
  };
}

/** mm:ss label → whole seconds. */
function elapsedSeconds(text: string | null): number {
  const m = /^(\d{2}):(\d{2})$/.exec(text ?? "");
  expect(m, `unexpected elapsed label: ${text}`).not.toBeNull();
  return Number(m![1]) * 60 + Number(m![2]);
}

/** Marks a live element with an expando so a later query can prove identity. */
async function mark(page: Page, selector: string): Promise<void> {
  await page.evaluate((sel) => {
    const el = document.querySelector(sel);
    if (el) (el as unknown as Record<string, unknown>).__p33mark = true;
  }, selector);
}

async function isMarked(page: Page, selector: string): Promise<boolean> {
  return page.evaluate((sel) =>
    (document.querySelector(sel) as unknown as { __p33mark?: boolean } | null)?.__p33mark === true, selector);
}

/** Programmatic click: the real handler without moving focus off a row. */
async function clickProgrammatic(page: Page, selector: string): Promise<void> {
  await page.evaluate((sel) => (document.querySelector(sel) as HTMLElement).click(), selector);
}

/** Choose a mode radio in the View menu (opening it programmatically first). */
async function chooseMode(page: Page, kind: "reasoning" | "tool", mode: string): Promise<void> {
  if (await page.locator(VIEW_MENU).isHidden()) await clickProgrammatic(page, VIEW_TOGGLE);
  await clickProgrammatic(page, option(kind, mode));
  await expect(page.locator(option(kind, mode))).toHaveAttribute("aria-checked", "true");
}

/** A row's top relative to the timeline viewport (scroll-independent anchor). */
async function timelineOffset(page: Page, id: string): Promise<number> {
  return page.evaluate((rowId) => {
    const timeline = document.querySelector("[data-role=\"timeline\"]") as HTMLElement;
    const row = document.querySelector(`[data-id="${rowId}"]`) as HTMLElement;
    return row.getBoundingClientRect().top - timeline.getBoundingClientRect().top;
  }, id);
}

async function scrollToMiddle(page: Page): Promise<void> {
  await page.evaluate(() => {
    const timeline = document.querySelector("[data-role=\"timeline\"]") as HTMLElement;
    // Isolate the renderer's own compensation: Chromium's native scroll
    // anchoring would otherwise mask a missing renderer anchor.
    timeline.style.overflowAnchor = "none";
    timeline.scrollTop = Math.floor((timeline.scrollHeight - timeline.clientHeight) / 2);
  });
}

test.describe("reasoning mode switches (33-04)", () => {
  test("a running thought keeps ticking across auto → collapsed → show, and unhide yields a truthful larger elapsed", async ({ browser }) => {
    const ctx = await browser.newContext();
    const r = await openRenderer(ctx);
    try {
      await r.showChat();
      const createdAt = Date.now() - 5000;
      await pushAppend(r, thoughtItem({ createdAt }));
      const row = r.page.locator('[data-id="th1"]');
      const elapsed = r.page.locator(THOUGHT_ELAPSED);
      await expect(row).toHaveCount(1);
      await mark(r.page, THOUGHT_TOGGLE);
      const beforeCollapse = elapsedSeconds(await elapsed.textContent());

      // auto → collapsed folds the body in place: same element, and the chip
      // in the folded head keeps ticking.
      await chooseMode(r.page, "reasoning", "collapsed");
      await expect(r.page.locator(THOUGHT_BODY)).toBeHidden();
      expect(await isMarked(r.page, THOUGHT_TOGGLE), "the re-resolve path never rebuilds the row").toBe(true);
      await r.page.waitForTimeout(1200);
      const afterCollapse = elapsedSeconds(await elapsed.textContent());
      expect(afterCollapse, "the folded head keeps ticking").toBeGreaterThan(beforeCollapse);

      // collapsed → show expands through the same element: the timer never restarted.
      await chooseMode(r.page, "reasoning", "show");
      expect(await isMarked(r.page, THOUGHT_TOGGLE), "the re-resolve path never rebuilds the row").toBe(true);
      await expect(r.page.locator(THOUGHT_BODY)).toBeVisible();
      await r.page.waitForTimeout(1200);
      const afterShow = elapsedSeconds(await elapsed.textContent());
      expect(afterShow, "the live timer keeps ticking across collapsed → show").toBeGreaterThan(afterCollapse);

      // show → hide unmounts; the elapsed label goes with the row.
      const atHide = elapsedSeconds(await elapsed.textContent());
      await chooseMode(r.page, "reasoning", "hide");
      await expect(row).toHaveCount(0);
      await expect(elapsed).toHaveCount(0);
      await r.page.waitForTimeout(1600);

      // hide → auto re-mounts a truthful label recomputed from createdAt.
      await chooseMode(r.page, "reasoning", "auto");
      await expect(row).toHaveCount(1);
      const afterUnhide = elapsedSeconds(await elapsed.textContent());
      expect(afterUnhide, "unhide recomputes from createdAt — never a restarted counter").toBeGreaterThan(atHide);
      const fromCreatedAt = Math.floor((Date.now() - createdAt) / 1000);
      expect(Math.abs(afterUnhide - fromCreatedAt), "the label stays truthful").toBeLessThanOrEqual(2);
      assertNoErrors(r);
    } finally { await ctx.close(); }
  });

  test("a focused thought toggle keeps focus and the scroll position across auto → collapsed → show", async ({ browser }) => {
    const ctx = await browser.newContext({ viewport: { width: 320, height: 240 } });
    const r = await openRenderer(ctx);
    try {
      await r.showChat();
      for (let i = 0; i < 40; i++) {
        await pushAppend(r, { type: "user", id: `u${i}`, text: `message ${i}` }, i + 1);
      }
      await pushAppend(r, thoughtItem({ createdAt: Date.now() - 2000 }), 41);
      const toggle = r.page.locator(THOUGHT_TOGGLE);
      await expect(toggle).toBeVisible();
      await toggle.focus();
      await mark(r.page, THOUGHT_TOGGLE);
      const before = await r.page.evaluate(() => {
        const timeline = document.querySelector("[data-role=\"timeline\"]") as HTMLElement;
        timeline.scrollTop = Math.floor((timeline.scrollHeight - timeline.clientHeight) / 2);
        return { scrollTop: timeline.scrollTop, activeClass: document.activeElement?.className ?? "" };
      });
      expect(before.activeClass).toContain("thought-toggle");
      expect(before.scrollTop, "fixture must actually scroll").toBeGreaterThan(0);

      await clickProgrammatic(r.page, VIEW_TOGGLE);
      await expect(r.page.locator(VIEW_MENU)).toBeVisible();
      for (const mode of ["collapsed", "show"] as const) {
        await r.page.evaluate((sel) => {
          const el = document.querySelector(sel) as HTMLElement;
          el.focus({ preventScroll: true });
        }, THOUGHT_TOGGLE);
        await clickProgrammatic(r.page, option("reasoning", mode));
        await expect(r.page.locator(option("reasoning", mode))).toHaveAttribute("aria-checked", "true");
        expect(await isMarked(r.page, THOUGHT_TOGGLE), "row identity survives the switch").toBe(true);
        const after = await r.page.evaluate(() => ({
          activeClass: document.activeElement?.className ?? "",
          scrollTop: (document.querySelector("[data-role=\"timeline\"]") as HTMLElement).scrollTop,
        }));
        expect(after.activeClass, `focus survives ${mode}`).toContain("thought-toggle");
        expect(after.scrollTop, `scroll position is preserved across ${mode}`).toBe(before.scrollTop);
      }
      assertNoErrors(r);
    } finally { await ctx.close(); }
  });
});

test.describe("visibility scroll anchoring (WR-01)", () => {
  /** 60 user rows with a target row around index 12, so the middle of the
   * timeline sits well below the target and the target is off-screen. */
  async function longTimeline(r: Renderer, target: Record<string, unknown>, targetRev: number): Promise<void> {
    await r.showChat();
    for (let i = 0; i < 12; i++) await pushAppend(r, { type: "user", id: `u${i}`, text: `message ${i}` }, i + 1);
    await pushAppend(r, target, targetRev);
    for (let i = 12; i < 60; i++) await pushAppend(r, { type: "user", id: `u${i}`, text: `message ${i}` }, i + 2);
  }

  test("Show expanding a finished thought above the viewport keeps the reader in place", async ({ browser }) => {
    const ctx = await browser.newContext({ viewport: { width: 320, height: 300 } });
    const r = await openRenderer(ctx);
    try {
      await longTimeline(
        r,
        thoughtItem({ createdAt: Date.now() - 5000, endedAt: Date.now() - 2000, html: `<p>${"reasoning ".repeat(40)}</p>` }),
        13,
      );
      await scrollToMiddle(r.page);
      const anchor = "u50";
      const before = await timelineOffset(r.page, anchor);
      expect(await timelineOffset(r.page, "th1"), "the fixture keeps the thought above the viewport").toBeLessThan(0);

      await chooseMode(r.page, "reasoning", "collapsed"); // a finished row was already folded
      expect(Math.abs(await timelineOffset(r.page, anchor) - before), "folding a finished row moves nothing").toBeLessThanOrEqual(1);

      await chooseMode(r.page, "reasoning", "show"); // expands the height above
      await expect(r.page.locator(THOUGHT_BODY)).toBeVisible();

      const after = await timelineOffset(r.page, anchor);
      expect(Math.abs(after - before), "the anchor row keeps its viewport offset").toBeLessThanOrEqual(1);
      assertNoErrors(r);
    } finally { await ctx.close(); }
  });

  test("Hide then unhide of a tool row above the viewport keeps the reader in place", async ({ browser }) => {
    const ctx = await browser.newContext({ viewport: { width: 320, height: 300 } });
    const r = await openRenderer(ctx);
    try {
      await longTimeline(r, {
        type: "tool", id: "tool-above", toolCallId: "tc-above", title: "Search the codebase",
        kind: "search", status: "done", html: "<p>results</p>",
      }, 13);
      await scrollToMiddle(r.page);
      const anchor = "u50";
      const before = await timelineOffset(r.page, anchor);
      expect(await timelineOffset(r.page, "tool-above"), "the fixture keeps the tool above the viewport").toBeLessThan(0);

      await chooseMode(r.page, "tool", "hide"); // the row is unmounted above
      const afterHide = await timelineOffset(r.page, anchor);
      expect(Math.abs(afterHide - before), "hiding never moves the reader").toBeLessThanOrEqual(1);

      await chooseMode(r.page, "tool", "auto"); // hide → auto: the row is re-mounted above
      const afterUnhide = await timelineOffset(r.page, anchor);
      expect(Math.abs(afterUnhide - before), "unhiding never moves the reader").toBeLessThanOrEqual(1);
      assertNoErrors(r);
    } finally { await ctx.close(); }
  });

  test("Show expanding tool bodies above the viewport keeps the reader in place", async ({ browser }) => {
    const ctx = await browser.newContext({ viewport: { width: 320, height: 300 } });
    const r = await openRenderer(ctx);
    try {
      await longTimeline(r, {
        type: "tool", id: "tool-above", toolCallId: "tc-above", title: "Search the codebase",
        kind: "search", status: "done", html: `<p>${"results ".repeat(40)}</p>`,
      }, 13);
      await scrollToMiddle(r.page);
      const anchor = "u50";
      const before = await timelineOffset(r.page, anchor);
      expect(await timelineOffset(r.page, "tool-above"), "the fixture keeps the tool above the viewport").toBeLessThan(0);
      const body = r.page.locator('[data-id="tool-above"] .tool-body');
      await expect(body, "Auto-collapse folds tool output by default").toBeHidden();

      await chooseMode(r.page, "tool", "collapsed");
      await expect(body).toBeHidden();

      await chooseMode(r.page, "tool", "show");
      await expect(body).toBeVisible();

      const after = await timelineOffset(r.page, anchor);
      expect(Math.abs(after - before), "the anchor row keeps its viewport offset").toBeLessThanOrEqual(1);
      assertNoErrors(r);
    } finally { await ctx.close(); }
  });
});

const FAILED_TOOL = {
  type: "tool", id: "tool-1", toolCallId: "call_1", title: LONG_TITLE, kind: "edit",
  status: "failed", content: "failed", html: "<p>failed</p>",
};

for (const width of WIDTHS) {
  for (const forced of [false, true] as const) {
    const mode = forced ? "forced colors" : "normal";
    test(`thought alignment and banner line 1 fit ${width}px in ${mode}`, async ({ browser }) => {
      const ctx = await browser.newContext({ viewport: { width, height: 600 } });
      const r = await openRenderer(ctx);
      try {
        if (forced) await r.page.emulateMedia({ forcedColors: "active" });
        await r.showChat({ bannerTitle: LONG_TITLE });
        await pushAppend(r, { type: "agent", id: "u1", text: "hello", html: "<div class='md'><p>hello</p></div>" });
        await pushAppend(r, thoughtItem({ createdAt: Date.now() - 3000, html: `<p>${LONG_TOKEN}</p>` }), 2);
        await expect(r.page.locator(THOUGHT_BODY)).toBeVisible();

        const metrics = await r.page.evaluate(() => {
          const doc = document.documentElement;
          const timeline = document.querySelector("[data-role=\"timeline\"]") as HTMLElement;
          const line1 = document.querySelector("[data-role=banner-title]") as HTMLElement;
          const title = document.querySelector("[data-role=banner-title-text]") as HTMLElement;
          const controls = document.querySelector("[data-role=banner-controls]") as HTMLElement;
          const toggle = document.querySelector("[data-role=view-menu-toggle]") as HTMLElement;
          const box = (sel: string) => document.querySelector(sel)!.getBoundingClientRect();
          const head = box(".thought-head");
          const body = box(".thought-body");
          const sibling = box('[data-id="u1"]');
          const controlsBox = controls.getBoundingClientRect();
          const toggleBox = toggle.getBoundingClientRect();
          return {
            viewport: doc.clientWidth,
            docOverflow: doc.scrollWidth - doc.clientWidth,
            timelineOverflow: timeline.scrollWidth - timeline.clientWidth,
            line1Overflow: line1.scrollWidth - line1.clientWidth,
            headX: head.x, bodyX: body.x, siblingX: sibling.x, rowX: box('[data-id="th1"]').x,
            titleEllipsized: title.scrollWidth > title.clientWidth,
            titleWidth: title.getBoundingClientRect().width,
            titleLeft: title.getBoundingClientRect().x,
            controlsLeft: controlsBox.x, controlsRight: controlsBox.right,
            toggleWidth: toggleBox.width, toggleRight: toggleBox.right, toggleLabel: toggle.getAttribute("aria-label") ?? "",
          };
        });
        expect(metrics.docOverflow, "no horizontal overflow in the document").toBeLessThanOrEqual(0);
        expect(metrics.timelineOverflow, "no horizontal overflow inside the timeline").toBeLessThanOrEqual(0);
        expect(metrics.headX, "head shares the row's left edge").toBeCloseTo(metrics.bodyX, 0);
        // The refreshed thought is a card: its edge, not its padded body, lines up with the sibling row.
        expect(metrics.rowX, "the card shares the sibling row's left edge").toBeCloseTo(metrics.siblingX, 0);
        expect(metrics.titleEllipsized, "a long title ellipsizes instead of displacing controls").toBe(true);
        expect(metrics.titleWidth, "the title keeps a usable width before ellipsis").toBeGreaterThanOrEqual(40);
        expect(metrics.line1Overflow, "banner line 1 never overflows").toBeLessThanOrEqual(0);
        expect(metrics.controlsRight).toBeLessThanOrEqual(metrics.viewport + 0.5);
        expect(metrics.controlsLeft).toBeGreaterThanOrEqual(metrics.titleLeft);
        expect(metrics.toggleWidth).toBeGreaterThan(0);
        expect(metrics.toggleRight).toBeLessThanOrEqual(metrics.viewport + 0.5);
        expect(metrics.toggleLabel).toBe("View options");

        // The menu opens inside the viewport despite the ellipsized title row.
        await clickProgrammatic(r.page, VIEW_TOGGLE);
        await expect(r.page.locator(VIEW_MENU)).toBeVisible();
        const menuBox = await r.page.locator(VIEW_MENU).boundingBox();
        expect(menuBox).not.toBeNull();
        expect(menuBox!.x).toBeGreaterThanOrEqual(-0.5);
        expect(menuBox!.x + menuBox!.width).toBeLessThanOrEqual(metrics.viewport + 0.5);

        // Hide a failed call: its notice wraps under a long title, never clips.
        await clickProgrammatic(r.page, option("tool", "hide"));
        await pushAppend(r, FAILED_TOOL, 3);
        const notice = r.page.locator('[data-id="tool-1"]');
        await expect(notice).toHaveClass(/tool-failure/);
        const noticeMetrics = await r.page.evaluate(() => {
          const row = document.querySelector('[data-id="tool-1"]')!;
          const text = row.querySelector(".tool-failure-text") as HTMLElement;
          return {
            right: row.getBoundingClientRect().right,
            textWraps: text.scrollWidth <= text.clientWidth + 1,
            viewport: document.documentElement.clientWidth,
          };
        });
        expect(noticeMetrics.right).toBeLessThanOrEqual(noticeMetrics.viewport + 0.5);
        expect(noticeMetrics.textWraps, "the failure notice wraps long titles").toBe(true);
        assertNoErrors(r);
      } finally { await ctx.close(); }
    });
  }
}

/** Plan 03 payload shape (protocol.ts show-child) — the restricted child view
 * mounts its own toggle pair in the strip line. */
// 33-05 (WARNING 4/WARNING 5): the same pair mounts in the child strip; it must
// be themed by the structural rules, wrap under the child's identity, and never
// overflow at any rung.
for (const width of WIDTHS) {
  for (const forced of [false, true] as const) {
    const mode = forced ? "forced colors" : "normal";
    test(`child strip toggles fit ${width}px in ${mode}`, async ({ browser }) => {
      const ctx = await browser.newContext({ viewport: { width, height: 600 } });
      const r = await openRenderer(ctx);
      try {
        if (forced) await r.page.emulateMedia({ forcedColors: "active" });
        await r.receive(childView());
        await r.receive({ t: "snapshot", chatId: "root1", childId: "ch-1", rev: 1, items: [] });
        await expect(r.page.locator(VIEW_TOGGLE)).toBeVisible();

        const metrics = await r.page.evaluate(() => {
          const doc = document.documentElement;
          const strip = document.querySelector(".child-strip") as HTMLElement;
          const line = document.querySelector(".child-strip-line") as HTMLElement;
          const designation = document.querySelector("[data-role=\"child-designation\"]") as HTMLElement;
          const toggle = document.querySelector("[data-role=view-menu-toggle]") as HTMLElement;
          const cStyle = getComputedStyle(toggle);
          return {
            viewport: doc.clientWidth,
            docOverflow: doc.scrollWidth - doc.clientWidth,
            stripOverflow: strip.scrollWidth - strip.clientWidth,
            lineOverflow: line.scrollWidth - line.clientWidth,
            designationWidth: designation.getBoundingClientRect().width,
            toggleRight: toggle.getBoundingClientRect().right,
            toggleWidth: toggle.getBoundingClientRect().width,
            toggleHeight: toggle.getBoundingClientRect().height,
            toggleMinHeight: cStyle.minHeight,
            toggleLabel: toggle.getAttribute("aria-label") ?? "",
          };
        });
        expect(metrics.docOverflow, "no horizontal overflow in the document").toBeLessThanOrEqual(0);
        expect(metrics.stripOverflow, "the child strip never overflows").toBeLessThanOrEqual(0);
        expect(metrics.lineOverflow, "the child strip line never overflows").toBeLessThanOrEqual(0);
        expect(metrics.designationWidth, "the child designation keeps a usable width").toBeGreaterThanOrEqual(40);
        expect(metrics.toggleRight).toBeLessThanOrEqual(metrics.viewport + 0.5);
        expect(metrics.toggleWidth).toBeGreaterThan(0);
        expect(metrics.toggleMinHeight).toBe("24px");
        expect(metrics.toggleHeight).toBeGreaterThanOrEqual(23.5);
        expect(metrics.toggleLabel).toBe("View options");

        await clickProgrammatic(r.page, VIEW_TOGGLE);
        await expect(r.page.locator(VIEW_MENU)).toBeVisible();
        const menuBox = await r.page.locator(VIEW_MENU).boundingBox();
        expect(menuBox).not.toBeNull();
        expect(menuBox!.x).toBeGreaterThanOrEqual(-0.5);
        expect(menuBox!.x + menuBox!.width).toBeLessThanOrEqual(metrics.viewport + 0.5);
        assertNoErrors(r);
      } finally { await ctx.close(); }
    });
  }
}
