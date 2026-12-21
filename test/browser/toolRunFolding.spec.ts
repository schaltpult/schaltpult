// UI round 3 item 2b: runs of finished tool calls fold into one summary row
// in the real renderer, reusing the original rows and keeping the reading
// position when a run forms below the viewport.

import { test, expect, type Page } from "@playwright/test";
import { openRenderer, type Renderer } from "./support/rendererHarness.js";

const SUMMARY = ".tool-run-summary";
const RUN = ".tool-run";

function toolItem(id: string, over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    type: "tool", id, toolCallId: `tc-${id}`, title: `Tool ${id}`, kind: "edit",
    status: "done", content: "", html: `<p>${id}</p>`,
    ...over,
  };
}

function diffItem(id: string, over: Record<string, unknown> = {}): Record<string, unknown> {
  return toolItem(id, {
    diffs: [{ path: "/ws/a.ts", oldText: "old\n", newText: "new\n" }],
    ...over,
  });
}

async function append(r: Renderer, item: Record<string, unknown>, rev = 1): Promise<void> {
  await r.receive({ t: "op", chatId: "c1", rev, op: { kind: "append", item } });
}

async function mark(page: Page, selector: string): Promise<void> {
  await page.evaluate((sel) => {
    const el = document.querySelector(sel);
    if (el) (el as unknown as Record<string, unknown>).__runMark = true;
  }, selector);
}

async function isMarked(page: Page, selector: string): Promise<boolean> {
  return page.evaluate((sel) =>
    (document.querySelector(sel) as unknown as { __runMark?: boolean } | null)?.__runMark === true, selector);
}

async function chooseToolMode(page: Page, mode: "auto" | "collapsed" | "show" | "hide"): Promise<void> {
  const menu = page.locator("[data-role=view-menu]");
  if (await menu.isHidden()) {
    await page.evaluate(() => (document.querySelector("[data-role=view-menu-toggle]") as HTMLElement).click());
  }
  const option = `[data-role=visibility-option][data-kind=tool][data-mode=${mode}]`;
  await page.evaluate((sel) => (document.querySelector(sel) as HTMLElement).click(), option);
  await expect(page.locator(option)).toHaveAttribute("aria-checked", "true");
}

async function viewportOffset(page: Page, rowId: string): Promise<number> {
  return page.evaluate((id) => {
    const timeline = document.querySelector("[data-role='timeline']") as HTMLElement;
    const row = document.querySelector(`[data-id="${id}"]`) as HTMLElement;
    return row.getBoundingClientRect().top - timeline.getBoundingClientRect().top;
  }, rowId);
}

test.describe("tool-run folding (UI round 3 item 2b)", () => {
  test("three finished calls fold into one summary; expanding reuses the row nodes; a fourth grows it", async ({ browser }) => {
    const ctx = await browser.newContext({ viewport: { width: 900, height: 700 } });
    const r = await openRenderer(ctx);
    try {
      await r.showChat();
      await append(r, diffItem("t1", { kind: "edit" }), 1);
      await mark(r.page, '[data-id="t1"]');
      await append(r, diffItem("t2", { kind: "edit" }), 2);
      await append(r, diffItem("t3", { kind: "read" }), 3);

      const summary = r.page.locator(SUMMARY);
      await expect(summary).toHaveCount(1);
      await expect(summary).toContainText("3 tool calls");
      await expect(summary).toContainText("+3 −3");
      await expect(summary).toContainText("2 edits · 1 read");
      await expect(summary).toHaveAttribute("aria-expanded", "false");
      await expect(r.page.locator(`${RUN} ${".tool-run-rows"}`)).toHaveAttribute("hidden", "");
      await expect(r.page.locator('[data-id="t1"]')).toBeHidden();
      expect(await isMarked(r.page, '[data-id="t1"]'), "folding keeps the original row element").toBe(true);

      // Keyboard activation expands in place; the same rows become visible.
      await summary.focus();
      await r.page.keyboard.press("Enter");
      await expect(summary).toHaveAttribute("aria-expanded", "true");
      await expect(r.page.locator('[data-id="t1"]')).toBeVisible();
      expect(await isMarked(r.page, '[data-id="t1"]'), "expanding keeps the original row element").toBe(true);
      await expect(r.page.locator('[data-id="t1"]')).toHaveCount(1);

      await mark(r.page, SUMMARY);
      await append(r, diffItem("t4", { kind: "read" }), 4);
      await expect(summary).toContainText("4 tool calls");
      await expect(summary).toContainText("+4 −4");
      expect(await isMarked(r.page, SUMMARY), "the summary element is never recreated").toBe(true);
      await expect(summary).toHaveAttribute("aria-expanded", "true");
      await expect(r.page.locator(`${RUN} [data-id="t4"]`)).toBeVisible();

      await summary.click();
      await expect(summary).toHaveAttribute("aria-expanded", "false");
      await expect(r.page.locator('[data-id="t1"]')).toBeHidden();
    } finally {
      await ctx.close();
    }
  });

  test("a failed call between two finished ones breaks the run", async ({ browser }) => {
    const ctx = await browser.newContext({ viewport: { width: 900, height: 700 } });
    const r = await openRenderer(ctx);
    try {
      await r.showChat();
      await append(r, diffItem("t1"), 1);
      await append(r, diffItem("t2", { status: "failed" }), 2);
      await append(r, diffItem("t3"), 3);
      await expect(r.page.locator(RUN)).toHaveCount(0);
      await expect(r.page.locator(SUMMARY)).toHaveCount(0);
      for (const id of ["t1", "t2", "t3"]) await expect(r.page.locator(`[data-id="${id}"]`)).toBeVisible();
      expect(r.pageErrors()).toEqual([]);
    } finally {
      await ctx.close();
    }
  });

  test("Show mode renders no folded summary", async ({ browser }) => {
    const ctx = await browser.newContext({ viewport: { width: 900, height: 700 } });
    const r = await openRenderer(ctx);
    try {
      await r.showChat();
      await chooseToolMode(r.page, "show");
      await append(r, diffItem("t1"), 1);
      await append(r, diffItem("t2"), 2);
      await expect(r.page.locator(RUN)).toHaveCount(0);
      await expect(r.page.locator(SUMMARY)).toHaveCount(0);
      await expect(r.page.locator('[data-id="t1"]')).toBeVisible();
      await expect(r.page.locator('[data-id="t2"]')).toBeVisible();
      expect(r.pageErrors()).toEqual([]);
    } finally {
      await ctx.close();
    }
  });

  test("folding a run moves focus from a hidden row to the summary instead of body", async ({ browser }) => {
    const ctx = await browser.newContext({ viewport: { width: 900, height: 700 } });
    const r = await openRenderer(ctx);
    try {
      await r.showChat();
      await append(r, diffItem("t1"), 1);
      const toggle = r.page.locator('[data-id="t1"] .tool-toggle');
      await toggle.focus();
      await expect(toggle).toBeFocused();

      await append(r, diffItem("t2"), 2);
      const summary = r.page.locator(SUMMARY);
      await expect(summary).toHaveCount(1);
      await expect(summary).toBeFocused();
      await expect(summary).toBeVisible();
      expect(await summary.evaluate((el) => el.isConnected)).toBe(true);

      // Focus outside the timeline is never stolen while a later call grows the run.
      const input = r.page.locator("[data-role='composer-input']");
      await input.focus();
      await append(r, diffItem("t3"), 3);
      await expect(summary).toContainText("3 tool calls");
      await expect(input).toBeFocused();
      expect(r.pageErrors()).toEqual([]);
    } finally {
      await ctx.close();
    }
  });

  test("an open run dissolving under a focused member keeps focus on that visible row", async ({ browser }) => {
    const ctx = await browser.newContext({ viewport: { width: 900, height: 700 } });
    const r = await openRenderer(ctx);
    try {
      await r.showChat();
      await append(r, diffItem("t1"), 1);
      await append(r, diffItem("t2"), 2);
      await append(r, diffItem("t3"), 3);
      const summary = r.page.locator(SUMMARY);
      await summary.focus();
      await r.page.keyboard.press("Enter");
      await expect(summary).toHaveAttribute("aria-expanded", "true");
      const toggle = r.page.locator('[data-id="t2"] .tool-toggle');
      await toggle.focus();
      await expect(toggle).toBeFocused();

      await r.receive({
        t: "op", chatId: "c1", rev: 4,
        op: { kind: "patch", id: "t2", patch: { type: "tool", id: "t2", toolCallId: "tc-t2", title: "Tool t2", kind: "edit", status: "failed" } },
      });
      await expect(summary).toHaveCount(0);
      await expect(r.page.locator('[data-id="t2"]')).toBeVisible();
      await expect(toggle).toBeFocused();
      expect(r.pageErrors()).toEqual([]);
    } finally {
      await ctx.close();
    }
  });

  test("a run forming below the viewport keeps the reader's scroll position and anchor", async ({ browser }) => {
    const ctx = await browser.newContext({ viewport: { width: 390, height: 500 } });
    const r = await openRenderer(ctx);
    try {
      await r.showChat();
      const items: Record<string, unknown>[] = [];
      for (let i = 0; i < 30; i++) items.push({ type: "user", id: `u${i}`, text: `message ${i}` });
      items.push(diffItem("t1"));
      await r.receive({ t: "snapshot", chatId: "c1", rev: 1, items });
      await expect(r.page.locator('[data-id="t1"]')).toHaveCount(1);
      await r.page.evaluate(() => {
        const timeline = document.querySelector("[data-role='timeline']") as HTMLElement;
        timeline.style.overflowAnchor = "none";
        timeline.scrollTop = 120;
      });
      const scrollBefore = await r.page.evaluate(() =>
        (document.querySelector("[data-role='timeline']") as HTMLElement).scrollTop);
      expect(scrollBefore).toBeGreaterThan(0);
      const anchorBefore = await viewportOffset(r.page, "u10");
      const toolBefore = await viewportOffset(r.page, "t1");
      expect(toolBefore, "the tool run starts below the viewport").toBeGreaterThan(500);

      await append(r, diffItem("t2"), 2);
      const summary = r.page.locator(SUMMARY);
      await expect(summary).toContainText("2 tool calls");
      expect(await r.page.evaluate(() =>
        (document.querySelector("[data-role='timeline']") as HTMLElement).scrollTop)).toBe(scrollBefore);
      expect(Math.abs(await viewportOffset(r.page, "u10") - anchorBefore),
        "the viewport anchor does not move when the run forms below it").toBeLessThanOrEqual(1);

      await mark(r.page, SUMMARY);
      await append(r, diffItem("t3"), 3);
      await expect(summary).toContainText("3 tool calls");
      expect(await isMarked(r.page, SUMMARY)).toBe(true);
      expect(await r.page.evaluate(() =>
        (document.querySelector("[data-role='timeline']") as HTMLElement).scrollTop)).toBe(scrollBefore);
      expect(Math.abs(await viewportOffset(r.page, "u10") - anchorBefore),
        "growing the run below the viewport moves nothing").toBeLessThanOrEqual(1);
      expect(r.pageErrors()).toEqual([]);
    } finally {
      await ctx.close();
    }
  });
});
