// 25-03: the timeline contract in a real browser — plan entry rendering and
// in-place plan/thought patches, thought disclosure + live timer, focus
// identity, timestamp tooltips and 240/320/480 geometry. Chromium, workers 1.
import { test, expect, type Page } from "@playwright/test";
import { openRenderer, type Renderer } from "./support/rendererHarness.js";

const CREATED_AT = 1_760_000_000_000;
const CREATED_AT_LABEL = "2025-10-09 10:13:20";

const PLAN_ITEM = {
  type: "plan", id: "plan-1", createdAt: CREATED_AT, createdAtLabel: CREATED_AT_LABEL,
  emptyLabel: "No plan items",
  entries: [
    { content: "Read the spec", status: "completed", priority: "high", glyph: "✓", statusLabel: "completed", priorityLabel: "Priority: high" },
    { content: "Write the renderer", status: "in_progress", priority: "medium", glyph: "◐", statusLabel: "in progress", priorityLabel: "Priority: medium" },
    { content: "Run the suites", status: "pending", priority: "low", glyph: "○", statusLabel: "pending", priorityLabel: "Priority: low" },
  ],
};

function assertNoErrors(r: Renderer): void {
  expect(r.pageErrors(), r.pageErrors().join("\n")).toEqual([]);
}

async function pushAppend(r: Renderer, item: Record<string, unknown>, rev = 1): Promise<void> {
  await r.receive({ t: "op", chatId: "c1", rev, op: { kind: "append", item } });
}

async function pushPatch(r: Renderer, id: string, item: Record<string, unknown>, rev = 2): Promise<void> {
  await r.receive({ t: "op", chatId: "c1", rev, op: { kind: "patch", id, patch: item } });
}

/** Marks a live element with an expando so a later query can prove identity. */
async function mark(page: Page, selector: string): Promise<void> {
  await page.evaluate((sel) => {
    const el = document.querySelector(sel);
    if (el) (el as unknown as Record<string, unknown>).__p25mark = true;
  }, selector);
}

async function isMarked(page: Page, selector: string): Promise<boolean> {
  return page.evaluate((sel) =>
    (document.querySelector(sel) as unknown as { __p25mark?: boolean } | null)?.__p25mark === true, selector);
}

test.describe("plan row (FIX-01)", () => {
  test("renders one row with one entry line per host entry, status glyph + label, priority tooltip only", async ({ browser }) => {
    const ctx = await browser.newContext();
    const r = await openRenderer(ctx);
    try {
      await r.showChat();
      await pushAppend(r, PLAN_ITEM);
      const row = r.page.locator('[data-id="plan-1"]');
      await expect(row).toHaveCount(1);
      await expect(row).toHaveClass(/row/);
      await expect(row).toHaveClass(/plan/);
      const list = row.locator("ul.plan-entries");
      await expect(list).toHaveAttribute("aria-label", "Plan");
      const entries = list.locator("li.plan-entry");
      await expect(entries).toHaveCount(3);
      await expect(entries.nth(0)).toHaveClass(/plan-entry--completed/);
      await expect(entries.nth(1)).toHaveClass(/plan-entry--in_progress/);
      await expect(entries.nth(2)).toHaveClass(/plan-entry--pending/);
      await expect(entries.nth(0).locator(".plan-status")).toHaveAttribute("role", "img");
      await expect(entries.nth(0).locator(".plan-status")).toHaveAttribute("aria-label", "completed");
      await expect(entries.nth(1).locator(".plan-status")).toHaveAttribute("aria-label", "in progress");
      await expect(entries.nth(2).locator(".plan-status")).toHaveAttribute("aria-label", "pending");
      await expect(entries.nth(0).locator('[aria-hidden="true"]:not(svg)')).toHaveText("✓");
      await expect(entries.nth(1).locator('[aria-hidden="true"]:not(svg)')).toHaveText("◐");
      await expect(entries.nth(2).locator('[aria-hidden="true"]:not(svg)')).toHaveText("○");
      await expect(entries.nth(0)).toHaveAttribute("title", "Priority: high");
      await expect(entries.nth(0).locator(".plan-content")).toHaveText("Read the spec");
      // no interactive descendants, no added tab stop
      await expect(row.locator("button, a, input, select, textarea, [tabindex]")).toHaveCount(0);
      assertNoErrors(r);
    } finally { await ctx.close(); }
  });

  test("an empty entries list renders the host emptyLabel and never a [plan] placeholder", async ({ browser }) => {
    const ctx = await browser.newContext();
    const r = await openRenderer(ctx);
    try {
      await r.showChat();
      await pushAppend(r, { ...PLAN_ITEM, id: "plan-empty", entries: [] });
      const row = r.page.locator('[data-id="plan-empty"]');
      await expect(row.locator("li.plan-entry")).toHaveCount(1);
      await expect(row.locator("li.plan-entry--empty")).toHaveText("No plan items");
      await expect(r.page.locator("[data-role='timeline']")).not.toContainText("[plan]");
      assertNoErrors(r);
    } finally { await ctx.close(); }
  });

  test("a plan patch replaces only the ul children; the root node identity survives", async ({ browser }) => {
    const ctx = await browser.newContext();
    const r = await openRenderer(ctx);
    try {
      await r.showChat();
      await pushAppend(r, PLAN_ITEM);
      const row = r.page.locator('[data-id="plan-1"]');
      await mark(r.page, '[data-id="plan-1"]');
      await pushPatch(r, "plan-1", {
        ...PLAN_ITEM,
        entries: [{ content: "Only step left", status: "pending", priority: "low", glyph: "○", statusLabel: "pending", priorityLabel: "Priority: low" }],
      });
      expect(await isMarked(r.page, '[data-id="plan-1"]')).toBe(true);
      await expect(row.locator("li.plan-entry")).toHaveCount(1);
      await expect(row.locator(".plan-content")).toHaveText("Only step left");
      assertNoErrors(r);
    } finally { await ctx.close(); }
  });
});

const THOUGHT_HTML = `<p>Considering the renderer contract — ${"longword".repeat(30)}</p>`;

function thoughtItem(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    type: "thought", id: "th1", text: "thinking", html: THOUGHT_HTML,
    createdAt: Date.now() - 5000, createdAtLabel: CREATED_AT_LABEL,
    ...overrides,
  };
}

const THOUGHT_TOGGLE = '[data-id="th1"] .thought-toggle';
const THOUGHT_BODY = '[data-id="th1"] .thought-body';

test.describe("thought row (FIX-03)", () => {
  test("starts expanded, ticks mm:ss live and freezes at endedAt", async ({ browser }) => {
    const ctx = await browser.newContext();
    const r = await openRenderer(ctx);
    try {
      await r.showChat();
      const item = thoughtItem();
      await pushAppend(r, item);
      const toggle = r.page.locator(THOUGHT_TOGGLE);
      const row = r.page.locator('[data-id="th1"]');
      await expect(toggle).toHaveAttribute("aria-expanded", "true");
      expect(await toggle.getAttribute("aria-controls")).toBe(await r.page.locator(THOUGHT_BODY).getAttribute("id"));
      await expect(row).toHaveClass(/open/);
      await expect(r.page.locator(THOUGHT_BODY)).toHaveText(/Considering the renderer contract/);
      const elapsed = row.locator(".thought-elapsed"); // the refreshed chip is a sibling of the toggle in the head
      await expect(toggle.locator(".thought-label")).toHaveText("Reasoning");
      await expect(elapsed).toHaveText(/^\d{2}:\d{2}$/);
      const before = await elapsed.textContent();
      await r.page.waitForTimeout(1100);
      const after = await elapsed.textContent();
      expect(after).not.toBe(before);

      // finalize the run: the label freezes at endedAt − createdAt
      const endedAt = Date.now() - 2000;
      await pushPatch(r, "th1", { ...item, endedAt });
      await expect(toggle).toHaveAttribute("aria-expanded", "false");
      await expect(row).not.toHaveClass(/open/);
      await expect(r.page.locator(THOUGHT_BODY)).toBeHidden();
      const frozen = await elapsed.textContent();
      expect(frozen).toMatch(/^\d{2}:\d{2}$/);
      await r.page.waitForTimeout(1200);
      expect(await elapsed.textContent()).toBe(frozen);
      assertNoErrors(r);
    } finally { await ctx.close(); }
  });

  test("the user's explicit collapse wins over the done default", async ({ browser }) => {
    const ctx = await browser.newContext();
    const r = await openRenderer(ctx);
    try {
      await r.showChat();
      const item = thoughtItem();
      await pushAppend(r, item);
      const toggle = r.page.locator(THOUGHT_TOGGLE);
      await toggle.click(); // explicit collapse while running
      await expect(toggle).toHaveAttribute("aria-expanded", "false");
      await toggle.click(); // explicit expand — wins over the done default
      await expect(toggle).toHaveAttribute("aria-expanded", "true");
      await pushPatch(r, "th1", { ...item, endedAt: item.createdAt as number + 7000 });
      await expect(toggle).toHaveAttribute("aria-expanded", "true");
      await expect(r.page.locator(THOUGHT_BODY)).toBeVisible();
      await expect(r.page.locator('[data-id="th1"] .thought-elapsed')).toHaveText("00:07");
      assertNoErrors(r);
    } finally { await ctx.close(); }
  });

  test("a focused toggle keeps focus and node identity across a patch", async ({ browser }) => {
    const ctx = await browser.newContext();
    const r = await openRenderer(ctx);
    try {
      await r.showChat();
      const item = thoughtItem();
      await pushAppend(r, item);
      await r.page.locator(THOUGHT_TOGGLE).focus();
      await mark(r.page, THOUGHT_TOGGLE);
      await pushPatch(r, "th1", { ...item, html: "<p>streamed</p>" });
      expect(await isMarked(r.page, THOUGHT_TOGGLE)).toBe(true);
      expect(await r.page.evaluate(() => document.activeElement?.className ?? "")).toContain("thought-toggle");
      await expect(r.page.locator(THOUGHT_BODY)).toHaveText("streamed");
      assertNoErrors(r);
    } finally { await ctx.close(); }
  });

  // UI-SPEC acceptance C: the elapsed interval is cleared on remove, snapshot
  // replace and view teardown. Only a real browser has host timers.
  test("the elapsed interval is cleared on remove, snapshot replace and leaving the chat", async ({ browser }) => {
    const ctx = await browser.newContext();
    const r = await openRenderer(ctx);
    try {
      await r.showChat();
      await r.page.evaluate(() => {
        const w = window as unknown as { __p25timers: Set<number> };
        w.__p25timers = new Set();
        const set = window.setInterval.bind(window);
        const clear = window.clearInterval.bind(window);
        window.setInterval = ((fn: TimerHandler, ms?: number, ...args: unknown[]) => {
          const id = set(fn as () => void, ms, ...args);
          w.__p25timers.add(id as unknown as number);
          return id;
        }) as typeof window.setInterval;
        window.clearInterval = ((id?: number) => {
          w.__p25timers.delete(id as number);
          return clear(id);
        }) as typeof window.clearInterval;
      });
      const activeTimers = () => r.page.evaluate(() =>
        (window as unknown as { __p25timers: Set<number> }).__p25timers.size);

      await pushAppend(r, thoughtItem());
      await expect(r.page.locator(THOUGHT_TOGGLE)).toBeVisible();
      expect(await activeTimers(), "running thought owns one interval").toBe(1);

      await r.receive({ t: "op", chatId: "c1", rev: 2, op: { kind: "remove", id: "th1" } });
      await expect(r.page.locator('[data-id="th1"]')).toHaveCount(0);
      expect(await activeTimers(), "remove clears the interval").toBe(0);

      await pushAppend(r, thoughtItem({ id: "th2" }), 3);
      expect(await activeTimers(), "a second live row owns one interval").toBe(1);
      await r.receive({ t: "snapshot", chatId: "c1", rev: 4, items: [] });
      await expect(r.page.locator('[data-id="th2"]')).toHaveCount(0);
      expect(await activeTimers(), "snapshot replace clears the interval").toBe(0);

      await pushAppend(r, thoughtItem({ id: "th3" }), 5);
      expect(await activeTimers()).toBe(1);
      await r.receive({ t: "view", view: "welcome", catalog: [{ name: "agent", displayName: "Agent" }] });
      await expect(r.page.locator("[data-role='timeline']")).toHaveCount(0);
      expect(await activeTimers(), "leaving the chat disposes the mounted timeline").toBe(0);
      assertNoErrors(r);
    } finally { await ctx.close(); }
  });

  for (const width of [240, 320, 480]) {
    test(`plan and thought rows fit ${width}px without horizontal overflow`, async ({ browser }) => {
      const ctx = await browser.newContext();
      const r = await openRenderer(ctx);
      try {
        await r.page.setViewportSize({ width, height: 700 });
        await r.showChat();
        await pushAppend(r, PLAN_ITEM);
        const longToken = `https://example.com/${"a".repeat(180)}`;
        await pushAppend(r, thoughtItem({ text: longToken, html: `<p>${longToken}</p>` }), 2);
        await r.page.waitForTimeout(100);
        const metrics = await r.page.evaluate(() => {
          const doc = document.documentElement;
          const plan = document.querySelector(".plan-content")!.getBoundingClientRect();
          const glyph = document.querySelector(".plan-status")!.getBoundingClientRect();
          const timer = document.querySelector(".thought-elapsed")!.getBoundingClientRect();
          const toggle = document.querySelector(".thought-toggle")!.getBoundingClientRect();
          const body = document.querySelector(".thought-body") as HTMLElement;
          const headGlyph = document.querySelector(".thought-toggle .toggle-glyph")!.getBoundingClientRect();
          return {
            overflow: doc.scrollWidth - doc.clientWidth,
            planWithin: plan.right <= doc.clientWidth + 1,
            glyphWidth: glyph.width,
            timerWidth: timer.width,
            headGlyphX: headGlyph.x,
            bodyX: body.getBoundingClientRect().x,
            toggleWidth: toggle.width,
            toggleHeight: toggle.height,
            bodyWraps: body.scrollWidth <= body.clientWidth + 1,
          };
        });
        expect(metrics.overflow).toBeLessThanOrEqual(0);
        expect(metrics.planWithin).toBe(true);
        expect(metrics.glyphWidth).toBeGreaterThan(0);
        expect(metrics.timerWidth).toBeGreaterThan(0);
        expect(metrics.headGlyphX, "the header glyph sits flush with the body's left edge").toBeCloseTo(metrics.bodyX, 0);
        expect(metrics.toggleWidth).toBeGreaterThanOrEqual(24);
        expect(metrics.toggleHeight).toBeGreaterThanOrEqual(24);
        expect(metrics.bodyWraps, "long thought tokens wrap instead of clipping").toBe(true);
        assertNoErrors(r);
      } finally { await ctx.close(); }
    });
  }
});

const REJECT_LABEL = "Image not shown — invalid base64 encoding";

test.describe("row timestamps (FIX-04)", () => {
  test("every row root carries the host timestamp; the reject label still tooltips", async ({ browser }) => {
    const ctx = await browser.newContext();
    const r = await openRenderer(ctx);
    try {
      await r.showChat();
      const stamp = { createdAt: CREATED_AT, createdAtLabel: CREATED_AT_LABEL };
      const items: Record<string, unknown>[] = [
        { type: "user", id: "u1", text: "hello", ...stamp },
        { type: "agent", id: "a1", html: "<p>x</p>", ...stamp },
        { type: "notice", id: "n1", text: "Unsupported update: x", tone: "warning", ...stamp },
        PLAN_ITEM,
        thoughtItem(stamp),
        { type: "placeholder", id: "ph1", reason: "invalid-base64", label: REJECT_LABEL, ...stamp },
      ];
      for (const [i, item] of items.entries()) await pushAppend(r, item, i + 1);
      for (const id of ["u1", "a1", "n1", "plan-1", "th1", "ph1"]) {
        const row = r.page.locator(`[data-id="${id}"]`);
        await expect(row).toHaveAttribute("title", CREATED_AT_LABEL);
        await expect(row).toHaveAttribute("data-created-at", String(CREATED_AT));
      }
      const reject = r.page.locator('[data-id="ph1"]');
      await expect(reject.locator(".clip-label")).toHaveAttribute("title", REJECT_LABEL);
      await expect(reject.locator(".clip-label")).toHaveText(REJECT_LABEL);
      assertNoErrors(r);
    } finally { await ctx.close(); }
  });

  test("rows without host timestamp fields render without a title (legacy snapshots)", async ({ browser }) => {
    const ctx = await browser.newContext();
    const r = await openRenderer(ctx);
    try {
      await r.showChat();
      await r.receive({ t: "snapshot", chatId: "c1", rev: 1, items: [{ type: "user", id: "u-old", text: "legacy" }, { type: "agent", id: "a-old", html: "<p>x</p>" }] });
      await expect(r.page.locator('[data-id="u-old"]')).not.toHaveAttribute("title", /.+/);
      await expect(r.page.locator('[data-id="a-old"]')).not.toHaveAttribute("title", /.+/);
      assertNoErrors(r);
    } finally { await ctx.close(); }
  });

  test("plan and thought rows keep their timestamp and identity across in-place patches", async ({ browser }) => {
    const ctx = await browser.newContext();
    const r = await openRenderer(ctx);
    try {
      await r.showChat();
      await pushAppend(r, PLAN_ITEM);
      const thought = thoughtItem();
      await pushAppend(r, thought, 2);
      await mark(r.page, '[data-id="plan-1"]');
      await mark(r.page, THOUGHT_TOGGLE);
      await pushPatch(r, "plan-1", { ...PLAN_ITEM, entries: [] }, 3);
      await pushPatch(r, "th1", { ...thought, html: "<p>more</p>" }, 4);
      expect(await isMarked(r.page, '[data-id="plan-1"]')).toBe(true);
      expect(await isMarked(r.page, THOUGHT_TOGGLE)).toBe(true);
      await expect(r.page.locator('[data-id="plan-1"]')).toHaveAttribute("title", CREATED_AT_LABEL);
      await expect(r.page.locator('[data-id="plan-1"]')).toHaveAttribute("data-created-at", String(CREATED_AT));
      await expect(r.page.locator('[data-id="th1"]')).toHaveAttribute("title", CREATED_AT_LABEL);
      assertNoErrors(r);
    } finally { await ctx.close(); }
  });
});
