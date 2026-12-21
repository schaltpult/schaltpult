// 10-01 Task 1 (TRACER): the §4.5 CSP-nonce security row proven end-to-end
// through BOTH bridges — the Chat webview bridge via the real panel
// controller (panelHostHarness, compiled dist-test module under a vscode
// stub) and the overview renderer bridge via the real overview provider
// (agentOverviewProvider.test.ts precedent). Every later 10-MATRIX.md row
// follows this row → test → executed-evidence wiring (D-06).

import assert from "node:assert/strict";
import { loadHostPanel } from "./support/panelHostHarness.js";
import { overviewRenderer, serializeTree } from "./support/fakeDom.js";
import { loadProviderModule } from "./support/providerModule.js";
import type { CardSummary, OverviewSnapshot } from "../src/agentOverview/contract.js";
import { noopLog } from "../src/util/log.js";

// --- Overview provider loading (agentOverviewProvider.test.ts pattern) --------

type ProviderModule = {
  createOverviewProvider: (deps: Record<string, unknown>) => {
    provider: { resolveWebviewView(view: unknown, ctx: unknown, token: unknown): void };
  };
};


function makeFakeOverviewView() {
  let html = "";
  const posts: Record<string, unknown>[] = [];
  let receive: (raw: unknown) => void = () => {};
  const webview = {
    options: {},
    get html() { return html; },
    set html(v: string) { html = v; },
    cspSource: "",
    asWebviewUri: (u: unknown) => ({ toString: () => `vscode-webview://${String(u)}` }),
    postMessage: async (m: Record<string, unknown>) => { posts.push(m); return true; },
    onDidReceiveMessage: (cb: (raw: unknown) => void) => {
      receive = cb;
      return { dispose: () => undefined };
    },
  };
  const view = {
    webview,
    visible: true,
    show: () => undefined,
    onDidDispose: () => ({ dispose: () => undefined }),
    onDidChangeVisibility: () => ({ dispose: () => undefined }),
  };
  return {
    view,
    posts,
    receive: (raw: unknown) => receive(raw),
    html: () => html,
  };
}

/** Resolve the real overview provider once; returns its CSP document. */
function overviewHtml(): string {
  const providerModule = loadProviderModule<ProviderModule>(require.resolve("../src/agentOverview/provider.js"));
  const handle = providerModule.createOverviewProvider({
    extensionUri: { toString: () => "file:///ext" },
    subscribe: () => () => undefined,
    snapshot: () => ({
      overviewRev: 0,
      selection: { t: "none" },
      cards: [],
      counts: { open: 0 },
    }),
    openChatIds: () => [],
    restartOfferedChatIds: () => [],
    activate: () => undefined,
    actions: {
      start: () => undefined, find: () => undefined, nextInput: () => undefined,
      rename: () => undefined, cancelTurn: () => undefined, restartRequest: () => undefined,
      closeRequest: () => undefined, closeConfirm: () => undefined, closeCancel: () => undefined,
    },
    setLocalUiOpen: () => undefined,
    log: noopLog,
  });
  const fake = makeFakeOverviewView();
  handle.provider.resolveWebviewView(fake.view, { state: {} }, {
    isCancellationRequested: false,
    onCancellationRequested: () => ({ dispose: () => undefined }),
  });
  return fake.html();
}

// --- Shared CSP-nonce oracle (the §4.5 row asserted on both bridges) ---------

/** Extract and validate the nonce'd CSP shell. Returns the nonce so callers
 * can additionally assert freshness across resolutions. */
function assertNonceCspShell(html: string, label: string): string {
  const m = html.match(/script-src 'nonce-([0-9a-f]+)'/);
  assert.ok(m, `${label}: CSP script-src nonce missing or not hex`);
  const nonce = m[1];
  assert.equal(nonce.length, 32, `${label}: nonce must be randomBytes(16) hex (32 chars)`);
  assert.match(
    html,
    /default-src 'none'/,
    `${label}: CSP default-src 'none' required`,
  );
  assert.match(
    html,
    new RegExp(`style-src 'nonce-${nonce}'`),
    `${label}: style-src must carry the SAME nonce as script-src`,
  );
  assert.match(
    html,
    new RegExp(`<style nonce="${nonce}"`),
    `${label}: inline style element must carry the nonce`,
  );
  assert.match(
    html,
    new RegExp(`<script nonce="${nonce}"`),
    `${label}: script element must carry the nonce`,
  );
  assert.doesNotMatch(
    html,
    /script-src[^;]*'unsafe-inline'|script-src[^;]*\*/,
    `${label}: no unsafe-inline/wildcard script source`,
  );
  return nonce;
}

describe("two-bridge security matrix (10-01) — §4.5 CSP nonce row", () => {
  it("Chat webview bridge: panel shell uses a randomBytes nonce CSP", () => {
    const h = loadHostPanel();
    const first = assertNonceCspShell(h.html(), "chat bridge");
    // Fresh resolution mints a fresh nonce — Math.random-style reuse or a
    // hardcoded nonce would fail here (CR-01 regression guard).
    h.reResolve({});
    const second = assertNonceCspShell(h.html(), "chat bridge (re-resolve)");
    assert.notEqual(first, second, "chat bridge nonce must differ per shell build");
  });

  it("overview renderer bridge: provider document uses the same nonce CSP shape", () => {
    const first = assertNonceCspShell(overviewHtml(), "overview bridge");
    const second = assertNonceCspShell(overviewHtml(), "overview bridge (fresh provider)");
    assert.notEqual(first, second, "overview bridge nonce must differ per shell build");
  });
});

describe("two-bridge security matrix (10-01) — §4.5 agent text rows", () => {
  it("overview renderer bridge: adversarial agent-derived titles/paths render as text, never markup (§4.5 S4)", () => {
    const hostile = `<img src=x onerror="alert(1)"><script>alert(2)</script>&"'>`;
    const card: CardSummary = {
      chatId: "c1",
      title: hostile,
      agentDisplayName: hostile,
      agentKey: "demo-agent",
      directoryLabel: hostile,
      directoryFull: `file://${hostile}`,
      primary: "working",
      unread: false,
      draft: false,
      permittedActions: [],
    };
    const snapshot: OverviewSnapshot = {
      overviewRev: 1,
      selection: { t: "none" },
      cards: [card],
      counts: { open: 1 },
    };
    const r = overviewRenderer();
    r.receive({ t: "overview", snapshot });
    const tree = serializeTree(r.root);
    // The adversarial payload survives as literal text (quote-free probe —
    // serializeTree is JSON, so the raw string's quotes are escaped)…
    assert.ok(tree.includes("<script>alert(2)</script>"), "adversarial title must survive as literal text");
    // …and never became markup: no script/img elements, no innerHTML payload.
    assert.doesNotMatch(tree, /"script"/, "no script element may be constructed from agent text");
    assert.doesNotMatch(tree, /"img"/, "no img element may be constructed from agent text");
    for (const e of collect(r.root)) {
      assert.deepEqual(
        Object.keys(e.attrs).filter((k) => k.startsWith("on")),
        [],
        "no event-handler attribute may be injected from agent text",
      );
    }
    const title = r.root.find((e) => e.classList?.contains?.("card-title")) ??
      collect(r.root).find((e) => e.textContent === hostile);
    assert.ok(title, "card title text node mounted");
    assert.equal(title.textContent, hostile, "title content survives verbatim as text");
    assert.equal(title.children.length, 0, "textContent assignment replaces children — no element constructed from agent text");
  });
});

function collect(el: import("./support/fakeDom.js").Element): import("./support/fakeDom.js").Element[] {
  return [el, ...el.children.flatMap(collect)];
}
