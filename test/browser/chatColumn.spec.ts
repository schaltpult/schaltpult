// Round 3 item 1: the shared chat view fills the pane between host gutters
// in the VS Code renderer (the editor-tab chat is wide enough to exercise it).
import { test, expect } from "@playwright/test";
import { openRenderer } from "./support/rendererHarness.js";
import { renderMarkdown } from "../../src/timeline/markdown.js";

test("wide renderer fills the chat with the transcript row and composer; narrow matches", async ({ browser }) => {
  const ctx = await browser.newContext({ viewport: { width: 1920, height: 1080 } });
  const r = await openRenderer(ctx);
  try {
    await r.showChat({ chatId: "c1", sessionOptions: { source: "none" } });
    await r.receive({
      t: "snapshot", chatId: "c1", rev: 1,
      items: [{ type: "agent", id: "a1", html: renderMarkdown("A paragraph with `inline` code.") }],
    });
    await expect(r.page.locator("[data-role='timeline'] .row.md")).toHaveCount(1);
    const measure = () => r.page.evaluate(() => {
      const rect = (selector: string) => {
        const box = document.querySelector(selector)!.getBoundingClientRect();
        return { left: box.left, right: box.right, width: box.width };
      };
      return { region: rect("#app"), row: rect("#app [data-role='timeline'] .row.md"), composer: rect("#app .composer") };
    });
    const wide = await measure();
    for (const box of [wide.row, wide.composer]) {
      expect(box.width).toBeGreaterThan(wide.region.width - 60);
      expect(box.left).toBeGreaterThanOrEqual(wide.region.left - 1);
      expect(box.right).toBeLessThanOrEqual(wide.region.right + 1);
    }
    expect(Math.abs(wide.row.left - wide.composer.left)).toBeLessThanOrEqual(1);
    expect(Math.abs(wide.row.right - wide.composer.right)).toBeLessThanOrEqual(1);

    await r.page.setViewportSize({ width: 390, height: 800 });
    const narrow = await measure();
    for (const box of [narrow.row, narrow.composer]) {
      expect(box.width).toBeGreaterThan(narrow.region.width - 60);
      expect(box.left).toBeGreaterThanOrEqual(narrow.region.left);
      expect(box.right).toBeLessThanOrEqual(narrow.region.right + 1);
    }
    expect(Math.abs(narrow.row.left - narrow.composer.left)).toBeLessThanOrEqual(1);
    expect(Math.abs(narrow.row.right - narrow.composer.right)).toBeLessThanOrEqual(1);
    expect(r.pageErrors()).toEqual([]);
  } finally {
    await ctx.close();
  }
});

test("cards match the composer width on wide hosts", async ({ browser }) => {
  const ctx = await browser.newContext({ viewport: { width: 1920, height: 1080 } });
  const r = await openRenderer(ctx);
  try {
    await r.showChat({ chatId: "c1", sessionOptions: { source: "none" } });
    await r.receive({
      t: "snapshot", chatId: "c1", rev: 1,
      items: [
        { type: "thought", id: "th1", text: "reasoning", html: "<p>Reasoning</p>", createdAt: 1, endedAt: 2 },
        {
          type: "plan", id: "plan-1", emptyLabel: "No plan items",
          entries: [{ content: "read", status: "completed", statusLabel: "done", glyph: "✓" }],
        },
        { type: "tool", id: "t1", toolCallId: "c1", title: "Read src/a.ts", kind: "read", status: "completed", content: "x", html: "<p>x</p>", locations: [] },
        { type: "agent", id: "a1", html: renderMarkdown("Prose stays narrow.\n\n```ts\nconst wide = true;\n```\n") },
      ],
    });
    await expect(r.page.locator("[data-role='timeline'] .row.tool")).toHaveCount(1);
    await expect(r.page.locator("[data-role='timeline'] .row.thought")).toHaveCount(1);
    await expect(r.page.locator("[data-role='timeline'] .row.plan")).toHaveCount(1);
    await expect(r.page.locator("[data-role='timeline'] .code-block")).toHaveCount(1);
    const measure = () => r.page.evaluate(() => {
      const rect = (selector: string) => {
        const box = document.querySelector(selector)!.getBoundingClientRect();
        return { left: box.left, right: box.right, width: box.width };
      };
      const banner = document.querySelector("#app .banner .banner-title")!.getBoundingClientRect();
      return {
        mount: rect("#app.chat-mount, #app .chat-mount"),
        prose: rect("#app [data-role='timeline'] .row.md:not(.thought) p"),
        tool: rect("#app [data-role='timeline'] .row.tool"),
        thought: rect("#app [data-role='timeline'] .row.thought"),
        plan: rect("#app [data-role='timeline'] .row.plan"),
        code: rect("#app [data-role='timeline'] .code-block"),
        composer: rect("#app .composer"),
        bannerLeft: banner.left,
        scrollWidth: document.documentElement.scrollWidth,
        clientWidth: document.documentElement.clientWidth,
      };
    });
    for (const width of [1920, 2560, 3840]) {
      await r.page.setViewportSize({ width, height: 1080 });
      const m = await measure();
      expect(m.composer.width, `composer fills the chat at ${width}`).toBeGreaterThan(m.mount.width - 60);
      for (const box of [m.tool, m.thought, m.plan, m.code]) {
        expect(Math.abs(box.width - m.composer.width), `card width matches the composer at ${width}`).toBeLessThanOrEqual(2);
        expect(Math.abs(box.left - m.composer.left), `card left edge matches the composer at ${width}`).toBeLessThanOrEqual(1);
        expect(Math.abs(box.right - m.composer.right), `card right edge matches the composer at ${width}`).toBeLessThanOrEqual(1);
        expect(box.left).toBeGreaterThanOrEqual(m.mount.left);
        expect(box.right).toBeLessThanOrEqual(m.mount.right + 1);
      }
      expect(Math.abs(m.prose.width - m.composer.width), `prose matches the composer width at ${width}`).toBeLessThanOrEqual(2);
      expect(Math.abs(m.bannerLeft - m.composer.left), `banner aligned with the composer at ${width}`).toBeLessThanOrEqual(4);
      expect(m.scrollWidth, `no page overflow at ${width}`).toBeLessThanOrEqual(m.clientWidth);
    }
    await r.page.setViewportSize({ width: 390, height: 800 });
    const narrow = await measure();
    expect(Math.abs(narrow.tool.width - narrow.composer.width), "narrow: cards match the composer width").toBeLessThanOrEqual(2);
    expect(narrow.scrollWidth).toBeLessThanOrEqual(narrow.clientWidth);
    expect(r.pageErrors()).toEqual([]);
  } finally {
    await ctx.close();
  }
});
