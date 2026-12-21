// UI refresh stage 3c: the refreshed tool row's inline unified diff, its
// +/- stat and the captured viewer's view toggle. The native row is asserted
// to keep the shipped preview path (INV-2), and every rendered line proves
// text-only construction (INV-4). The shared fake DOM is the only DOM.

import assert from "node:assert/strict";
import { join } from "node:path";
import { findAll, loadWebviewModule, minimalContext, textOf, type Element } from "./support/fakeDom.js";

type Ctx = ReturnType<typeof minimalContext>;

type DiffState =
  | { state: "loading" }
  | { state: "ready"; oldText: string | null; newText: string; displayPath?: string }
  | { state: "refused"; reason: string };

interface RowHandleShape {
  root: Element;
  update(item: Record<string, unknown>): void;
  setDiffState(index: number, state: DiffState): void;
  dispose(): void;
}

interface EnvShape {
  chatId(): string;
  scope(): string;
  prefs: unknown;
  emit(intent: Record<string, unknown>): void;
  enableDiffViewer?: boolean;
  hostDiffReview?: boolean;
  presentation?: "refreshed";
}

function prefsFor(ctx: Ctx): unknown {
  const mod = loadWebviewModule(ctx.context, join(__dirname, "../src/webview/viewPreferences.js")) as {
    ViewPreferences: new () => unknown;
  };
  return new mod.ViewPreferences();
}

function rowEnv(ctx: Ctx, overrides: Partial<EnvShape> = {}): EnvShape {
  return {
    chatId: () => "c1",
    scope: () => "root",
    prefs: prefsFor(ctx),
    emit: () => undefined,
    ...overrides,
  };
}

function loadRow(ctx: Ctx): (item: Record<string, unknown>, env: EnvShape) => RowHandleShape {
  const mod = loadWebviewModule(ctx.context, join(__dirname, "../src/webview/toolRow.js")) as {
    mountToolRow: (item: Record<string, unknown>, env: EnvShape) => RowHandleShape;
  };
  return mod.mountToolRow;
}

function diff(path: string, oldText: string | null, newText: string, extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    path,
    oldText,
    newText,
    oldTruncated: false,
    newTruncated: false,
    oldHtml: oldText === null ? null : `<pre>${oldText}</pre>`,
    newHtml: `<pre>${newText}</pre>`,
    previewHtml: `<pre>${newText}</pre>`,
    ...extra,
  };
}

/** The demo agent's edit: two rewritten lines. */
const DEMO_OLD = "const delay = 1000;\nawait sleep(delay);\n";
const DEMO_NEW = "const delay = Math.min(30_000, 2 ** attempt * 250);\nawait sleep(delay * (0.5 + Math.random()));\n";

function item(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  const diffs = (overrides.diffs as Record<string, unknown>[] | undefined) ?? [diff("src/http/client.ts", DEMO_OLD, DEMO_NEW)];
  return {
    id: "tool-1",
    toolCallId: "call_1",
    title: "Edit src/http/client.ts",
    kind: "edit",
    status: "done",
    html: "<p>done</p>",
    diffs,
    blocks: diffs.map((_, index) => ({ kind: "diff", index })),
    ...overrides,
  };
}

function byTag(el: Element, tag: string): Element[] {
  const out: Element[] = [];
  const walk = (n: Element): void => {
    if (n.tag === tag) out.push(n);
    for (const c of n.children) walk(c);
  };
  walk(el);
  return out;
}

function diffRow(root: Element): Element {
  const row = findAll(root, "diff-row")[0];
  assert.ok(row, "the diff row exists");
  return row;
}

function plainOf<T>(v: T): T { return JSON.parse(JSON.stringify(v)) as T; }

function newTextLine(): string {
  return DEMO_NEW.split("\n")[0]!;
}

function lineTexts(pre: Element): string[] {
  return findAll(pre, "diff-line").map(row => textOf(row.children[3]!));
}

describe("refreshed tool row diff (UI refresh stage 3c)", () => {
  it("native rows keep the escaped preview, the disclosure and no new nodes (INV-2)", () => {
    const ctx = minimalContext();
    const handle = loadRow(ctx)(item(), rowEnv(ctx));
    const wrap = diffRow(handle.root);
    assert.equal(findAll(wrap, "diff-preview").length, 1, "the shipped preview is still there");
    assert.equal(findAll(wrap, "diff-unified").length, 0, "no inline unified view");
    assert.equal(findAll(handle.root, "tool-diffstat").length, 0, "no diff stat");
    assert.equal(findAll(wrap, "diff-line").length, 0);
    assert.equal(findAll(wrap, "toggle").filter(n => (n.getAttribute("aria-label") ?? "").includes("previous content")).length, 1,
      "the native disclosure stays");
    handle.dispose();
  });

  it("refreshed rows render the unified view with old/new numbers and op chars", () => {
    const ctx = minimalContext();
    const handle = loadRow(ctx)(item(), rowEnv(ctx, { presentation: "refreshed" }));
    const wrap = diffRow(handle.root);
    const pre = findAll(wrap, "diff-unified")[0];
    assert.ok(pre, "the inline diff carries the data-role");
    assert.ok(pre.classList.contains("diff-unified"));
    assert.deepEqual(lineTexts(pre), [DEMO_OLD.split("\n")[0]!, DEMO_OLD.split("\n")[1]!, DEMO_NEW.split("\n")[0]!, DEMO_NEW.split("\n")[1]!]);
    const ops = findAll(pre, "diff-line").map(row => row.dataset.op);
    assert.deepEqual(ops, ["-", "-", "+", "+"], "a rewrite reads removals before additions");
    const first = findAll(pre, "diff-line")[0]!;
    assert.equal(findAll(first, "diff-ln").map(n => n.textContent).join("|"), "1|", "the removed line has only an old number");
    assert.equal(findAll(first, "diff-op")[0]!.textContent, "-", "the op char is text");
    assert.equal(findAll(wrap, "diff-preview").length, 0, "the preview excerpt is replaced");
    assert.equal(findAll(wrap, "toggle").filter(n => (n.getAttribute("aria-label") ?? "").includes("previous content")).length, 0,
      "the previous-content disclosure is folded into the inline view");
    handle.dispose();
  });

  it("hostile diff text stays literal inside the unified lines", () => {
    const ctx = minimalContext();
    const hostile = "<script>alert(1)</script><svg onload=\"alert(2)\"></svg>";
    const handle = loadRow(ctx)(
      item({ diffs: [diff("evil.txt", null, hostile)] }),
      rowEnv(ctx, { presentation: "refreshed" }),
    );
    const pre = findAll(diffRow(handle.root), "diff-unified")[0]!;
    assert.deepEqual(lineTexts(pre), [hostile], "the full payload is one text node's content");
    assert.equal(byTag(pre, "script").length, 0, "nothing was parsed");
    assert.equal(byTag(pre, "svg").length, 0, "no svg from the payload");
    assert.equal(findAll(pre, "diff-line")[0]!.dataset.op, "+");
    handle.dispose();
  });

  it("the row stat shows +2 and −2 for the demo edit before the chip", () => {
    const ctx = minimalContext();
    const handle = loadRow(ctx)(item(), rowEnv(ctx, { presentation: "refreshed" }));
    const toggle = findAll(handle.root, "tool-toggle")[0]!;
    const stat = findAll(toggle, "tool-diffstat")[0]!;
    assert.equal(stat.hidden, false);
    assert.equal(findAll(stat, "diffstat-add")[0]!.textContent, "+2");
    assert.equal(findAll(stat, "diffstat-del")[0]!.textContent, "−2");
    assert.equal(stat.getAttribute("aria-label"), "2 lines added, 2 removed");
    assert.equal(stat.getAttribute("role"), "img");
    const children = toggle.children;
    assert.equal(children.indexOf(stat), children.length - 2, "the stat sits directly before the chip");
    assert.ok(children[children.length - 1]!.classList.contains("sr-only"), "a done row's status stays as hidden text");
    handle.dispose();
  });

  it("the stat hides when the item has no diff and updates in place", () => {
    const ctx = minimalContext();
    const handle = loadRow(ctx)(item(), rowEnv(ctx, { presentation: "refreshed" }));
    const stat = findAll(handle.root, "tool-diffstat")[0]!;
    handle.update(item({ diffs: [], blocks: [] }));
    assert.equal(stat.hidden, true, "nothing to report");
    assert.equal(stat.getAttribute("aria-label"), null, "no stale label");
    handle.update(item());
    assert.equal(stat.hidden, false, "a later diff brings it back");
    assert.equal(findAll(handle.root, "tool-diffstat")[0], stat, "the stat node is never replaced");
    handle.dispose();
  });

  it("a streaming update with the same diffs keeps the diff row and the inline viewer", () => {
    const ctx = minimalContext();
    const handle = loadRow(ctx)(item(), rowEnv(ctx, { presentation: "refreshed" }));
    const wrap = diffRow(handle.root);
    const viewer = findAll(wrap, "diff-viewer")[0]!;
    handle.update({ ...item(), status: "running", html: "<p>streaming</p>" });
    assert.equal(diffRow(handle.root), wrap, "the diff row is the same node");
    assert.equal(findAll(handle.root, "diff-viewer")[0], viewer, "the inline viewer keeps its identity");
    assert.equal(findAll(handle.root, "diff-unified").length, 1, "one inline view, not a rebuilt stack");
    assert.equal(findAll(handle.root, "review-diff").length, 0, "browser capabilities offer no host review round-trip");
    handle.dispose();
  });

  it("a same-length rewrite past the 2000-char preview still refreshes the inline view", () => {
    const ctx = minimalContext();
    // The host preview is an excerpt of the first 2000 chars, so both updates
    // carry an identical previewHtml; only the tail of newText differs.
    const head = "x".repeat(2100);
    const preview = { previewHtml: `<pre>${head.slice(0, 2000)}</pre>` };
    const first = item({ diffs: [diff("big.txt", "old\n", `${head}\nTAIL-A\n`, preview)] });
    const second = item({ diffs: [diff("big.txt", "old\n", `${head}\nTAIL-B\n`, preview)] });
    const handle = loadRow(ctx)(first, rowEnv(ctx, { presentation: "refreshed" }));
    const before = () => lineTexts(findAll(diffRow(handle.root), "diff-unified")[0]!);
    assert.ok(before().includes("TAIL-A"));
    handle.update(second);
    const after = before();
    assert.ok(after.includes("TAIL-B"), "the rewritten tail is shown");
    assert.ok(!after.includes("TAIL-A"), "no stale tail remains");
    handle.dispose();
  });

  it("a truncated entry keeps the preview and no inline view", () => {
    const ctx = minimalContext();
    const handle = loadRow(ctx)(
      item({ diffs: [diff("big.txt", "a\n", "b\n", { oldTruncated: true })] }),
      rowEnv(ctx, { presentation: "refreshed" }),
    );
    const wrap = diffRow(handle.root);
    assert.equal(findAll(wrap, "diff-unified").length, 0);
    assert.equal(findAll(wrap, "diff-preview").length, 1);
    assert.equal(findAll(wrap, "tool-diffstat").length, 0);
    assert.equal(findAll(handle.root, "tool-diffstat")[0]!.hidden, true, "a truncated side is not counted");
    assert.equal(findAll(wrap, "review-diff").length, 0, "no disabled Review action in the refreshed row");
    assert.deepEqual(findAll(wrap, "diff-note").map(n => n.textContent),
      ["Captured diff unavailable. The stored diff content is missing or truncated."]);
    handle.dispose();
  });

  it("an over-cap diff falls back to the preview with a note", () => {
    const ctx = minimalContext();
    const oldText = Array.from({ length: 2001 }, (_, i) => `old ${i}`).join("\n");
    const newText = Array.from({ length: 2001 }, (_, i) => `new ${i}`).join("\n");
    const handle = loadRow(ctx)(
      item({ diffs: [diff("huge.txt", oldText, newText)] }),
      rowEnv(ctx, { presentation: "refreshed" }),
    );
    const wrap = diffRow(handle.root);
    assert.equal(findAll(wrap, "diff-unified").length, 0);
    assert.equal(findAll(wrap, "diff-preview").length, 1, "the escaped excerpt is the fallback");
    assert.deepEqual(findAll(wrap, "diff-note").map(n => n.textContent), ["Diff too large to show inline"]);
    assert.equal(findAll(wrap, "diff-stat").length, 0);
    handle.dispose();
  });

  it("the captured viewer stays two panes natively and is not offered when refreshed", () => {
    const ctx = minimalContext();
    const native = loadRow(ctx)(item(), rowEnv(ctx, { enableDiffViewer: true }));
    findAll(native.root, "review-diff")[0]!.click();
    native.setDiffState(0, { state: "ready", oldText: "old", newText: "new" });
    const nativeViewer = findAll(native.root, "diff-viewer")[0]!;
    assert.equal(findAll(nativeViewer, "diff-unified").length, 0, "no unified view on the native mount");
    assert.equal(findAll(nativeViewer, "diff-view-mode").length, 0, "no mode toggle on the native mount");
    assert.equal(nativeViewer.children.map(c => c.className).join("|"), "diff-status|diff-side diff-side-old|diff-side diff-side-new",
      "the native children are unchanged");
    native.dispose();

    const refreshed = loadRow(ctx)(item(), rowEnv(ctx, { enableDiffViewer: true, presentation: "refreshed" }));
    assert.equal(findAll(refreshed.root, "review-diff").length, 0, "no Review action to originate a host request");
    const viewer = findAll(refreshed.root, "diff-viewer")[0]!;
    assert.equal(viewer.dataset.state, "ready");
    const oldSide = findAll(viewer, "diff-side-old")[0]!;
    const newSide = findAll(viewer, "diff-side-new")[0]!;
    assert.ok(oldSide, "the old pane role still resolves");
    assert.ok(newSide, "the new pane role still resolves");
    assert.equal(oldSide.hidden, true, "the unified view is the default");
    assert.equal(newSide.hidden, true);
    const pre = findAll(viewer, "diff-unified")[0]!;
    assert.equal(pre.hidden, false);
    assert.ok(lineTexts(pre).includes(newTextLine()), "the viewer shows the item's own captured body");
    refreshed.dispose();
  });

  describe("host diff review (VS Code capability)", () => {
    const v2 = (extra: Record<string, unknown> = {}): Record<string, unknown> => ({
      path: "src/a.ts",
      changes: [{ operation: "modify", path: "src/a.ts" }],
      files: [{ path: "src/a.ts", operation: "modify", hunks: [{ lines: [
        { op: "-", text: "a", oldNo: 1 }, { op: "+", text: "b", newNo: 1 }] }] }],
      patchText: "@@ -1 +1 @@\n-a\n+b\n",
      ...extra,
    });
    const reviewEnv = (ctx: Ctx, sent: Record<string, unknown>[], hostDiffReview = true): EnvShape =>
      rowEnv(ctx, { presentation: "refreshed", hostDiffReview, emit: (i) => { sent.push(i); } });

    it("a refreshed v1 diff offers Review diff after the inline view and emits the bounded intent", () => {
      const ctx = minimalContext();
      const sent: Record<string, unknown>[] = [];
      const handle = loadRow(ctx)(item(), reviewEnv(ctx, sent));
      const wrap = diffRow(handle.root);
      const buttons = findAll(wrap, "review-diff");
      assert.equal(buttons.length, 1);
      assert.equal(buttons[0]!.textContent, "Review diff");
      assert.equal(findAll(wrap, "diff-viewer").length, 1, "the inline view stays");
      assert.equal(wrap.children[wrap.children.length - 1], buttons[0], "the button follows the inline view");
      buttons[0]!.click();
      assert.deepEqual(plainOf(sent), [{ t: "review-diff", toolCallId: "call_1", diffIndex: 0 }]);
      handle.dispose();
    });

    it("a truncated v1 diff shows the disabled unavailable button and emits nothing", () => {
      const ctx = minimalContext();
      const sent: Record<string, unknown>[] = [];
      const handle = loadRow(ctx)(item({ diffs: [diff("big.txt", "a\n", "b\n", { newTruncated: true })] }), reviewEnv(ctx, sent));
      const button = findAll(diffRow(handle.root), "review-diff")[0]!;
      assert.equal(button.textContent, "Review diff — unavailable (content missing or truncated)");
      assert.equal(button.disabled, true);
      assert.equal(button.getAttribute("aria-disabled"), "true");
      assert.equal(button.title, "The captured diff content is missing or truncated");
      handle.dispose();
    });

    it("a refreshed v2 single modify with a patch offers Review diff; truncated or multi-change does not", () => {
      const ctx = minimalContext();
      const count = (d: Record<string, unknown>): { n: number; sent: Record<string, unknown>[]; btn?: Element } => {
        const sent: Record<string, unknown>[] = [];
        const handle = loadRow(ctx)(item({ diffs: [d] }), reviewEnv(ctx, sent));
        const found = findAll(diffRow(handle.root), "review-diff");
        found[0]?.click();
        handle.dispose();
        return { n: found.length, sent, btn: found[0] };
      };
      const ok = count(v2());
      assert.equal(ok.n, 1);
      assert.deepEqual(plainOf(ok.sent), [{ t: "review-diff", toolCallId: "call_1", diffIndex: 0 }]);
      assert.equal(count(v2({ patchTruncated: true })).n, 0);
      assert.equal(count(v2({ changes: [{ operation: "create", path: "src/a.ts" }] })).n, 0);
    });

    it("browser capabilities (no flag) show no Review diff in v1 or v2", () => {
      const ctx = minimalContext();
      for (const d of [diff("src/a.ts", "a\n", "b\n"), v2(), diff("big.txt", "a\n", "b\n", { newTruncated: true })]) {
        const handle = loadRow(ctx)(item({ diffs: [d] }), reviewEnv(ctx, [], false));
        assert.equal(findAll(handle.root, "review-diff").length, 0);
        handle.dispose();
      }
    });

    it("the Review diff button keeps its node across a streaming update", () => {
      const ctx = minimalContext();
      const handle = loadRow(ctx)(item(), reviewEnv(ctx, []));
      const before = findAll(handle.root, "review-diff")[0]!;
      handle.update({ ...item(), status: "running", html: "<p>streaming</p>" });
      assert.equal(findAll(handle.root, "review-diff")[0], before);
      handle.dispose();
    });
  });

  it("the inline viewer's mode toggle names the view it switches to and swaps panes in place", () => {
    const ctx = minimalContext();
    const handle = loadRow(ctx)(item(), rowEnv(ctx, { enableDiffViewer: true, presentation: "refreshed" }));
    const wrap = diffRow(handle.root);
    const viewer = findAll(wrap, "diff-viewer")[0]!;
    const button = findAll(wrap, "diff-view-mode")[0]!;
    const pre = findAll(viewer, "diff-unified")[0]!;
    const oldSide = findAll(viewer, "diff-side-old")[0]!;
    const newSide = findAll(viewer, "diff-side-new")[0]!;
    assert.equal(button.hidden, false, "the toggle appears with content");
    assert.equal(button.textContent, "Side by side", "the label names the target view");
    assert.equal(button.getAttribute("aria-label"), "Show side by side");
    button.click();
    assert.equal(button.textContent, "Unified");
    assert.equal(button.getAttribute("aria-label"), "Show unified");
    assert.equal(pre.hidden, true, "the unified body is put away");
    assert.equal(oldSide.hidden, false, "both panes are readable");
    assert.equal(newSide.hidden, false);
    button.click();
    assert.equal(button.textContent, "Side by side");
    assert.equal(pre.hidden, false);
    assert.equal(newSide.hidden, true);
    handle.dispose();
  });
});
