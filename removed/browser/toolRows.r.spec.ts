// Extracted from ./toolRows.spec.ts by scripts/extract-r-tests.mjs — R-bucket tests only.
// Review, then: node scripts/test-tiers.mjs archive --bucket R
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

test.describe("B15 tool patch identity (chromium)", () => {

  test("failure auto-opens once; a user-closed disclosure stays closed on later failed patches", async ({ browser }) => {
    const ctx = await browser.newContext();
    const r = await openRenderer(ctx);
    try {
      await r.showChat();
      const row = await pushTool(r);
      await expect(row).not.toHaveClass(/open/);
      await r.receive({ t: "op", chatId: "c1", rev: 2, op: { kind: "patch", id: "tool-1", patch: { ...TOOL_ITEM, status: "failed" } } });
      await expect(row).toHaveClass(/open/);
      await row.locator(".tool-toggle").click(); // the user's explicit choice
      await expect(row).not.toHaveClass(/open/);
      await r.receive({ t: "op", chatId: "c1", rev: 3, op: { kind: "patch", id: "tool-1", patch: { ...TOOL_ITEM, status: "failed", html: "<p>more</p>" } } });
      await expect(row).not.toHaveClass(/open/);
      assertNoErrors(r);
    } finally { await ctx.close(); }
  });
});

test.describe("B16 timeline lifecycle (chromium)", () => {
  test("empty guidance is removed by the first tool row and restored by a zero replay", async ({ browser }) => {
    const ctx = await browser.newContext();
    const r = await openRenderer(ctx);
    try {
      await r.showChat();
      await r.receive({ t: "snapshot", chatId: "c1", rev: 1, items: [] });
      const empty = r.page.locator("[data-role='timeline-empty']");
      await expect(empty).toBeVisible();
      await pushTool(r);
      await expect(empty).toHaveCount(0);
      await r.receive({ t: "snapshot", chatId: "c1", rev: 2, items: [] });
      await expect(r.page.locator("[data-role='timeline-empty']")).toBeVisible();
      assertNoErrors(r);
    } finally { await ctx.close(); }
  });

  test("open tool disclosure survives chat switching and snapshot replay", async ({ browser }) => {
    const ctx = await browser.newContext();
    const r = await openRenderer(ctx);
    try {
      await r.showChat();
      const row = await pushTool(r);
      await row.locator(".tool-toggle").click();
      await expect(row).toHaveClass(/open/);
      await r.showChat({ chatId: "c2" });
      await r.receive({ t: "snapshot", chatId: "c2", rev: 1, items: [] });
      await expect(r.page.locator('[data-id="tool-1"]')).toHaveCount(0);
      await r.showChat();
      await r.receive({ t: "snapshot", chatId: "c1", rev: 2, items: [TOOL_ITEM] });
      await expect(r.page.locator('[data-id="tool-1"]')).toHaveClass(/open/);
      // completion preserves it
      await r.receive({ t: "op", chatId: "c1", rev: 3, op: { kind: "patch", id: "tool-1", patch: { ...TOOL_ITEM, status: "done", html: "<p>final</p>" } } });
      await expect(r.page.locator('[data-id="tool-1"]')).toHaveClass(/open/);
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

  test("failed outcome keeps the Copy failed label and no row sentence", async ({ browser }) => {
    const ctx = await browser.newContext();
    const r = await openBrowserRenderer(ctx);
    try {
      const row = await tool(r);
      await row.locator(".tool-toggle").click();
      const copy = row.locator('.copy-btn[aria-label="Copy raw output"]');
      await copy.click();
      await r.receive({ t: "captured/copy-outcome", chatId: "c1", toolCallId: "call_copy", field: "output", outcome: "no-adapter" });
      await expect(copy).toHaveText("Copy failed");
      // 4F: the failure sentence is a chat message in the bar, not a row status.
      await expect(row.locator(".copy-status[data-copy-status-key=output]")).toHaveText("");
      assertNoErrors(r);
    } finally { await ctx.close(); }
  });
});

test.describe("FILE-06 inline captured diff viewer (chromium)", () => {
  const DIFF_ITEM: Record<string, unknown> = {
    ...TOOL_ITEM, toolCallId: "call_diff",
    diffs: [{
      path: "src/a.ts", oldText: "old", newText: "new",
      oldTruncated: false, newTruncated: false,
      oldHtml: "old", newHtml: "new", previewHtml: "new",
    }],
    blocks: [{ kind: "diff", index: 0 }],
  };

  async function tool(r: Awaited<ReturnType<typeof openBrowserRenderer>>) {
    await r.showChat();
    await r.receive({ t: "op", chatId: "c1", rev: 1, op: { kind: "append", item: DIFF_ITEM } });
    return r.page.locator('[data-id="tool-1"]');
  }

  const ANSWER = {
    t: "captured/answer", projectId: "p1", chatId: "c1", toolCallId: "call_diff", token: "tok_diff",
    kind: "diff", diffIndex: 0, available: true, truncated: false, displayPath: "src/a.ts",
  };

  async function open(r: Awaited<ReturnType<typeof openBrowserRenderer>>, row: ReturnType<typeof tool> extends Promise<infer R> ? R : never) {
    await row.locator(".tool-toggle").click();
    await row.locator(".review-diff").click();
    await expect(row.locator(".diff-viewer")).toHaveAttribute("data-state", "loading");
    await r.receive(ANSWER);
    await r.receive({ t: "captured/body", token: "tok_diff", kind: "diff", oldText: "old", newText: "new" });
  }

  test("loading becomes ready with both captured sides and one bounded resolve", async ({ browser }) => {
    const ctx = await browser.newContext();
    const r = await openBrowserRenderer(ctx);
    try {
      const row = await tool(r);
      await open(r, row);
      const viewer = row.locator(".diff-viewer");
      await expect(viewer).toHaveAttribute("data-state", "ready");
      await expect(viewer.locator('[data-role="diff-side-old"]')).toBeVisible();
      await expect(viewer.locator('[data-role="diff-side-old"] .diff-side-body')).toHaveText("old");
      await expect(viewer.locator('[data-role="diff-side-new"] .diff-side-body')).toHaveText("new");
      await expect(row.locator('[data-role="diff-status"]')).toHaveText("Captured diff shown. Content is from the time of the tool call.");
      await expect(viewer).toHaveAttribute("aria-label", "Captured diff for a.ts");
      const sent = await r.waitForMessage(m => m.command === "captured/resolve");
      expect(Object.keys(sent).sort()).toEqual(["chatId", "command", "diffIndex", "token", "toolCallId"]);
      expect((await r.sent()).some(m => m.command === "files/read" || m.command === "files/list")).toBe(false);
      assertNoErrors(r);
    } finally { await ctx.close(); }
  });

  test("new-file answer hides the old side and shows only captured new text", async ({ browser }) => {
    const ctx = await browser.newContext();
    const r = await openBrowserRenderer(ctx);
    try {
      const row = await tool(r);
      await row.locator(".tool-toggle").click();
      await row.locator(".review-diff").click();
      await r.receive(ANSWER);
      await r.receive({ t: "captured/body", token: "tok_diff", kind: "diff", oldText: null, newText: "created" });
      await expect(row.locator(".diff-viewer")).toHaveAttribute("data-state", "ready");
      await expect(row.locator('[data-role="diff-side-old"]')).toBeHidden();
      await expect(row.locator('[data-role="diff-side-new"] .diff-side-body')).toHaveText("created");
      assertNoErrors(r);
    } finally { await ctx.close(); }
  });

  test("every refusal keeps the row state, no row sentence and a retryable button", async ({ browser }) => {
    const reasons: string[] = ["missing", "truncated", "stale", "unavailable", "child-scope-unavailable"];
    const ctx = await browser.newContext();
    const r = await openBrowserRenderer(ctx);
    try {
      await r.showChat();
      for (const reason of reasons) {
        const callId = `call_diff_${reason}`;
        await r.receive({ t: "op", chatId: "c1", rev: 1, op: { kind: "append", item: { ...DIFF_ITEM, id: `tool-${reason}`, toolCallId: callId } } });
        const row = r.page.locator(`[data-id="tool-${reason}"]`);
        await row.locator(".tool-toggle").click();
        await row.locator(".review-diff").click();
        await expect(row.locator(".diff-viewer")).toHaveAttribute("data-state", "loading");
        await r.receive({ t: "captured/refused", projectId: "p1", chatId: "c1", toolCallId: callId, kind: "diff", diffIndex: 0, reason });
        await expect(row.locator(".diff-viewer")).toHaveAttribute("data-state", "refused");
        // The catalog sentence is a chat message in the bar (4F).
        await expect(row.locator('[data-role="diff-status"]')).toHaveText("");
        await expect(row.locator('[data-role="diff-side-old"]')).toBeHidden();
        await expect(row.locator('[data-role="diff-side-new"]')).toBeHidden();
        await expect(row.locator(".review-diff")).toBeEnabled();
      }
      assertNoErrors(r);
    } finally { await ctx.close(); }
  });

  test("truncated or missing side keeps the disabled button and creates no viewer", async ({ browser }) => {
    for (const diff of [{ oldTruncated: true }, { newTruncated: true }, { newText: null }]) {
      const ctx = await browser.newContext();
      const r = await openBrowserRenderer(ctx);
      try {
        await r.showChat();
        await r.receive({ t: "op", chatId: "c1", rev: 1, op: { kind: "append", item: { ...DIFF_ITEM, diffs: [{ ...DIFF_ITEM.diffs[0], ...diff }] } } });
        const row = r.page.locator('[data-id="tool-1"]');
        const review = row.locator(".review-diff");
        await expect(review).toBeDisabled();
        await expect(review).toHaveAttribute("aria-disabled", "true");
        await expect(review).toHaveText("Review diff — unavailable (content missing or truncated)");
        await expect(row.locator(".diff-viewer")).toHaveCount(0);
        const before = (await r.sent()).length;
        await review.evaluate(el => el.click());
        expect((await r.sent()).length).toBe(before);
        assertNoErrors(r);
      } finally { await ctx.close(); }
    }
  });

  test("a second activation while the viewer is loading emits no duplicate intent", async ({ browser }) => {
    const ctx = await browser.newContext();
    const r = await openBrowserRenderer(ctx);
    try {
      const row = await tool(r);
      await row.locator(".tool-toggle").click();
      const review = row.locator(".review-diff");
      await review.click();
      await expect(row.locator(".diff-viewer")).toHaveAttribute("data-state", "loading");
      await review.click();
      expect((await r.sent()).filter(m => m.command === "tool/review-diff").length).toBe(1);
      assertNoErrors(r);
    } finally { await ctx.close(); }
  });
});
