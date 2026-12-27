// 54-03 Task 1/2: the shared tool row's copy state machine is host-outcome
// driven in the browser; truncated fields refuse copy; outcomes are scoped and
// keyed. Uses the SHARED fake DOM — never a private Element stub.
import assert from "node:assert/strict";
import { join } from "node:path";
import { findAll, loadWebviewModule, minimalContext, type Element } from "./support/fakeDom.js";
import { manualPorts } from "./support/manualTimer.js";

type Ctx = ReturnType<typeof minimalContext>;
type Outcome = "copied" | "missing" | "no-adapter" | "failed";

interface RowHandleShape {
  root: Element;
  update(item: Record<string, unknown>): void;
  setCopyOutcome(field: "input" | "output", outcome: Outcome): void;
  dispose(): void;
}

interface HostShape {
  build(item: Record<string, unknown>): Element;
  update(id: string, item: Record<string, unknown>): boolean;
  copyOutcome(chatId: string, toolCallId: string, field: "input" | "output", outcome: Outcome): boolean;
  dispose(id: string): boolean;
  disposeAll(): void;
}

interface EnvShape {
  chatId(): string;
  scope(): string;
  prefs: unknown;
  emit(intent: Record<string, unknown>): void;
  hostConfirmedCopy?: boolean;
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
    host.dispose("t1");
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
});

/** The refusal sentences now live in the catalog (4F); the row itself shows none. */
function childView(): Record<string, unknown> {
  return {
    t: "view", view: "show-child", chatId: "c1", childId: "child", cwd: "/ws", draft: null,
    designation: "Subagent · Researcher", breadcrumb: [{ label: "Root", chatId: "c1" }],
    pinnedNotice: "Assigned by Root.", cancelPermitted: true, cancelPending: false,
    historical: false, usage: null, usageHistorical: false, dirs: {},
  };
}

function nodes(el: Element): Element[] {
  const out: Element[] = [];
  const walk = (n: Element): void => { out.push(n); for (const c of n.children) walk(c); };
  walk(el);
  return out;
}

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
  });

  it("dispose leaves no scheduled timer", () => {
    const copyCase = timed(item());
    byText(copyCase.handle.root, "Copy").dispatch("click");
    assert.deepEqual(copyCase.ports.scheduled, [copyCase.deadline], "copy deadline armed");
    copyCase.handle.dispose();
    assert.deepEqual(copyCase.ports.scheduled, [], "copy dispose clears it");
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
    const pendingModule = loadWebviewModule(ctx.context, join(__dirname, "../src/client/capturedPending.js")) as {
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
      token: "tok_1", field: "input", ...overrides,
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
    m.update(childView());
    copyTextFrame(m, "child view");
    await ticks();
    assert.deepEqual(m.copied, [], "a child selection never reaches the clipboard");
    assert.equal(frames(m, "captured/copy-result").length, 0);
    m.dispose();
  });

  it("a chat switch, a child view, a refusal and dispose each drop the armed token", async () => {
    const leave: [string, (m: Mounted) => void][] = [
      ["chat switch", (m) => m.update({ t: "view", view: "show-chat", chatId: "c2", cwd: "/ws" })],
      ["child view", (m) => m.update(childView())],
      ["refusal", (m) => m.update({ t: "captured/refused", projectId: "p1", chatId: "c1", toolCallId: "call_1", field: "input", reason: "stale" })],
      ["dispose", (m) => m.dispose()],
    ];
    for (const [name, act] of leave) {
      const m = mountChat({ copyText: async () => "copied" });
      byText(m.root, "Copy").dispatch("click");
      answer(m);
      assert.equal(m.store.size, 1, `${name}: the answer armed one token`);
      act(m);
      assert.equal(m.store.size, 0, `${name}: the token is gone`);
      copyTextFrame(m, "late body");
      await ticks();
      assert.deepEqual(m.copied, [], `${name}: a late body copies nothing`);
      m.dispose();
    }
  });
});
