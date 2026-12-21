// 54-03 Task 1/2: the shared tool row's copy state machine is host-outcome
// driven in the browser; truncated fields refuse copy; outcomes are scoped and
// keyed. Uses the SHARED fake DOM — never a private Element stub.
import assert from "node:assert/strict";
import { join } from "node:path";
import { findAll, loadWebviewModule, minimalContext, type Element } from "./support/fakeDom.js";
import { manualPorts } from "./support/manualTimer.js";
import { messageText } from "../src/messages/catalog.js";

type Ctx = ReturnType<typeof minimalContext>;
type Outcome = "copied" | "missing" | "no-adapter" | "failed";

interface RowHandleShape {
  root: Element;
  update(item: Record<string, unknown>): void;
  setCopyOutcome(field: "input" | "output", outcome: Outcome): void;
  setDiffState(index: number, state: DiffState): void;
  dispose(): void;
}

type DiffState =
  | { state: "loading" }
  | { state: "ready"; oldText: string | null; newText: string; displayPath?: string }
  | { state: "refused"; reason: string };

interface HostShape {
  build(item: Record<string, unknown>): Element;
  update(id: string, item: Record<string, unknown>): boolean;
  copyOutcome(chatId: string, toolCallId: string, field: "input" | "output", outcome: Outcome): boolean;
  diffOutcome(chatId: string, toolCallId: string, diffIndex: number, state: DiffState): boolean;
  dispose(id: string): boolean;
  disposeAll(): void;
}

interface EnvShape {
  chatId(): string;
  scope(): string;
  prefs: unknown;
  emit(intent: Record<string, unknown>): void;
  hostConfirmedCopy?: boolean;
  enableDiffViewer?: boolean;
}

function load(ctx: Ctx): {
  mountToolRow: (item: Record<string, unknown>, env: EnvShape) => RowHandleShape;
  createToolRowHost: (env: EnvShape) => HostShape;
  ViewPreferences: new () => unknown;
  CAPTURED_PENDING_DEADLINE_MS: number;
} {
  const prefs = loadWebviewModule(ctx.context, join(__dirname, "../src/webview/viewPreferences.js")) as { ViewPreferences: new () => unknown };
  const mod = loadWebviewModule(ctx.context, join(__dirname, "../src/webview/toolRow.js")) as {
    mountToolRow: (item: Record<string, unknown>, env: EnvShape) => RowHandleShape;
    createToolRowHost: (env: EnvShape) => HostShape;
  };
  const disclosure = loadWebviewModule(ctx.context, join(__dirname, "../src/webview/toolDisclosure.js")) as { CAPTURED_PENDING_DEADLINE_MS: number };
  return { ...mod, CAPTURED_PENDING_DEADLINE_MS: disclosure.CAPTURED_PENDING_DEADLINE_MS, ViewPreferences: prefs.ViewPreferences };
}

function rowEnv(ctx: Ctx, overrides: Partial<EnvShape> = {}): EnvShape & { sent: Record<string, unknown>[] } {
  const sent: Record<string, unknown>[] = [];
  return {
    chatId: () => "c1",
    scope: () => "root",
    prefs: new (load(ctx).ViewPreferences)(),
    emit(intent) { sent.push(intent); },
    hostConfirmedCopy: true,
    sent,
    ...overrides,
  };
}

function item(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: "tool-1", toolCallId: "call_1", title: "Edit", kind: "edit", status: "done",
    html: "<p>done</p>",
    rawInputHtml: "{\"a\":1}", rawOutputHtml: "{\"b\":2}",
    ...overrides,
  };
}

/** Finds the first descendant whose textContent equals the given string. */
function byText(el: Element, text: string): Element {
  const walk = (n: Element): Element | undefined =>
    n.textContent === text ? n : n.children.map(walk).find(Boolean);
  const hit = el.children.map(walk).find(Boolean);
  assert.ok(hit, `element with text ${text} exists`);
  return hit;
}

function statusLine(el: Element): Element | undefined {
  return findAll(el, "copy-status")[0];
}

/** vm-realm objects fail cross-realm deepEqual; compare via JSON round-trip. */
function plain<T>(value: unknown): T { return JSON.parse(JSON.stringify(value)) as T; }

describe("tool row copy state machine (54-03)", () => {
  it("click emits only the bounded copy intent and shows Copy… pending on the browser path", () => {
    const ctx = minimalContext(); const env = rowEnv(ctx);
    const handle = load(ctx).mountToolRow(item(), env);
    const copy = byText(handle.root, "Copy");
    assert.equal(copy.getAttribute("data-copy-state"), "idle", "starts idle");
    copy.dispatch("click");
    assert.deepEqual(plain(env.sent), [{ t: "copy-raw", toolCallId: "call_1", field: "input" }], "one bounded intent");
    assert.equal(copy.textContent, "Copy…", "pending label");
    assert.equal(copy.disabled, true, "pending disables");
    assert.equal(copy.getAttribute("aria-disabled"), "true", "pending aria-disabled");
    assert.equal(copy.getAttribute("data-copy-state"), "pending", "pending state");
    assert.equal(handle.root.textContent.includes("Copied"), false, "no optimistic Copied");
    handle.dispose();
  });

  it("copied outcome shows Copied, announces once, and re-enables the button", () => {
    const ctx = minimalContext();
    const handle = load(ctx).mountToolRow(item(), rowEnv(ctx));
    const copy = byText(handle.root, "Copy");
    copy.dispatch("click");
    handle.setCopyOutcome("input", "copied");
    assert.equal(copy.textContent, "Copied", "confirmed label");
    assert.equal(copy.getAttribute("data-copy-state"), "copied", "copied state");
    assert.equal(copy.disabled, false, "re-enabled");
    const line = statusLine(handle.root);
    assert.ok(line, "status line exists");
    assert.equal(line!.getAttribute("aria-live"), "polite", "polite live region");
    assert.equal(line!.textContent, "Copied raw input.", "exact announcement");
    handle.dispose();
  });

  it("failure outcomes keep a persistent Copy failed label and no row sentence", () => {
    for (const outcome of ["missing", "no-adapter", "failed"] as const) {
      const ctx = minimalContext();
      const handle = load(ctx).mountToolRow(item(), rowEnv(ctx));
      const copy = byText(handle.root, "Copy");
      copy.dispatch("click");
      handle.setCopyOutcome("input", outcome);
      assert.equal(copy.textContent, "Copy failed", `persistent label for ${outcome}`);
      assert.equal(copy.getAttribute("data-copy-state"), "failed", "failed state");
      assert.equal(copy.disabled, false, "retry enabled");
      assert.equal(statusLine(handle.root)?.textContent, "", "a failure is a chat message, not a row status");
      assert.ok(
        statusLine(handle.root)!.className.split(/\s+/).includes("sr-only"),
        "the status carrier is sr-only so the failure renders once, on the button",
      );
      handle.dispose();
    }
  });

  it("a hostile reason string is never rendered — only the mapped literals", () => {
    const ctx = minimalContext();
    const handle = load(ctx).mountToolRow(item(), rowEnv(ctx));
    const copy = byText(handle.root, "Copy");
    copy.dispatch("click");
    handle.setCopyOutcome("input", "<script>alert(1)</script>" as Outcome);
    assert.equal(statusLine(handle.root)?.textContent, "", "no row status for a failure");
    assert.equal(handle.root.innerHTML.includes("script"), false, "no markup injected");
    handle.dispose();
  });

  it("truncated input disables only that field's Copy with the exact title and emits nothing", () => {
    const ctx = minimalContext(); const env = rowEnv(ctx);
    const handle = load(ctx).mountToolRow(item({ rawInputTruncated: true }), env);
    const copies = findAll(handle.root, "copy-btn");
    assert.equal(copies.length, 2, "two copy buttons");
    const truncated = copies.find(c => c.getAttribute("aria-label") === "Copy raw input");
    const other = copies.find(c => c.getAttribute("aria-label") === "Copy raw output");
    assert.ok(truncated && other, "both copy buttons present");
    assert.equal(truncated!.disabled, true, "truncated disabled");
    assert.equal(truncated!.getAttribute("aria-disabled"), "true", "truncated aria-disabled");
    assert.equal(truncated!.title, "Raw input was truncated at 100 KB and cannot be copied in full.", "exact title");
    assert.equal(truncated!.getAttribute("data-copy-state"), "truncated", "truncated state");
    assert.equal(other!.disabled, false, "other field enabled");
    truncated!.dispatch("click");
    assert.deepEqual(plain(env.sent), [], "no intent from truncated copy");
    handle.dispose();
  });

  it("a streaming patch while pending keeps the button node identity and never steals focus", () => {
    const ctx = minimalContext(); const env = rowEnv(ctx);
    const handle = load(ctx).mountToolRow(item(), env);
    const copy = byText(handle.root, "Copy");
    copy.dispatch("click");
    (copy as unknown as Record<string, unknown>).__mark = true;
    const focusTarget = byText(handle.root, "Details — raw input");
    focusTarget.focus();
    const before = ctx.document.activeElement;
    handle.update(item({ html: "<p>v2</p>" }));
    const after = findAll(handle.root, "copy-btn")[0]!;
    assert.equal((after as unknown as Record<string, unknown>).__mark, true, "same button node");
    assert.equal(after.textContent, "Copy…", "pending survives patch");
    handle.setCopyOutcome("input", "copied");
    assert.equal(ctx.document.activeElement, before, "outcome does not move focus");
    handle.dispose();
  });

  it("VSIX path (no hostConfirmedCopy) keeps the immediate Copied feedback and never uses a status line", () => {
    const ctx = minimalContext();
    const handle = load(ctx).mountToolRow(item(), rowEnv(ctx, { hostConfirmedCopy: false }));
    const copy = byText(handle.root, "Copy");
    copy.dispatch("click");
    assert.equal(copy.textContent, "Copied", "immediate native feedback");
    assert.equal(statusLine(handle.root), undefined, "no status carrier on native path");
    handle.dispose();
  });

  it("host routes a keyed copy outcome only to the presented chat and known row", () => {
    const ctx = minimalContext(); const env = rowEnv(ctx);
    const host = load(ctx).createToolRowHost(env);
    host.build(item());
    assert.equal(host.copyOutcome("c1", "call_1", "input", "copied"), true, "known row patched");
    assert.equal(host.copyOutcome("c2", "call_1", "input", "copied"), false, "foreign chat ignored");
    assert.equal(host.copyOutcome("c1", "unknown", "input", "copied"), false, "unknown id ignored");
    host.disposeAll();
  });
});

describe("chatMount copy-outcome frame routing (54-03)", () => {
  interface Mounted {
    root: Element;
    update(message: unknown): void;
    document: { activeElement: Element | null };
    sent: Record<string, unknown>[];
  }

  function mountChat(): Mounted {
    const ctx = minimalContext();
    const module = loadWebviewModule(ctx.context, join(__dirname, "../src/webview/chatMount.js"));
    const mount = module.mountChatView as (options: {
      root: HTMLElement;
      bridge: { post(message: Record<string, unknown>): void; subscribe(listener: (message: unknown) => void): () => void; ready(): void };
      capabilities?: Record<string, unknown>;
    }) => { update(message: unknown): void; dispose(): void };
    const sent: Record<string, unknown>[] = [];
    const view = mount({
      root: ctx.root as unknown as HTMLElement,
      bridge: {
        post: (message) => { sent.push(plain<Record<string, unknown>>(message)); },
        subscribe: () => () => undefined,
        ready: () => undefined,
      },
      capabilities: { hostConfirmedCopy: true },
    });
    view.update({ t: "view", view: "show-chat", chatId: "c1", cwd: "/ws" });
    view.update({ t: "op", chatId: "c1", rev: 1, op: { kind: "append", item: { ...item(), type: "tool" } } });
    return { root: ctx.root, update: (message) => view.update(message), document: ctx.document, sent };
  }

  it("a presented-chat outcome patches the keyed row, a foreign chat changes nothing", () => {
    const m = mountChat();
    const copy = byText(m.root, "Copy");
    copy.dispatch("click");
    const before = JSON.stringify(m.root.querySelector("[data-role='timeline']")?.children.map(c => c.className) ?? []);
    m.update({ t: "captured/copy-outcome", chatId: "c2", toolCallId: "call_1", field: "input", outcome: "copied" });
    assert.equal(byText(m.root, "Copy…").textContent, "Copy…", "foreign chat leaves pending label unchanged");
    assert.equal(JSON.stringify(m.root.querySelector("[data-role='timeline']")?.children.map(c => c.className) ?? []), before, "no DOM change");
    assert.ok(findAll(m.root, "copy-status").every(line => line.textContent === ""), "no announcement from foreign chat");
    m.update({ t: "captured/copy-outcome", chatId: "c1", toolCallId: "call_1", field: "input", outcome: "copied" });
    assert.equal(byText(m.root, "Copied").textContent, "Copied", "known row patched");
  });

  it("an unknown toolCallId outcome changes nothing and never moves focus", () => {
    const m = mountChat();
    const copy = byText(m.root, "Copy");
    copy.dispatch("click");
    const focusTarget = byText(m.root, "Details — raw input");
    focusTarget.focus();
    const before = m.document.activeElement;
    const serializedBefore = JSON.stringify(m.root.children.map(c => c.className));
    m.update({ t: "captured/copy-outcome", chatId: "c1", toolCallId: "nope", field: "input", outcome: "copied" });
    assert.equal(byText(m.root, "Copy…").textContent, "Copy…", "still pending");
    assert.equal(JSON.stringify(m.root.children.map(c => c.className)), serializedBefore, "no DOM change");
    assert.equal(m.document.activeElement, before, "no focus move");
  });
});

/** The refusal sentences now live in the catalog (4F); the row itself shows none. */
const DIFF_REASONS: Record<string, string> = {
  missing: "Captured diff unavailable. The stored diff content is missing.",
  truncated: "Captured diff unavailable. The stored diff content was truncated when it was captured.",
  stale: "Captured diff unavailable. Try Review diff again.",
  unavailable: "Captured diff unavailable. Try Review diff again.",
  "child-scope-unavailable": "Captured diff unavailable for this item.",
};

function diffItem(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return item({
    diffs: [{
      path: "src/a.ts", oldText: "old", newText: "new",
      oldTruncated: false, newTruncated: false,
      oldHtml: "old", newHtml: "new", previewHtml: "new",
      ...(overrides.diff ?? {}),
    }],
    blocks: [{ kind: "diff", index: 0 }],
  });
}

function byRole(el: Element, role: string): Element | undefined {
  const walk = (n: Element): Element | undefined => {
    if (n.dataset.role === role) return n;
    for (const c of n.children) { const hit = walk(c); if (hit) return hit; }
    return undefined;
  };
  return walk(el);
}

function viewerEl(el: Element): Element {
  const walk = (n: Element): Element | undefined => {
    if (n.dataset.role === "diff-viewer") return n;
    for (const c of n.children) { const hit = walk(c); if (hit) return hit; }
    return undefined;
  };
  const hit = walk(el);
  assert.ok(hit, "diff-viewer exists");
  return hit!;
}

function nodes(el: Element): Element[] {
  const out: Element[] = [];
  const walk = (n: Element): void => { out.push(n); for (const c of n.children) walk(c); };
  walk(el);
  return out;
}

describe("inline diff viewer (54-04)", () => {
  const READY = (oldText: string | null, newText: string): DiffState =>
    ({ state: "ready", oldText, newText, displayPath: "src/a.ts" });

  function loaded(overrides: Record<string, unknown> = {}, envOverrides: Partial<EnvShape> = {}) {
    const ctx = minimalContext();
    const env = rowEnv(ctx, { enableDiffViewer: true, ...envOverrides });
    const handle = load(ctx).mountToolRow(diffItem(overrides), env);
    return { ctx, env, handle };
  }

  it("activation creates the loading viewer once and emits only the bounded review intent", () => {
    const { env, handle } = loaded();
    const review = byText(handle.root, "Review diff");
    review.dispatch("click");
    assert.deepEqual(plain(env.sent), [{ t: "review-diff", toolCallId: "call_1", diffIndex: 0 }], "one bounded intent");
    review.dispatch("click");
    assert.equal(plain<Record<string, unknown>[]>(env.sent).length, 1, "no duplicate intent while loading");
    const viewer = viewerEl(handle.root);
    assert.equal(viewer.dataset.state, "loading", "loading state");
    assert.equal(viewer.getAttribute("role"), "group", "group role");
    assert.equal(viewer.getAttribute("aria-label"), "Captured diff for a.ts", "basename label");
    assert.equal(byRole(handle.root, "diff-status")?.textContent, "Loading captured diff…", "loading status");
    assert.equal(byRole(handle.root, "diff-side-old")?.hidden, true, "old side hidden");
    assert.equal(byRole(handle.root, "diff-side-new")?.hidden, true, "new side hidden");
    handle.dispose();
  });

  it("ready fills exactly one text node per side and announces once", () => {
    const { handle } = loaded();
    byText(handle.root, "Review diff").dispatch("click");
    handle.setDiffState(0, READY("old text", "new text"));
    const viewer = viewerEl(handle.root);
    assert.equal(viewer.dataset.state, "ready", "ready state");
    assert.equal(byRole(handle.root, "diff-status")?.textContent, "Captured diff shown. Content is from the time of the tool call.", "one announcement");
    const old = byRole(handle.root, "diff-side-old")!;
    const fresh = byRole(handle.root, "diff-side-new")!;
    assert.equal(old.hidden, false, "old visible");
    assert.equal(fresh.hidden, false, "new visible");
    const oldBody = findAll(old, "diff-side-body")[0]!;
    const newBody = findAll(fresh, "diff-side-body")[0]!;
    assert.equal(oldBody.tag, "pre", "pre body");
    assert.equal(oldBody.children.length, 0, "no child nodes in old body");
    assert.equal(oldBody.textContent, "old text", "old text");
    assert.equal(newBody.children.length, 0, "no child nodes in new body");
    assert.equal(newBody.textContent, "new text", "new text");
    handle.dispose();
  });

  it("new file keeps the old side hidden with no old body text", () => {
    const { handle } = loaded();
    byText(handle.root, "Review diff").dispatch("click");
    handle.setDiffState(0, READY(null, "created"));
    const old = byRole(handle.root, "diff-side-old")!;
    assert.equal(old.hidden, true, "old stays hidden");
    assert.equal(findAll(old, "diff-side-body")[0]!.textContent, "", "no old text");
    assert.equal(findAll(byRole(handle.root, "diff-side-new")!, "diff-side-body")[0]!.textContent, "created", "new shown");
    handle.dispose();
  });

  it("every reason keeps its catalog sentence out of the row, hides both sides and clears captured text", () => {
    for (const [reason, sentence] of Object.entries(DIFF_REASONS)) {
      const { handle } = loaded();
      byText(handle.root, "Review diff").dispatch("click");
      handle.setDiffState(0, { state: "ready", oldText: "secret-old", newText: "secret-new" });
      handle.setDiffState(0, { state: "refused", reason });
      const viewer = viewerEl(handle.root);
      assert.equal(viewer.dataset.state, "refused", `refused for ${reason}`);
      assert.equal(messageText("captured.refused", { reason: reason as never }), sentence, `catalog sentence for ${reason}`);
      assert.equal(byRole(handle.root, "diff-status")?.textContent, "", `no second copy in the row for ${reason}`);
      assert.equal(byRole(handle.root, "diff-side-old")?.hidden, true, "old hidden");
      assert.equal(byRole(handle.root, "diff-side-new")?.hidden, true, "new hidden");
      assert.equal(viewer.textContent.includes("secret"), false, "no captured text remains");
      assert.equal(byText(handle.root, "Review diff").disabled, false, "retry stays enabled");
      handle.dispose();
    }
  });

  it("truncated or missing diff disables the existing button, creates no viewer and emits nothing", () => {
    for (const diff of [{ oldTruncated: true }, { newTruncated: true }, { newText: null }]) {
      const { env, handle } = loaded({ diff });
      const review = byText(handle.root, "Review diff — unavailable (content missing or truncated)");
      assert.equal(review.disabled, true, "disabled");
      assert.equal(review.getAttribute("aria-disabled"), "true", "aria-disabled");
      assert.equal(review.title, "The captured diff content is missing or truncated", "existing title");
      review.dispatch("click");
      assert.deepEqual(plain(env.sent), [], "no intent");
      assert.equal(nodes(handle.root).some(n => n.dataset.role === "diff-viewer"), false, "no viewer");
      handle.dispose();
    }
  });

  it("hostile bodies and captured path are inert literal text", () => {
    const { handle } = loaded();
    byText(handle.root, "Review diff").dispatch("click");
    const hostile = '<script>alert(1)</script><svg onload="alert(2)"><iframe src="https://example.invalid"></iframe>';
    handle.setDiffState(0, READY(hostile, `${hostile} src/a.ts`));
    const bodies = nodes(handle.root).filter(n => n.className.split(/\s+/).includes("diff-side-body"));
    assert.equal(bodies.length, 2, "two bodies");
    assert.equal(bodies[0].children.length, 0, "no parsed nodes in old");
    assert.equal(bodies[1].children.length, 0, "no parsed nodes in new");
    assert.equal(bodies[0].textContent, hostile, "literal old text");
    const activeInBodies = bodies.some(body =>
      nodes(body).some(n => ["script", "svg", "iframe", "object", "embed"].includes(n.tag)));
    assert.equal(activeInBodies, false, "no active elements in the captured bodies");
    const viewer = viewerEl(handle.root);
    assert.equal(viewer.getAttribute("aria-label"), "Captured diff for a.ts", "path label is basename only");
    const attrs = nodes(handle.root).map(n => Object.entries(n.attrs).map(([k, v]) => `${k}=${v}`).join(",")).join("|");
    assert.equal(attrs.includes("example.invalid"), false, "no href/src from captured text");
    handle.dispose();
  });

  it("a streaming patch and a later answer preserve button identity, focus and viewer node", () => {
    const { ctx, env, handle } = loaded();
    const review = byText(handle.root, "Review diff");
    review.dispatch("click");
    (review as unknown as Record<string, unknown>).__mark = true;
    review.focus();
    const before = ctx.document.activeElement;
    const viewer = viewerEl(handle.root);
    (viewer as unknown as Record<string, unknown>).__mark = true;
    handle.update(diffItem({ html: "<p>v2</p>" }));
    const after = byText(handle.root, "Review diff");
    assert.equal((after as unknown as Record<string, unknown>).__mark, true, "same review button");
    assert.equal(ctx.document.activeElement, before, "focus preserved");
    assert.equal((viewerEl(handle.root) as unknown as Record<string, unknown>).__mark, true, "same viewer node");
    handle.setDiffState(0, READY("old 1", "new 1"));
    handle.setDiffState(0, READY("old 2", "new 2"));
    assert.equal((viewerEl(handle.root) as unknown as Record<string, unknown>).__mark, true, "answer patches in place");
    const bodies = nodes(handle.root).filter(n => n.className.split(/\s+/).includes("diff-side-body"));
    assert.deepEqual(bodies.map(b => b.textContent), ["old 2", "new 2"], "latest answer replaces text");
    assert.deepEqual(plain<Record<string, unknown>[]>(env.sent).length, 1, "no re-request on patch");
    handle.dispose();
  });

  it("viewer adds no tab stop, focus call, Escape entry or preference write", () => {
    const { handle } = loaded();
    byText(handle.root, "Review diff").dispatch("click");
    handle.setDiffState(0, READY("old", "new"));
    assert.equal(nodes(handle.root).some(n => n.attrs.tabindex !== undefined), false, "no tabindex");
    assert.equal(nodes(handle.root).some(n => n.className.split(/\s+/).includes("escape")), false, "no escape UI");
    assert.equal(byRole(handle.root, "diff-viewer")!.tag, "div", "group not a dialog");
    handle.dispose();
  });

  it("host routes a keyed diff state only to the presented chat and known row/index", () => {
    const ctx = minimalContext();
    const env = rowEnv(ctx, { enableDiffViewer: true });
    const host = load(ctx).createToolRowHost(env);
    host.build(diffItem());
    const state: DiffState = READY("old", "new");
    assert.equal(host.diffOutcome("c2", "call_1", 0, state), false, "foreign chat ignored");
    assert.equal(host.diffOutcome("c1", "unknown", 0, state), false, "unknown call ignored");
    assert.equal(host.diffOutcome("c1", "call_1", 1, state), false, "unknown diff index ignored");
    assert.equal(host.diffOutcome("c1", "call_1", 0, state), true, "known row patched");
    host.disposeAll();
  });
});

describe("refused Review diff retry (54-10)", () => {
  function loaded(envOverrides: Partial<EnvShape> = {}) {
    const ctx = minimalContext();
    const env = rowEnv(ctx, { enableDiffViewer: true, ...envOverrides });
    const handle = load(ctx).mountToolRow(diffItem(), env);
    return { ctx, env, handle };
  }

  it("a refusal is retryable: the second activation re-emits and re-renders loading in place", () => {
    const { env, handle } = loaded();
    const review = byText(handle.root, "Review diff");
    review.dispatch("click");
    handle.setDiffState(0, { state: "refused", reason: "stale" });
    assert.equal(viewerEl(handle.root).dataset.state, "refused", "refused state");
    assert.equal(byRole(handle.root, "diff-status")?.textContent, "", "the bar carries the retry sentence");
    const viewer = viewerEl(handle.root);
    (viewer as unknown as Record<string, unknown>).__mark = true;
    review.dispatch("click");
    assert.equal(plain<Record<string, unknown>[]>(env.sent).length, 2, "the second activation emits a fresh intent");
    assert.deepEqual(plain<Record<string, unknown>[]>(env.sent)[1], { t: "review-diff", toolCallId: "call_1", diffIndex: 0 }, "bounded intent only");
    assert.equal((viewerEl(handle.root) as unknown as Record<string, unknown>).__mark, true, "same viewer node");
    assert.equal(viewerEl(handle.root).dataset.state, "loading", "loading again in place");
    assert.equal(byRole(handle.root, "diff-status")?.textContent, "Loading captured diff…", "loading status");
    assert.equal(byText(handle.root, "Review diff"), review, "same review button");
    handle.dispose();
  });

  it("an activation while loading or ready emits nothing", () => {
    const { env, handle } = loaded();
    const review = byText(handle.root, "Review diff");
    review.dispatch("click");
    review.dispatch("click");
    assert.equal(plain<Record<string, unknown>[]>(env.sent).length, 1, "no duplicate while loading");
    handle.setDiffState(0, { state: "ready", oldText: "old", newText: "new" });
    review.dispatch("click");
    assert.equal(plain<Record<string, unknown>[]>(env.sent).length, 1, "no duplicate while ready");
    assert.equal(viewerEl(handle.root).dataset.state, "ready", "ready state untouched");
    handle.dispose();
  });

  it("a streaming patch after a refused-then-retried activation keeps the focused button and viewer", () => {
    const { ctx, handle } = loaded();
    const review = byText(handle.root, "Review diff");
    review.focus();
    review.dispatch("click");
    handle.setDiffState(0, { state: "refused", reason: "stale" });
    const before = ctx.document.activeElement;
    const viewer = viewerEl(handle.root);
    (viewer as unknown as Record<string, unknown>).__mark = true;
    review.dispatch("click");
    handle.update(diffItem({ html: "<p>v2</p>" }));
    assert.equal(byText(handle.root, "Review diff"), review, "same review button node");
    assert.equal(ctx.document.activeElement, before, "focus untouched");
    assert.equal((viewerEl(handle.root) as unknown as Record<string, unknown>).__mark, true, "same viewer node");
    handle.dispose();
  });

  it("VSIX rows emit on every activation and create no viewer, state or timer", () => {
    const ctx = minimalContext();
    const env = rowEnv(ctx, { enableDiffViewer: false });
    const handle = load(ctx).mountToolRow(diffItem(), env);
    const review = byText(handle.root, "Review diff");
    review.dispatch("click");
    review.dispatch("click");
    assert.equal(plain<Record<string, unknown>[]>(env.sent).length, 2, "every activation emits");
    assert.equal(nodes(handle.root).some(n => n.dataset.role === "diff-viewer"), false, "no viewer");
    handle.setDiffState(0, { state: "ready", oldText: "old", newText: "new" });
    assert.equal(nodes(handle.root).some(n => n.dataset.role === "diff-viewer"), false, "setDiffState is a no-op");
    handle.dispose();
  });
});

describe("captured pending deadline (54-10)", () => {
  function timed(itemObj: Record<string, unknown>, envOverrides: Partial<EnvShape> = {}) {
    const ctx = minimalContext();
    const ports = manualPorts();
    // The module reads the ambient timers when it is evaluated in this sandbox.
    ctx.context.setTimeout = (run: () => void, ms: number) => ports.timer.schedule(ms, run);
    ctx.context.clearTimeout = (handle: unknown) => ports.timer.cancel(handle as object);
    const env = rowEnv(ctx, envOverrides);
    const mod = load(ctx);
    const handle = mod.mountToolRow(itemObj, env);
    return { ctx, ports, env, handle, mod, deadline: mod.CAPTURED_PENDING_DEADLINE_MS };
  }

  it("a Copy with no host frame lands on Copy failed after one deadline", () => {
    const { ports, handle, deadline } = timed(item());
    const copy = byText(handle.root, "Copy");
    copy.dispatch("click");
    assert.equal(copy.textContent, "Copy…", "pending before the deadline");
    assert.deepEqual(ports.scheduled, [deadline], "exactly one deadline armed");
    ports.advance(deadline);
    assert.equal(copy.textContent, "Copy failed", "fixed failure label");
    assert.equal(copy.getAttribute("data-copy-state"), "failed", "failed state");
    assert.equal(copy.disabled, false, "retry enabled");
    assert.equal(statusLine(handle.root)?.textContent, "Copy failed", "no host message exists for a timeout, so the row announces it");
    assert.equal(nodes(handle.root).some(n => n.textContent === "Copied"), false, "never optimistic Copied");
    assert.deepEqual(ports.scheduled, [], "the deadline consumed itself");
    handle.dispose();
  });

  it("a copied outcome before the deadline cancels it, and a late copied replaces the failure", () => {
    const early = timed(item());
    const copy = byText(early.handle.root, "Copy");
    copy.dispatch("click");
    early.handle.setCopyOutcome("input", "copied");
    assert.equal(copy.textContent, "Copied", "host frame wins before the deadline");
    early.ports.advance(early.deadline);
    assert.equal(copy.getAttribute("data-copy-state"), "idle", "no deadline failure after an early outcome");
    assert.equal(statusLine(early.handle.root)?.textContent, "", "no failure sentence");
    early.handle.dispose();

    const late = timed(item());
    const retry = byText(late.handle.root, "Copy");
    retry.dispatch("click");
    late.ports.advance(late.deadline);
    assert.equal(retry.textContent, "Copy failed", "deadline lands first");
    late.handle.setCopyOutcome("input", "copied");
    assert.equal(retry.textContent, "Copied", "a late host frame still wins");
    assert.equal(statusLine(late.handle.root)?.textContent, "Copied raw input.", "late confirmation announces");
    late.handle.dispose();
  });

  it("the deadline never arms on the VSIX path or for a truncated field", () => {
    const vsix = timed(item(), { hostConfirmedCopy: false });
    byText(vsix.handle.root, "Copy").dispatch("click");
    assert.equal(vsix.ports.scheduled.includes(vsix.deadline), false, "no deadline on the VSIX path");
    vsix.handle.dispose();

    const truncated = timed(item({ rawInputTruncated: true }));
    const copy = findAll(truncated.handle.root, "copy-btn").find(c => c.getAttribute("aria-label") === "Copy raw input")!;
    copy.dispatch("click");
    assert.deepEqual(truncated.ports.scheduled, [], "no click means no deadline");
    truncated.handle.dispose();
  });

  it("a Review stuck in loading lands on the unavailable refusal, retries, and no host loading frame extends it", () => {
    const { ports, env, handle, deadline } = timed(diffItem(), { enableDiffViewer: true });
    const review = byText(handle.root, "Review diff");
    review.dispatch("click");
    assert.deepEqual(ports.scheduled, [deadline], "one deadline from the click");
    ports.advance(deadline - 1);
    handle.setDiffState(0, { state: "loading" });
    assert.deepEqual(ports.scheduled, [1], "a host loading frame does not re-arm");
    ports.advance(1);
    assert.equal(viewerEl(handle.root).dataset.state, "refused", "deadline refusal");
    assert.equal(byRole(handle.root, "diff-status")?.textContent, "Captured diff unavailable. Try Review diff again.", "a timeout has no host message, so the row says it");
    assert.equal(nodes(handle.root).some(n => n.textContent === "Loading captured diff…"), false, "never stranded loading");
    review.dispatch("click");
    assert.equal(plain<Record<string, unknown>[]>(env.sent).length, 2, "the refusal is retryable");
    assert.equal(viewerEl(handle.root).dataset.state, "loading", "retry returns to loading");
    ports.advance(deadline);
    assert.equal(viewerEl(handle.root).dataset.state, "refused", "the retry has its own deadline");
    handle.setDiffState(0, { state: "ready", oldText: "old", newText: "new" });
    assert.equal(viewerEl(handle.root).dataset.state, "ready", "a late ready replaces the refusal");
    assert.equal(byRole(handle.root, "diff-status")?.textContent, "Captured diff shown. Content is from the time of the tool call.", "ready announcement");
    handle.dispose();
  });

  it("a synchronous outcome fired inside emit survives (state is written first)", () => {
    const ctx = minimalContext();
    const ports = manualPorts();
    ctx.context.setTimeout = (run: () => void, ms: number) => ports.timer.schedule(ms, run);
    ctx.context.clearTimeout = (handle: unknown) => ports.timer.cancel(handle as object);
    let handle: RowHandleShape | undefined;
    const env = rowEnv(ctx, {
      emit() { handle!.setCopyOutcome("input", "failed"); },
    });
    handle = load(ctx).mountToolRow(item(), env);
    const copy = byText(handle.root, "Copy");
    copy.dispatch("click");
    assert.equal(copy.textContent, "Copy failed", "the synchronous failure is not overwritten by pending");
    assert.equal(copy.getAttribute("data-copy-state"), "failed", "failed state");
    assert.deepEqual(ports.scheduled, [], "the deadline armed before emit is cleared by the outcome");
    handle.dispose();

    const dctx = minimalContext();
    const dports = manualPorts();
    dctx.context.setTimeout = (run: () => void, ms: number) => dports.timer.schedule(ms, run);
    dctx.context.clearTimeout = (h: unknown) => dports.timer.cancel(h as object);
    let dhandle: RowHandleShape | undefined;
    const denv = rowEnv(dctx, {
      enableDiffViewer: true,
      emit() { dhandle!.setDiffState(0, { state: "refused", reason: "stale" }); },
    });
    dhandle = load(dctx).mountToolRow(diffItem(), denv);
    byText(dhandle.root, "Review diff").dispatch("click");
    assert.equal(viewerEl(dhandle.root).dataset.state, "refused", "the synchronous refusal is not overwritten by loading");
    assert.deepEqual(dports.scheduled, [], "no deadline survives a synchronous refusal");
    dhandle.dispose();
  });

  it("dispose leaves no scheduled timer", () => {
    const copyCase = timed(item());
    byText(copyCase.handle.root, "Copy").dispatch("click");
    assert.deepEqual(copyCase.ports.scheduled, [copyCase.deadline], "copy deadline armed");
    copyCase.handle.dispose();
    assert.deepEqual(copyCase.ports.scheduled, [], "copy dispose clears it");

    const diffCase = timed(diffItem(), { enableDiffViewer: true });
    byText(diffCase.handle.root, "Review diff").dispatch("click");
    assert.deepEqual(diffCase.ports.scheduled, [diffCase.deadline], "review deadline armed");
    diffCase.handle.dispose();
    assert.deepEqual(diffCase.ports.scheduled, [], "diff dispose clears it");
  });

  it("a cleared truncation flag removes the cannot-be-copied title", () => {
    const ctx = minimalContext();
    const handle = load(ctx).mountToolRow(item({ rawInputTruncated: true }), rowEnv(ctx));
    const input = findAll(handle.root, "copy-btn").find(c => c.getAttribute("aria-label") === "Copy raw input")!;
    assert.equal(input.title, "Raw input was truncated at 100 KB and cannot be copied in full.", "title while truncated");
    handle.update(item({ rawInputTruncated: false }));
    assert.equal(input.title, "", "title property cleared");
    assert.equal(input.hasAttribute("title"), false, "no stale title attribute");
    assert.equal(input.disabled, false, "the field becomes copyable");
    handle.dispose();
  });
});

describe("chatMount captured-body frame routing (54-04)", () => {
  interface Mounted {
    root: Element;
    update(message: unknown): void;
    sent: Record<string, unknown>[];
    store: { size: number; arm(token: string, entry: { kind: "diff"; chatId: string; toolCallId: string; diffIndex: number }): void };
    dispose(): void;
  }

  function mountChat(): Mounted {
    const ctx = minimalContext();
    const pendingModule = loadWebviewModule(ctx.context, join(__dirname, "../src/webview/capturedPending.js")) as {
      PendingCapturedBodies: new () => Mounted["store"];
    };
    const store = new pendingModule.PendingCapturedBodies();
    const module = loadWebviewModule(ctx.context, join(__dirname, "../src/webview/chatMount.js"));
    const mount = module.mountChatView as (options: {
      root: HTMLElement;
      bridge: { post(message: Record<string, unknown>): void; subscribe(listener: (message: unknown) => void): () => void; ready(): void };
      capabilities?: Record<string, unknown>;
      pendingBodies?: Mounted["store"];
    }) => { update(message: unknown): void; dispose(): void };
    const sent: Record<string, unknown>[] = [];
    const view = mount({
      root: ctx.root as unknown as HTMLElement,
      bridge: {
        post: (message) => { sent.push(plain<Record<string, unknown>>(message)); },
        subscribe: () => () => undefined,
        ready: () => undefined,
      },
      capabilities: { hostConfirmedCopy: true, enableDiffViewer: true },
      pendingBodies: store,
    });
    view.update({ t: "view", view: "show-chat", chatId: "c1", cwd: "/ws" });
    view.update({ t: "op", chatId: "c1", rev: 1, op: { kind: "append", item: { ...diffItem(), type: "tool" } } });
    return { root: ctx.root, update: (message) => view.update(message), sent, store, dispose: () => view.dispose() };
  }

  function answer(chatId = "c1", toolCallId = "call_1", diffIndex = 0): Record<string, unknown> {
    return { t: "captured/answer", projectId: "p1", chatId, toolCallId, token: "tok_1",
      kind: "diff", diffIndex, available: true, truncated: false, displayPath: "src/a.ts" };
  }

  function body(oldText: string | null, newText: string, token = "tok_1"): Record<string, unknown> {
    return { t: "captured/body", token, kind: "diff", oldText, newText };
  }

  function sideBodies(root: Element): (string | null)[] {
    return nodes(root).filter(n => n.className.split(/\s+/).includes("diff-side-body")).map(b => b.textContent);
  }

  it("a presented-chat answer loads the keyed viewer and requests only the opaque handle", () => {
    const m = mountChat();
    const review = byText(m.root, "Review diff");
    review.dispatch("click");
    m.update(answer());
    const viewer = viewerEl(m.root);
    assert.equal(viewer.dataset.state, "loading", "loading after answer");
    assert.deepEqual(plain<Record<string, unknown>[]>(m.sent).filter(x => x.command === "captured/resolve").length, 1, "one resolve");
    const resolve = plain<Record<string, unknown>[]>(m.sent).find(x => x.command === "captured/resolve")!;
    assert.deepEqual(Object.keys(resolve).sort(), ["chatId", "command", "diffIndex", "token", "toolCallId"], "bounded ids and opaque token only");
    assert.equal(resolve.token, "tok_1", "opaque token");
    m.update(body("captured old", "captured new"));
    const bodies = nodes(m.root).filter(n => n.className.split(/\s+/).includes("diff-side-body"));
    assert.deepEqual(bodies.map(b => b.textContent), ["captured old", "captured new"], "both sides get only their captured text");
    assert.equal(bodies[0].children.length, 0, "body is a literal text node");
    assert.equal(viewerEl(m.root).dataset.state, "ready", "combined body completes the viewer");
  });

  it("renders a separator inside the old side on the old side only", () => {
    const m = mountChat();
    byText(m.root, "Review diff").dispatch("click");
    m.update(answer());
    m.update(body("line A\n---\nOLD-SECRET", "NEW-VALUE"));
    assert.deepEqual(sideBodies(m.root), ["line A\n---\nOLD-SECRET", "NEW-VALUE"], "each side keeps only its own characters");
    assert.equal(viewerEl(m.root).dataset.state, "ready");
  });

  it("renders a separator inside the new side on the new side only", () => {
    const m = mountChat();
    byText(m.root, "Review diff").dispatch("click");
    m.update(answer());
    m.update(body("OLD", "NEW\n---\nVALUE"));
    assert.deepEqual(sideBodies(m.root), ["OLD", "NEW\n---\nVALUE"], "the old side never borrows new-side text");
  });

  it("shows an empty old side but hides a null old side", () => {
    for (const [oldText, hidden] of [["", false], [null, true]] as const) {
      const m = mountChat();
      byText(m.root, "Review diff").dispatch("click");
      m.update(answer());
      m.update(body(oldText, "created"));
      assert.deepEqual(sideBodies(m.root), [oldText ?? "", "created"]);
      assert.equal(viewerEl(m.root).dataset.state, "ready");
      const oldSide = nodes(m.root).find(n => n.dataset.role === "diff-side-old")!;
      assert.equal(oldSide.hidden, hidden, `old side hidden=${hidden} for oldText=${JSON.stringify(oldText)}`);
    }
  });

  it("ignores a body frame whose kind does not match the pending entry", () => {
    const m = mountChat();
    byText(m.root, "Review diff").dispatch("click");
    m.update(answer());
    const serialized = JSON.stringify(nodes(m.root).map(n => ({ cls: n.className, state: n.dataset.state, text: n.textContent })));
    m.update({ t: "captured/body", token: "tok_1", kind: "raw", text: "not a diff" });
    assert.equal(JSON.stringify(nodes(m.root).map(n => ({ cls: n.className, state: n.dataset.state, text: n.textContent }))), serialized, "no DOM change");
    m.update(body("late old", "late new"));
    assert.deepEqual(sideBodies(m.root), ["late old", "late new"], "the token is still pending after a kind mismatch");
  });

  it("a refusal keeps the row state with no body text and no resolve command", () => {
    const m = mountChat();
    byText(m.root, "Review diff").dispatch("click");
    m.update({ t: "captured/refused", projectId: "p1", chatId: "c1", toolCallId: "call_1", kind: "diff", diffIndex: 0, reason: "child-scope-unavailable" });
    assert.equal(viewerEl(m.root).dataset.state, "refused", "refused state");
    assert.equal(byRole(m.root, "diff-status")?.textContent, "", "the bar carries the sentence");
    assert.equal(viewerEl(m.root).textContent.includes("captured"), false, "no body text");
    assert.equal(plain<Record<string, unknown>[]>(m.sent).some(x => x.command === "captured/resolve"), false, "no resolve after refusal");
  });

  it("foreign chats, unknown calls and unknown indices change nothing", () => {
    const m = mountChat();
    byText(m.root, "Review diff").dispatch("click");
    const serialized = JSON.stringify(nodes(m.root).map(n => ({ cls: n.className, state: n.dataset.state, text: n.textContent })));
    m.update(answer("c2"));
    m.update(answer("c1", "other"));
    m.update({ ...answer("c1"), diffIndex: 4 });
    m.update({ t: "captured/refused", projectId: "p1", chatId: "c2", toolCallId: "call_1", kind: "diff", diffIndex: 0, reason: "missing" });
    assert.equal(JSON.stringify(nodes(m.root).map(n => ({ cls: n.className, state: n.dataset.state, text: n.textContent }))), serialized, "no DOM change");
    assert.equal(plain<Record<string, unknown>[]>(m.sent).filter(x => x.command === "captured/resolve").length, 0, "no resolve command");
  });

  it("frames change no focus and no disclosures and never interpolate body text into attributes", () => {
    const ctx = minimalContext();
    const module = loadWebviewModule(ctx.context, join(__dirname, "../src/webview/chatMount.js"));
    const mount = module.mountChatView as (options: {
      root: HTMLElement;
      bridge: { post(message: Record<string, unknown>): void; subscribe(listener: (message: unknown) => void): () => void; ready(): void };
      capabilities?: Record<string, unknown>;
    }) => { update(message: unknown): void; dispose(): void };
    const view = mount({ root: ctx.root as unknown as HTMLElement,
      bridge: { post: () => undefined, subscribe: () => () => undefined, ready: () => undefined },
      capabilities: { enableDiffViewer: true } });
    view.update({ t: "view", view: "show-chat", chatId: "c1", cwd: "/ws" });
    view.update({ t: "op", chatId: "c1", rev: 1, op: { kind: "append", item: { ...diffItem(), type: "tool" } } });
    const review = byText(ctx.root, "Review diff");
    review.dispatch("click");
    review.focus();
    const before = ctx.document.activeElement;
    const disclosureBefore = JSON.stringify(nodes(ctx.root).filter(n => n.className.split(/\s+/).includes("toggle")).map(n => n.getAttribute("aria-expanded")));
    view.update(answer());
    view.update(body('<svg onload="x">', ""));
    assert.equal(ctx.document.activeElement, before, "no focus change");
    assert.equal(JSON.stringify(nodes(ctx.root).filter(n => n.className.split(/\s+/).includes("toggle")).map(n => n.getAttribute("aria-expanded"))), disclosureBefore, "no disclosure change");
    const attrs = nodes(ctx.root).map(n => Object.entries(n.attrs).map(([k, v]) => `${k}=${v}`).join(",")).join("|");
    assert.equal(attrs.includes("onload"), false, "body never becomes an attribute");
    const bodies = nodes(ctx.root).filter(n => n.className.split(/\s+/).includes("diff-side-body"));
    assert.ok(bodies.length > 0, "captured bodies rendered");
    assert.equal(bodies.some(n => n.children.length > 0), false, "body stays inert");
  });

  function childView(): Record<string, unknown> {
    return {
      t: "view", view: "show-child", chatId: "c1", childId: "child", cwd: "/ws", draft: null,
      designation: "Subagent · Researcher",
      breadcrumb: [{ label: "Root", chatId: "c1" }],
      pinnedNotice: "Assigned by Root.",
      cancelPermitted: true,
      cancelPending: false,
      historical: false,
      usage: null,
      usageHistorical: false,
      dirs: {},
    };
  }

  // 54-08 (WR-03): each row observes the outcome only a missing prune could
  // produce — a stale entry that renders, or a non-zero store count.
  it("a refusal drops the armed token so the body cannot render", () => {
    const m = mountChat();
    byText(m.root, "Review diff").dispatch("click");
    m.update(answer());
    assert.equal(m.store.size, 1, "the answer armed one token");
    m.update({ t: "captured/refused", projectId: "p1", chatId: "c1", toolCallId: "call_1", kind: "diff", diffIndex: 0, reason: "stale" });
    assert.equal(m.store.size, 0, "the refusal dropped the armed token");
    m.update(body("stale old", "stale new"));
    assert.equal(viewerEl(m.root).dataset.state, "refused", "the stale body never completes the viewer");
    assert.equal(viewerEl(m.root).textContent.includes("stale old"), false, "no captured text appears");
  });

  it("a chat switch clears the armed token before the next render", () => {
    const m = mountChat();
    byText(m.root, "Review diff").dispatch("click");
    m.update(answer());
    m.update({ t: "view", view: "show-chat", chatId: "c2", cwd: "/ws" });
    assert.equal(m.store.size, 0, "the view render cleared the store");
    m.update({ t: "view", view: "show-chat", chatId: "c1", cwd: "/ws" });
    m.update({ t: "op", chatId: "c1", rev: 2, op: { kind: "append", item: { ...diffItem(), type: "tool" } } });
    byText(m.root, "Review diff").dispatch("click");
    const viewer = viewerEl(m.root);
    assert.equal(viewer.dataset.state, "loading");
    m.update(body("stale old", "stale new"));
    assert.equal(viewerEl(m.root).dataset.state, "loading", "the stale token cannot complete the new viewer");
    assert.equal(viewerEl(m.root).textContent.includes("stale old"), false, "no captured text appears");
  });

  it("a child view render prunes the armed token", () => {
    const m = mountChat();
    byText(m.root, "Review diff").dispatch("click");
    m.update(answer());
    assert.equal(m.store.size, 1, "the answer armed one token");
    m.update(childView());
    assert.equal(m.store.size, 0, "the child view cleared the store");
    m.update({ t: "view", view: "show-chat", chatId: "c1", cwd: "/ws" });
    m.update({ t: "op", chatId: "c1", rev: 2, op: { kind: "append", item: { ...diffItem(), type: "tool" } } });
    const before = JSON.stringify(nodes(m.root).map(n => ({ cls: n.className, state: n.dataset.state, text: n.textContent })));
    m.update(body("stale old", "stale new"));
    assert.equal(JSON.stringify(nodes(m.root).map(n => ({ cls: n.className, state: n.dataset.state, text: n.textContent }))), before, "no DOM change");
  });

  it("dispose clears the armed token", () => {
    const m = mountChat();
    byText(m.root, "Review diff").dispatch("click");
    m.update(answer());
    assert.equal(m.store.size, 1, "the answer armed one token");
    m.dispose();
    assert.equal(m.store.size, 0, "dispose cleared the store");
  });

  it("the 32-entry cap evicts the eldest token while the newest still completes", () => {
    const m = mountChat();
    byText(m.root, "Review diff").dispatch("click");
    for (let i = 0; i <= 32; i++) {
      m.store.arm(`tok_${i}`, { kind: "diff", chatId: "c1", toolCallId: "call_1", diffIndex: 0 });
    }
    assert.equal(m.store.size, 32, "the store is at its cap");
    m.update(body("evicted old", "evicted new", "tok_0"));
    assert.equal(viewerEl(m.root).dataset.state, "loading", "the evicted token changes nothing");
    m.update(body("newest old", "newest new", "tok_32"));
    assert.deepEqual(sideBodies(m.root), ["newest old", "newest new"], "the newest token still renders both sides");
    assert.equal(viewerEl(m.root).dataset.state, "ready");
  });

  it("a refused diff re-requests on the second activation and completes with the new handle", () => {
    const m = mountChat();
    const review = byText(m.root, "Review diff");
    review.dispatch("click");
    m.update({ t: "captured/refused", projectId: "p1", chatId: "c1", toolCallId: "call_1", kind: "diff", diffIndex: 0, reason: "stale" });
    assert.equal(viewerEl(m.root).dataset.state, "refused", "refused state");
    assert.equal(byRole(m.root, "diff-status")?.textContent, "", "the bar carries the retry sentence");
    review.dispatch("click");
    assert.equal(viewerEl(m.root).dataset.state, "loading", "the same viewer returns to loading");
    const commands = plain<Record<string, unknown>[]>(m.sent).filter((x) => x.command === "tool/review-diff");
    assert.equal(commands.length, 2, "exactly two review-diff commands");
    for (const cmd of commands) {
      assert.deepEqual(Object.keys(cmd).sort(), ["chatId", "command", "diffIndex", "toolCallId"], "bounded ids only");
    }
    m.update({ ...answer(), token: "tok_2" });
    m.update(body("second old", "second new", "tok_2"));
    assert.equal(viewerEl(m.root).dataset.state, "ready", "the new handle completes the viewer");
    assert.deepEqual(sideBodies(m.root), ["second old", "second new"], "captured text of the second handle");
    assert.equal(plain<Record<string, unknown>[]>(m.sent).filter((x) => x.command === "tool/review-diff").length, 2, "retry emits no extra intent");
  });
});

// 54-07 (WR-01): the browser page owns the clipboard; the host owns the body
// and the only renderer-facing outcome.
describe("chatMount captured copy round trip (54-07)", () => {
  type CopyBridge = (text: string) => Promise<"copied" | "copy-failed">;

  interface Mounted {
    root: Element;
    update(message: unknown): void;
    dispose(): void;
    sent: Record<string, unknown>[];
    copied: string[];
    store: { size: number };
  }

  function mountChat(options: { copyText?: CopyBridge } = {}): Mounted {
    const ctx = minimalContext();
    const pendingModule = loadWebviewModule(ctx.context, join(__dirname, "../src/webview/capturedPending.js")) as {
      PendingCapturedBodies: new () => Mounted["store"];
    };
    const store = new pendingModule.PendingCapturedBodies();
    const module = loadWebviewModule(ctx.context, join(__dirname, "../src/webview/chatMount.js"));
    const mount = module.mountChatView as (options: {
      root: HTMLElement;
      bridge: { post(message: Record<string, unknown>): void; subscribe(listener: (message: unknown) => void): () => void; ready(): void };
      capabilities?: Record<string, unknown>;
      pendingBodies?: Mounted["store"];
    }) => { update(message: unknown): void; dispose(): void };
    const sent: Record<string, unknown>[] = [];
    const copied: string[] = [];
    const bridge = options.copyText;
    const view = mount({
      root: ctx.root as unknown as HTMLElement,
      bridge: {
        post: (message) => { sent.push(plain<Record<string, unknown>>(message)); },
        subscribe: () => () => undefined,
        ready: () => undefined,
      },
      capabilities: {
        hostConfirmedCopy: true,
        ...(bridge === undefined ? {} : { copyText: (text: string) => { copied.push(text); return bridge(text); } }),
      },
      pendingBodies: store,
    });
    view.update({ t: "view", view: "show-chat", chatId: "c1", cwd: "/ws" });
    view.update({ t: "op", chatId: "c1", rev: 1, op: { kind: "append", item: { ...item(), type: "tool" } } });
    return { root: ctx.root, update: (message) => view.update(message), dispose: () => view.dispose(), sent, copied, store };
  }

  function answer(m: Mounted, overrides: Record<string, unknown> = {}): void {
    m.update({
      t: "captured/answer", projectId: "p1", chatId: "c1", toolCallId: "call_1",
      token: "tok_1", kind: "raw", field: "input", available: true, truncated: false, ...overrides,
    });
  }

  function copyTextFrame(m: Mounted, text = "host-retained input", overrides: Record<string, unknown> = {}): void {
    m.update({ t: "captured/copy-text", token: "tok_1", chatId: "c1", toolCallId: "call_1", field: "input", text, ...overrides });
  }

  function outcome(m: Mounted, value: string, overrides: Record<string, unknown> = {}): void {
    m.update({ t: "captured/copy-outcome", chatId: "c1", toolCallId: "call_1", field: "input", outcome: value, ...overrides });
  }

  const ticks = async (): Promise<void> => {
    for (let i = 0; i < 8; i++) await Promise.resolve();
  };

  function frames(m: Mounted, command: string): Record<string, unknown>[] {
    return plain<Record<string, unknown>[]>(m.sent).filter((frame) => frame.command === command);
  }

  it("a raw answer arms a pending entry and asks for the body with bounded ids only", () => {
    const m = mountChat({ copyText: async () => "copied" });
    byText(m.root, "Copy").dispatch("click");
    answer(m);
    const copy = frames(m, "captured/copy");
    assert.equal(copy.length, 1, "one copy request");
    assert.deepEqual(Object.keys(copy[0]!).sort(), ["chatId", "command", "field", "token", "toolCallId"], "bounded ids and the opaque token only");
    assert.equal(copy[0]!.token, "tok_1");
    assert.equal(m.store.size, 1, "the token is armed until its terminal frame");
    m.dispose();
  });

  it("copies the exact host text once and acks only the clipboard verdict", async () => {
    const m = mountChat({ copyText: async () => "copied" });
    byText(m.root, "Copy").dispatch("click");
    answer(m);
    copyTextFrame(m, "the exact retained body");
    await ticks();
    assert.deepEqual(m.copied, ["the exact retained body"], "the bridge receives the frame text verbatim");
    const acks = frames(m, "captured/copy-result");
    assert.equal(acks.length, 1, "one acknowledgement");
    assert.deepEqual(Object.keys(acks[0]!).sort(), ["chatId", "command", "field", "outcome", "toolCallId"], "no text, path or token returns");
    assert.equal(acks[0]!.outcome, "copied");
    assert.equal(m.store.size, 0, "the handle is one-shot");
    copyTextFrame(m, "a replay");
    await ticks();
    assert.deepEqual(m.copied, ["the exact retained body"], "a replayed frame copies nothing");
    assert.equal(frames(m, "captured/copy-result").length, 1, "and acks nothing");
    m.dispose();
  });

  it("a failed bridge write acks failed and an absent bridge acks no-adapter", async () => {
    const failed = mountChat({ copyText: async () => "copy-failed" });
    byText(failed.root, "Copy").dispatch("click");
    answer(failed);
    copyTextFrame(failed);
    await ticks();
    assert.equal(frames(failed, "captured/copy-result")[0]!.outcome, "failed");
    failed.dispose();

    const absent = mountChat();
    byText(absent.root, "Copy").dispatch("click");
    answer(absent);
    copyTextFrame(absent);
    await ticks();
    assert.deepEqual(absent.copied, [], "no bridge means no clipboard call");
    assert.equal(frames(absent, "captured/copy-result")[0]!.outcome, "no-adapter");
    absent.dispose();

    const throwing = mountChat({ copyText: () => { throw new Error("clipboard locked"); } });
    byText(throwing.root, "Copy").dispatch("click");
    answer(throwing);
    copyTextFrame(throwing);
    await ticks();
    assert.equal(frames(throwing, "captured/copy-result")[0]!.outcome, "failed", "a throwing bridge never leaves the row pending");
    assert.equal(throwing.store.size, 0, "and burns the one-shot handle");
    throwing.dispose();
  });

  it("the row claims success only after the host outcome frame, and failure re-enables the control", async () => {
    const m = mountChat({ copyText: async () => "copied" });
    byText(m.root, "Copy").dispatch("click");
    answer(m);
    copyTextFrame(m);
    await ticks();
    assert.equal(byText(m.root, "Copy…").textContent, "Copy…", "a completed clipboard write is not a success claim");
    assert.equal(nodes(m.root).some(n => n.textContent === "Copied"), false, "no optimistic Copied anywhere");
    outcome(m, "copied");
    assert.equal(byText(m.root, "Copied").textContent, "Copied", "the host frame completes the row");
    m.dispose();

    const failed = mountChat({ copyText: async () => "copy-failed" });
    byText(failed.root, "Copy").dispatch("click");
    answer(failed);
    copyTextFrame(failed);
    await ticks();
    outcome(failed, "failed");
    const retry = byText(failed.root, "Copy failed");
    assert.equal(retry.disabled, false, "a failure stays retryable");
    assert.equal(retry.hasAttribute("aria-disabled"), false, "no stale disabled attribute");
    failed.dispose();
  });

  it("foreign chats, child selections and unknown tokens copy nothing and send nothing", async () => {
    const m = mountChat({ copyText: async () => "copied" });
    byText(m.root, "Copy").dispatch("click");
    answer(m);
    copyTextFrame(m, "wrong chat", { chatId: "c2" });
    await ticks();
    assert.deepEqual(m.copied, [], "a foreign chat never reaches the clipboard");
    assert.equal(frames(m, "captured/copy-result").length, 0, "and never acks");
    assert.equal(m.store.size, 1, "the token stays armed for its own chat");
    copyTextFrame(m, "unknown token", { token: "tok_other" });
    await ticks();
    assert.deepEqual(m.copied, [], "an unarmed token never reaches the clipboard");
    assert.equal(frames(m, "captured/copy-result").length, 0);
    m.update({
      t: "view", view: "show-child", chatId: "c1", childId: "child", cwd: "/ws", draft: null,
      designation: "Subagent · Researcher", breadcrumb: [{ label: "Root", chatId: "c1" }],
      pinnedNotice: "Assigned by Root.", cancelPermitted: true, cancelPending: false,
      historical: false, usage: null, usageHistorical: false, dirs: {},
    });
    copyTextFrame(m, "child view");
    await ticks();
    assert.deepEqual(m.copied, [], "a child selection never reaches the clipboard");
    assert.equal(frames(m, "captured/copy-result").length, 0);
    m.dispose();
  });
});
