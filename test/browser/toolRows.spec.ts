// 06.2-16 Task 1 (B15): tool patches preserve disclosure and focused action
// identity in a REAL browser — node identity, not text equality (T01).
import { type Locator } from "@playwright/test";
import { expect, test } from "./support/fixtures.js";
import { buildFixture, removeFixture, type BuiltFixture } from "./support/buildFixture.js";
import { openFixtureRenderer, withFixtureRenderer } from "./support/chatFixtureHarness.js";
import { expectNoPageErrors } from "./support/rendererAssertions.js";
import { isMarked, mark } from "./support/domIdentity.js";
import type { Renderer } from "./support/rendererHarness.js";

const TOOL_ITEM: Record<string, unknown> = {
  type: "tool", id: "tool-1", toolCallId: "call_1", title: "Edit file", kind: "edit",
  status: "in_progress", content: "working", html: "<p>working</p>",
  rawInput: "{\"a\":1}", rawInputHtml: "{&quot;a&quot;:1}",
  diffs: [{
    path: "/ws/src/a.ts", oldText: "old", newText: "new",
    oldTruncated: false, newTruncated: false,
    oldHtml: "old", newHtml: "new", previewHtml: "new",
  }],
  blocks: [{ kind: "diff", index: 0 }],
  locations: [{ path: "/ws/src/a.ts", line: 12 }],
};

async function pushTool(r: Renderer, patch: Record<string, unknown> = {}) {
  await r.receive({ t: "op", chatId: "c1", rev: 1, op: { kind: "append", item: { ...TOOL_ITEM, ...patch } } });
  return r.page.locator('[data-id="tool-1"]');
}

test.describe("B15 tool patch identity (chromium)", () => {
  test("streaming patch keeps the open disclosure and the row element identity", async ({ renderer: r }) => {
    await r.showChat();
    const row = await pushTool(r);
    await row.locator("[data-role='tool-toggle']").click();
    await expect(row).toHaveClass(/open/);
    await mark(r.page, '[data-id="tool-1"]');
    await r.receive({ t: "op", chatId: "c1", rev: 2, op: { kind: "patch", id: "tool-1", patch: { ...TOOL_ITEM, html: "<p>v2</p>" } } });
    await expect(row).toHaveClass(/open/);
    await expect(row.locator("[data-role='tool-toggle']")).toHaveAttribute("aria-expanded", "true");
    await expect(row.locator(".content")).toHaveText("v2");
    expect(await isMarked(r.page, '[data-id="tool-1"]')).toBe(true);
    expectNoPageErrors(r);
  
  });

  test("focused Review diff button keeps focus and identity across a patch", async ({ renderer: r }) => {
    await r.showChat();
    const row = await pushTool(r);
    await row.locator("[data-role='tool-toggle']").click(); // the action lives in the (hidden-excluded) body
    const review = row.locator(".review-diff");
    await review.focus();
    await mark(r.page, '[data-id="tool-1"] .review-diff');
    await r.receive({ t: "op", chatId: "c1", rev: 2, op: { kind: "patch", id: "tool-1", patch: { ...TOOL_ITEM, html: "<p>v2</p>" } } });
    expect(await isMarked(r.page, '[data-id="tool-1"] .review-diff')).toBe(true);
    expect(await r.page.evaluate(() =>
      document.activeElement?.className ?? "")).toContain("review-diff");
    expectNoPageErrors(r);
  
  });
});

// Built per worker into its own directory: a fixed output path races when
// two spec files (or workers) build the fixture at the same time.
let copyFixture: BuiltFixture | null = null;

test.beforeAll(async () => {
  copyFixture = await buildFixture("copy-outcome-fixture.js", "test/browser/support/chatFixtureEntry.ts");
});

test.afterAll(() => {
  removeFixture(copyFixture);
  copyFixture = null;
});

const copyFixtureOptions = () => ({
  bundlePath: copyFixture!.path,
  mountOptions: { hostConfirmedCopy: true, resetSentOnMount: true, clonePost: true } as const,
  chatDefaults: { cwd: "/ws" },
});

/** The browser capability split: shared renderer, host-confirmed copy on. */
const copyTest = test.extend<{ copyRenderer: Renderer }>({
  copyRenderer: async ({ browser }, use) => {
    const ctx = await browser.newContext();
    try {
      await use(await openFixtureRenderer(ctx, copyFixtureOptions()));
    } finally {
      await ctx.close();
    }
  },
});

test.describe("FILE-05 host-driven copy (chromium)", () => {
  const COPY_ITEM: Record<string, unknown> = {
    ...TOOL_ITEM,
    toolCallId: "call_copy",
    rawInputHtml: "{&quot;a&quot;:1}",
    rawOutputHtml: "{&quot;b&quot;:2}",
  };

  async function tool(r: Renderer): Promise<Locator> {
    await r.showChat();
    await r.receive({ t: "op", chatId: "c1", rev: 1, op: { kind: "append", item: COPY_ITEM } });
    return r.page.locator('[data-id="tool-1"]');
  }

  copyTest("Copy stays pending until the host outcome, then announces once and reverts", async ({ copyRenderer: r }) => {
    const row = await tool(r);
    await row.locator("[data-role='tool-toggle']").click();
    const copy = row.locator('.copy-btn[aria-label="Copy raw input"]');
    await expect(copy).toHaveAttribute("data-copy-state", "idle");
    await copy.click();
    await expect(copy).toHaveText("Copy…");
    await expect(copy).toBeDisabled();
    await expect(row).not.toContainText("Copied");
    const intent = await r.waitForMessage(m => m.command === "tool/copy-raw");
    expect(intent.field).toBe("input");
    expect(intent.toolCallId).toBe("call_copy");
    await r.receive({ t: "captured/copy-outcome", chatId: "c1", toolCallId: "call_copy", field: "input", outcome: "copied" });
    await expect(copy).toHaveText("Copied");
    await expect(row.locator(".copy-status[data-copy-status-key=input]")).toHaveText("Copied raw input.");
    await expect(copy).toBeEnabled();
    await expect(copy).toHaveAttribute("data-copy-state", "copied", { timeout: 900 });
    await expect(copy).toHaveText("Copy", { timeout: 2500 });
    expectNoPageErrors(r);
  });

  copyTest("a truncated raw field disables Copy with the section 7.3 title and emits no command", async ({ copyRenderer: r }) => {
    await r.showChat();
    await r.receive({ t: "op", chatId: "c1", rev: 1, op: { kind: "append", item: {
      ...COPY_ITEM,
      rawInputHtml: "{&quot;a&quot;:1} … truncated at 100 KB",
      rawInputTruncated: true,
    } } });
    const row = r.page.locator('[data-id="tool-1"]');
    await row.locator("[data-role='tool-toggle']").click();
    const input = row.locator('.copy-btn[aria-label="Copy raw input"]');
    const output = row.locator('.copy-btn[aria-label="Copy raw output"]');
    await expect(row.locator(".disclosure .raw-detail").first()).toContainText("… truncated at 100 KB");
    await expect(input).toBeDisabled();
    await expect(input).toHaveAttribute("aria-disabled", "true");
    await expect(input).toHaveAttribute("data-copy-state", "truncated");
    await expect(input).toHaveAttribute("title", "Raw input was truncated at 100 KB and cannot be copied in full.");
    await expect(output).toBeEnabled();
    expect((await r.sent()).filter(m => m.t === "tool/copy-raw")).toEqual([]);
    expectNoPageErrors(r);
  });

  copyTest("a streaming patch during pending keeps the focused button node identity", async ({ copyRenderer: r }) => {
    const row = await tool(r);
    await row.locator("[data-role='tool-toggle']").click();
    const copy = row.locator('.copy-btn[aria-label="Copy raw input"]');
    await copy.focus();
    const focusedBefore = await r.page.evaluate(() => document.activeElement?.getAttribute("aria-label") ?? "");
    expect(focusedBefore).toBe("Copy raw input");
    await copy.click();
    const focusAfterClick = await r.page.evaluate(() => document.activeElement?.getAttribute("aria-label") ?? "");
    await mark(r.page, '.copy-btn[aria-label="Copy raw input"]');
    await r.receive({ t: "op", chatId: "c1", rev: 2, op: { kind: "patch", id: "tool-1", patch: { ...COPY_ITEM, html: "<p>v2</p>" } } });
    expect(await isMarked(r.page, '.copy-btn[aria-label="Copy raw input"]')).toBe(true);
    await expect(copy).toHaveText("Copy…");
    await r.receive({ t: "captured/copy-outcome", chatId: "c1", toolCallId: "call_copy", field: "input", outcome: "failed" });
    // Disabling the pending button may drop focus by browser default; an
    // outcome frame must never MOVE focus anywhere else.
    const afterOutcome = await r.page.evaluate(() => document.activeElement?.getAttribute("aria-label") ?? "");
    expect(["", focusAfterClick, "Copy raw input"]).toContain(afterOutcome);
    expectNoPageErrors(r);
  });

  copyTest("hostile raw text stays inert and foreign-chat outcomes change nothing", async ({ copyRenderer: r }) => {
    await r.showChat();
    await r.receive({ t: "op", chatId: "c1", rev: 1, op: { kind: "append", item: {
      ...COPY_ITEM,
      toolCallId: "call_hostile",
      rawInputHtml: "&lt;script&gt;alert(1)&lt;/script&gt;",
    } } });
    const row = r.page.locator('[data-id="tool-1"]');
    await row.locator("[data-role='tool-toggle']").click();
    const copy = row.locator('.copy-btn[aria-label="Copy raw input"]');
    await copy.click();
    await r.receive({ t: "captured/copy-outcome", chatId: "c2", toolCallId: "call_hostile", field: "input", outcome: "copied" });
    await expect(copy).toHaveText("Copy…");
    await r.receive({ t: "captured/copy-outcome", chatId: "c1", toolCallId: "call_hostile", field: "input", outcome: "missing" });
    await expect(copy).toHaveText("Copy failed");
    await expect(row.locator(".disclosure .raw-detail").first()).toContainText("<script>alert(1)</script>");
    await expect(row.locator("iframe, object, embed, script")).toHaveCount(0);
    expectNoPageErrors(r);
  });
});

test.describe("FILE-06 inline diff viewer (chromium)", () => {
  const DIFF_ITEM: Record<string, unknown> = {
    ...TOOL_ITEM, toolCallId: "call_diff",
    diffs: [{
      path: "src/a.ts", oldText: "old", newText: "new",
      oldTruncated: false, newTruncated: false,
      oldHtml: "old", newHtml: "new", previewHtml: "new",
    }],
    blocks: [{ kind: "diff", index: 0 }],
  };

  async function tool(r: Renderer, oldText: string, newText: string) {
    await r.showChat();
    const diffs = [{ ...(DIFF_ITEM.diffs as Record<string, unknown>[])[0], oldText, newText }];
    await r.receive({ t: "op", chatId: "c1", rev: 1, op: { kind: "append", item: { ...DIFF_ITEM, diffs } } });
    return r.page.locator('[data-id="tool-1"]');
  }

  copyTest("hostile bodies stay literal text with no errors and no active elements", async ({ copyRenderer: r }) => {
    const hostile = '<script>alert(1)</script><svg onload="alert(2)"><iframe src="https://example.invalid"></iframe>';
    const row = await tool(r, `${hostile}old`, `${hostile}new`);
    await row.locator("[data-role='tool-toggle']").click();
    const viewer = row.locator(".diff-viewer");
    await expect(viewer.locator(".diff-unified")).toContainText(`${hostile}new`);
    await row.locator(".diff-view-mode").click();
    await expect(row.locator('[data-role="diff-side-old"] .diff-side-body')).toHaveText(`${hostile}old`);
    await expect(row.locator('[data-role="diff-side-new"] .diff-side-body')).toHaveText(`${hostile}new`);
    expect(await viewer.locator("script, svg, iframe, object, embed").count()).toBe(0);
    expect(await viewer.locator("[src], [href], [srcdoc]").count()).toBe(0);
    expectNoPageErrors(r);
  });

  test("viewer wraps and scrolls inside 320px at 240/320/480 without page overflow", async ({ browser }) => {
    for (const width of [240, 320, 480]) {
      await withFixtureRenderer(browser, { ...copyFixtureOptions(), contextOptions: { viewport: { width, height: 800 } } }, async (r) => {
        const row = await tool(r, "longtoken ".repeat(200), "other ".repeat(200));
        await row.locator("[data-role='tool-toggle']").click();
        await row.locator(".diff-view-mode").click();
        const metrics = await r.page.evaluate(() => {
          const viewer = document.querySelector<HTMLElement>(".diff-viewer")!;
          const body = viewer.querySelector<HTMLElement>(".diff-side-body")!;
          return {
            scrollWidth: document.documentElement.scrollWidth,
            viewport: window.innerWidth,
            height: viewer.getBoundingClientRect().height,
            whiteSpace: getComputedStyle(body).whiteSpace,
            innerScroll: viewer.scrollHeight > viewer.clientHeight,
          };
        });
        expect(metrics.scrollWidth).toBe(metrics.viewport);
        expect(metrics.height).toBeLessThanOrEqual(320);
        expect(metrics.whiteSpace).toBe("pre-wrap");
        expect(metrics.innerScroll).toBe(true);
        expectNoPageErrors(r);
      });
    }
  });
});
