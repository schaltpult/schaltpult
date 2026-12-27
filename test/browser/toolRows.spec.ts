// 06.2-16 Task 1 (B15): tool patches preserve disclosure and focused action
// identity in a REAL browser — node identity, not text equality (T01).
import { test, expect, type BrowserContext } from "@playwright/test";
import webpack from "webpack";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { openRenderer } from "./support/rendererHarness.js";
import { PANEL_STYLES } from "../../src/webview/styles";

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

function assertNoErrors(r: Awaited<ReturnType<typeof openRenderer>>) {
  expect(r.pageErrors(), r.pageErrors().join("\n")).toEqual([]);
}

async function pushTool(r: Awaited<ReturnType<typeof openRenderer>>, patch: Record<string, unknown> = {}) {
  await r.receive({ t: "op", chatId: "c1", rev: 1, op: { kind: "append", item: { ...TOOL_ITEM, ...patch } } });
  return r.page.locator('[data-id="tool-1"]');
}

/** Marks a live element with an expando so a later query can prove identity. */
async function mark(page: Awaited<ReturnType<typeof openRenderer>>["page"], selector: string): Promise<void> {
  await page.evaluate((sel) => {
    const el = document.querySelector(sel);
    if (el) (el as unknown as Record<string, unknown>).__b15mark = true;
  }, selector);
}

async function isMarked(page: Awaited<ReturnType<typeof openRenderer>>["page"], selector: string): Promise<boolean> {
  return page.evaluate((sel) =>
    (document.querySelector(sel) as unknown as { __b15mark?: boolean } | null)?.__b15mark === true, selector);
}

test.describe("B15 tool patch identity (chromium)", () => {
  test("streaming patch keeps the open disclosure and the row element identity", async ({ browser }) => {
    const ctx = await browser.newContext();
    const r = await openRenderer(ctx);
    try {
      await r.showChat();
      const row = await pushTool(r);
      await row.locator(".tool-toggle").click();
      await expect(row).toHaveClass(/open/);
      await mark(r.page, '[data-id="tool-1"]');
      await r.receive({ t: "op", chatId: "c1", rev: 2, op: { kind: "patch", id: "tool-1", patch: { ...TOOL_ITEM, html: "<p>v2</p>" } } });
      await expect(row).toHaveClass(/open/);
      await expect(row.locator(".tool-toggle")).toHaveAttribute("aria-expanded", "true");
      await expect(row.locator(".content")).toHaveText("v2");
      expect(await isMarked(r.page, '[data-id="tool-1"]')).toBe(true);
      assertNoErrors(r);
    } finally { await ctx.close(); }
  });

  test("focused Review diff button keeps focus and identity across a patch", async ({ browser }) => {
    const ctx = await browser.newContext();
    const r = await openRenderer(ctx);
    try {
      await r.showChat();
      const row = await pushTool(r);
      await row.locator(".tool-toggle").click(); // the action lives in the (hidden-excluded) body
      const review = row.locator(".review-diff");
      await review.focus();
      await mark(r.page, '[data-id="tool-1"] .review-diff');
      await r.receive({ t: "op", chatId: "c1", rev: 2, op: { kind: "patch", id: "tool-1", patch: { ...TOOL_ITEM, html: "<p>v2</p>" } } });
      expect(await isMarked(r.page, '[data-id="tool-1"] .review-diff')).toBe(true);
      expect(await r.page.evaluate(() =>
        document.activeElement?.className ?? "")).toContain("review-diff");
      assertNoErrors(r);
    } finally { await ctx.close(); }
  });
});

// Built per worker into its own directory: a fixed output path races when
// two spec files (or workers) build the fixture at the same time.
let copyFixtureDir: string | null = null;
const copyFixturePath = () => join(copyFixtureDir!, "copy-outcome-fixture.js");

test.beforeAll(async () => {
  copyFixtureDir = mkdtempSync(join(tmpdir(), "copy-outcome-fixture-"));
  const outputDir = copyFixtureDir;
  await new Promise<void>((done, reject) => {
    webpack({ mode: "none", target: "web", entry: resolve("test/browser/support/copyOutcomeEntry.ts"),
      output: { path: outputDir, filename: "copy-outcome-fixture.js" },
      resolve: { extensions: [".ts", ".js"], extensionAlias: { ".js": [".ts", ".js"] } },
      module: { rules: [{ test: /\.ts$/, exclude: /node_modules/, use: { loader: "ts-loader", options: { transpileOnly: true, compilerOptions: { rootDir: "." } } } }] },
    }, (error, stats) => error || stats?.hasErrors() ? reject(error ?? new Error(stats?.toString("errors-only"))) : done());
  });
});

test.afterAll(() => {
  if (copyFixtureDir) rmSync(copyFixtureDir, { recursive: true, force: true });
  copyFixtureDir = null;
});

/** The browser capability split: shared renderer, host-confirmed copy on. */
async function openBrowserRenderer(ctx: BrowserContext) {
  const errors: string[] = [];
  const page = await ctx.newPage();
  page.on("pageerror", error => errors.push(String(error)));
  await page.setContent(`<!doctype html><html><head><meta charset="utf-8"><style>${PANEL_STYLES}</style></head><body><div id="app"></div></body></html>`);
  await page.addScriptTag({ content: readFileSync(copyFixturePath(), "utf8") });
  await page.evaluate(() => window.mountCopyFixture!());
  const receive = (msg: Record<string, unknown>) => page.evaluate(m => window.receiveCopyFixture!(m), msg);
  const showChat = () => receive({ t: "view", view: "show-chat", chatId: "c1", cwd: "/ws", bannerTitle: "agent", availableCommands: null, sessionOptions: { source: "none" } });
  const sent = () => page.evaluate(() => window.sentCopyFixture ?? []);
  const waitForMessage = async (pred: (m: Record<string, unknown>) => boolean): Promise<Record<string, unknown>> => {
    const deadline = Date.now() + 10000;
    for (;;) {
      const hit = (await sent()).find(pred);
      if (hit) return hit;
      if (Date.now() > deadline) throw new Error("timed out waiting for fixture message");
      await page.waitForTimeout(25);
    }
  };
  return { page, receive, showChat, sent, waitForMessage, pageErrors: () => errors };
}

test.describe("FILE-05 host-driven copy (chromium)", () => {
  const COPY_ITEM: Record<string, unknown> = {
    ...TOOL_ITEM,
    toolCallId: "call_copy",
    rawInputHtml: "{&quot;a&quot;:1}",
    rawOutputHtml: "{&quot;b&quot;:2}",
  };

  async function tool(r: Awaited<ReturnType<typeof openBrowserRenderer>>): Promise<Awaited<ReturnType<typeof openBrowserRenderer>>["page"]["locator"]> {
    await r.showChat();
    await r.receive({ t: "op", chatId: "c1", rev: 1, op: { kind: "append", item: COPY_ITEM } });
    return r.page.locator('[data-id="tool-1"]');
  }

  test("Copy stays pending until the host outcome, then announces once and reverts", async ({ browser }) => {
    const ctx = await browser.newContext();
    const r = await openBrowserRenderer(ctx);
    try {
      const row = await tool(r);
      await row.locator(".tool-toggle").click();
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
      assertNoErrors(r);
    } finally { await ctx.close(); }
  });

  test("a truncated raw field disables Copy with the section 7.3 title and emits no command", async ({ browser }) => {
    const ctx = await browser.newContext();
    const r = await openBrowserRenderer(ctx);
    try {
      await r.showChat();
      await r.receive({ t: "op", chatId: "c1", rev: 1, op: { kind: "append", item: {
        ...COPY_ITEM,
        rawInputHtml: "{&quot;a&quot;:1} … truncated at 100 KB",
        rawInputTruncated: true,
      } } });
      const row = r.page.locator('[data-id="tool-1"]');
      await row.locator(".tool-toggle").click();
      const input = row.locator('.copy-btn[aria-label="Copy raw input"]');
      const output = row.locator('.copy-btn[aria-label="Copy raw output"]');
      await expect(row.locator(".disclosure .raw-detail").first()).toContainText("… truncated at 100 KB");
      await expect(input).toBeDisabled();
      await expect(input).toHaveAttribute("aria-disabled", "true");
      await expect(input).toHaveAttribute("data-copy-state", "truncated");
      await expect(input).toHaveAttribute("title", "Raw input was truncated at 100 KB and cannot be copied in full.");
      await expect(output).toBeEnabled();
      expect((await r.sent()).filter(m => m.t === "tool/copy-raw")).toEqual([]);
      assertNoErrors(r);
    } finally { await ctx.close(); }
  });

  test("a streaming patch during pending keeps the focused button node identity", async ({ browser }) => {
    const ctx = await browser.newContext();
    const r = await openBrowserRenderer(ctx);
    try {
      const row = await tool(r);
      await row.locator(".tool-toggle").click();
      const copy = row.locator('.copy-btn[aria-label="Copy raw input"]');
      await copy.focus();
      const focusedBefore = await r.page.evaluate(() => document.activeElement?.getAttribute("aria-label") ?? "");
      expect(focusedBefore).toBe("Copy raw input");
      await copy.click();
      const focusAfterClick = await r.page.evaluate(() => document.activeElement?.getAttribute("aria-label") ?? "");
      await copy.evaluate(el => { (el as unknown as Record<string, unknown>).__mark = true; });
      await r.receive({ t: "op", chatId: "c1", rev: 2, op: { kind: "patch", id: "tool-1", patch: { ...COPY_ITEM, html: "<p>v2</p>" } } });
      expect(await copy.evaluate(el => (el as unknown as Record<string, unknown>).__mark === true)).toBe(true);
      await expect(copy).toHaveText("Copy…");
      await r.receive({ t: "captured/copy-outcome", chatId: "c1", toolCallId: "call_copy", field: "input", outcome: "failed" });
      // Disabling the pending button may drop focus by browser default; an
      // outcome frame must never MOVE focus anywhere else.
      const afterOutcome = await r.page.evaluate(() => document.activeElement?.getAttribute("aria-label") ?? "");
      expect(["", focusAfterClick, "Copy raw input"]).toContain(afterOutcome);
      assertNoErrors(r);
    } finally { await ctx.close(); }
  });

  test("hostile raw text stays inert and foreign-chat outcomes change nothing", async ({ browser }) => {
    const ctx = await browser.newContext();
    const r = await openBrowserRenderer(ctx);
    try {
      await r.showChat();
      await r.receive({ t: "op", chatId: "c1", rev: 1, op: { kind: "append", item: {
        ...COPY_ITEM,
        toolCallId: "call_hostile",
        rawInputHtml: "&lt;script&gt;alert(1)&lt;/script&gt;",
      } } });
      const row = r.page.locator('[data-id="tool-1"]');
      await row.locator(".tool-toggle").click();
      const copy = row.locator('.copy-btn[aria-label="Copy raw input"]');
      await copy.click();
      await r.receive({ t: "captured/copy-outcome", chatId: "c2", toolCallId: "call_hostile", field: "input", outcome: "copied" });
      await expect(copy).toHaveText("Copy…");
      await r.receive({ t: "captured/copy-outcome", chatId: "c1", toolCallId: "call_hostile", field: "input", outcome: "missing" });
      await expect(copy).toHaveText("Copy failed");
      await expect(row.locator(".disclosure .raw-detail").first()).toContainText("<script>alert(1)</script>");
      await expect(row.locator("iframe, object, embed, script")).toHaveCount(0);
      assertNoErrors(r);
    } finally { await ctx.close(); }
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

  async function tool(r: Awaited<ReturnType<typeof openBrowserRenderer>>, oldText: string, newText: string) {
    await r.showChat();
    const diffs = [{ ...(DIFF_ITEM.diffs as Record<string, unknown>[])[0], oldText, newText }];
    await r.receive({ t: "op", chatId: "c1", rev: 1, op: { kind: "append", item: { ...DIFF_ITEM, diffs } } });
    return r.page.locator('[data-id="tool-1"]');
  }

  test("hostile bodies stay literal text with no errors and no active elements", async ({ browser }) => {
    const ctx = await browser.newContext();
    const r = await openBrowserRenderer(ctx);
    try {
      const hostile = '<script>alert(1)</script><svg onload="alert(2)"><iframe src="https://example.invalid"></iframe>';
      const row = await tool(r, `${hostile}old`, `${hostile}new`);
      await row.locator(".tool-toggle").click();
      const viewer = row.locator(".diff-viewer");
      await expect(viewer.locator(".diff-unified")).toContainText(`${hostile}new`);
      await row.locator(".diff-view-mode").click();
      await expect(row.locator('[data-role="diff-side-old"] .diff-side-body')).toHaveText(`${hostile}old`);
      await expect(row.locator('[data-role="diff-side-new"] .diff-side-body')).toHaveText(`${hostile}new`);
      expect(await viewer.locator("script, svg, iframe, object, embed").count()).toBe(0);
      expect(await viewer.locator("[src], [href], [srcdoc]").count()).toBe(0);
      assertNoErrors(r);
    } finally { await ctx.close(); }
  });

  test("viewer wraps and scrolls inside 320px at 240/320/480 without page overflow", async ({ browser }) => {
    for (const width of [240, 320, 480]) {
      const ctx = await browser.newContext({ viewport: { width, height: 800 } });
      const r = await openBrowserRenderer(ctx);
      try {
        const row = await tool(r, "longtoken ".repeat(200), "other ".repeat(200));
        await row.locator(".tool-toggle").click();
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
        assertNoErrors(r);
      } finally { await ctx.close(); }
    }
  });
});
