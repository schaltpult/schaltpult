// 13-02 Task 2: the Agents-view provider — full intent dispatch to injected
// seams (D13-09), membership gates before any seam call (T-13-08), lifecycle
// replay (resolve/ready/visibility), JSON dedup + host-monotonic rev
// (D13-14), replaced-document guards. Loads the compiled provider under a
// Module._load vscode stub (agentOverviewProvider.test.ts precedent) and
// drives it through a fake WebviewView; the projection input is the REAL
// pure projection over sessionTree.test.ts-style fixtures.

import assert from "node:assert/strict";
import * as path from "node:path";
import { projectAgentsSnapshot } from "../src/agentsView/projection.js";
import { buildSessionTree, type SessionTreeState } from "../src/sessionTree/model.js";
import type { LiveListingState } from "../src/discovery/discoveryListing.js";
import type { ListingSlot } from "../src/host/historyDiscoveryCoordinator.js";
import type { HistoryEntry } from "../src/chat/historyStore.js";
import type { AgentsRowView, AgentsSnapshot } from "../src/agentsView/contract.js";
import { AGENTS_COMMAND_LIST } from "../src/agentsView/intentValidator.js";
import { loadProviderModule } from "./support/providerModule.js";
import { noopLog, type Log } from "../src/util/log.js";
const collectLog = (sink: (line: string) => void): Log => ({ error: sink, warn: sink, info: sink, debug: sink });

const ROOT = path.resolve(__dirname, "..", "..");
const TOKEN = { isCancellationRequested: false, onCancellationRequested: () => ({ dispose: () => undefined }) } as never;
const NOW = 1_000_000_000_000;
const CWD = "/ws/project";

// --- Fixtures (sessionTree.test.ts style) ------------------------------------

let state: SessionTreeState = baseState();
function baseState(): SessionTreeState {
  return {
    agents: [{ name: "demo-agent", displayName: "Demo Agent" }],
    historyCwd: CWD,
    capabilities: { "demo-agent": { sessionList: true, loadSession: true, sessionResume: false } as never },
    entries: [{ agentName: "demo-agent", cwd: CWD, sessionId: "local-1", title: undefined, firstPrompt: undefined, createdAt: 1, lastActiveAt: NOW - 60_000 } as HistoryEntry],
    openSessions: [],
    consented: { "demo-agent": true },
    listings: {
      "demo-agent": {
        cwd: CWD,
        generation: 1,
        launchIdentity: "discovery-agent",
        state: {
          status: "rows",
          rows: [{ sessionId: "live-1", cwd: CWD, title: "Live one", lastActiveAt: NOW - 30_000 }],
          nextCursor: null,
          error: undefined,
          loadingMore: false,
        } satisfies LiveListingState,
      } satisfies ListingSlot,
    },
    refreshing: {},
    now: NOW,
  };
}

const project = (expanded: ReadonlySet<string>): Omit<AgentsSnapshot, "rev"> =>
  projectAgentsSnapshot({ state, expandedAgents: expanded, focusedRowId: null });

const validatorState = () => {
  const rows = project(new Set(state.agents.map((a) => a.name))).rows;
  return {
    agentNames: rows.filter((r) => r.type === "agent").map((r) => r.agentName ?? ""),
    sessionIds: rows.filter((r) => r.type === "session").map((r) => r.sessionId ?? ""),
    sessionRows: rows.flatMap((r) =>
      r.type === "session" && r.agentName !== undefined && r.cwd !== undefined && r.sessionId !== undefined
        ? [{ agentName: r.agentName, cwd: r.cwd, sessionId: r.sessionId }]
        : [],
    ),
  };
};

/** Two agents, one shared live session id and one agent-only local row. */
function correlatedState(): SessionTreeState {
  const base = baseState();
  return {
    ...base,
    agents: [
      { name: "demo-agent", displayName: "Demo Agent" },
      { name: "gemini", displayName: "Gemini" },
    ],
    capabilities: {
      ...base.capabilities,
      gemini: { sessionList: true, loadSession: true, sessionResume: false } as never,
    },
    consented: { "demo-agent": true, gemini: true },
    listings: {
      ...base.listings,
      gemini: {
        cwd: CWD,
        generation: 1,
        launchIdentity: "discovery-agent",
        state: {
          status: "rows",
          rows: [{ sessionId: "live-1", cwd: CWD, title: "Gemini live", lastActiveAt: NOW - 30_000 }],
          nextCursor: null,
          error: undefined,
          loadingMore: false,
        } satisfies LiveListingState,
      } satisfies ListingSlot,
    },
  };
}

// --- Provider loading (compiled, vscode-stubbed) ------------------------------

type ProviderModule = typeof import("../src/agentsView/provider.js");


// --- Fake WebviewView -----------------------------------------------------------

function makeFakeView() {
  const posts: Record<string, unknown>[] = [];
  let receive: (raw: unknown) => void = () => {};
  const disposeListeners: Array<() => void> = [];
  const visibilityListeners: Array<() => void> = [];
  const webview = {
    options: {} as Record<string, unknown>,
    html: "",
    cspSource: "",
    asWebviewUri: (u: unknown) => u,
    postMessage: async (m: Record<string, unknown>) => {
      posts.push(m);
      return true;
    },
    onDidReceiveMessage: (cb: (raw: unknown) => void) => {
      receive = cb;
      return { dispose: () => undefined };
    },
  };
  const view = {
    webview,
    viewType: "schaltpult-sessions",
    show: () => undefined,
    description: "",
    visible: true,
    onDidDispose: (cb: () => void) => {
      disposeListeners.push(cb);
      return { dispose: () => undefined };
    },
    onDidChangeVisibility: (cb: () => void) => {
      visibilityListeners.push(cb);
      return { dispose: () => undefined };
    },
  };
  return {
    view,
    posts,
    receive: (raw: unknown) => receive(raw),
    html: () => webview.html,
    setVisible: (visible: boolean) => {
      view.visible = visible;
      for (const cb of visibilityListeners) cb();
    },
    disposeView: () => {
      for (const cb of disposeListeners) cb();
    },
  };
}

type FakeView = ReturnType<typeof makeFakeView>;

// --- Harness -------------------------------------------------------------------

type ActionCall = string;

function makeAgents(calls: ActionCall[]) {
  const providerModule = loadProviderModule<ProviderModule>(require.resolve("../src/agentsView/provider.js"));
  const handle = providerModule.createAgentsProvider({
    extensionUri: { toString: () => "file:///ext" } as never,
    project,
    validatorState,
    actions: {
      refresh: (agentName) => calls.push(`refresh:${agentName}`),
      expandAgent: (agentName) => calls.push(`expand:${agentName}`),
      collapseAgent: (agentName) => calls.push(`collapse:${agentName}`),
      chooseFolder: () => calls.push("choose-folder"),
      addAgent: () => calls.push("add-agent"),
      editAgent: (agentName) => calls.push(`edit:${agentName}`),
      removeAgent: (agentName) => calls.push(`remove:${agentName}`),
      copySessionId: (sessionId) => calls.push(`copy:${sessionId}`),
      forgetSession: (sessionId, agentName, cwd) => {
        calls.push(`forget:${sessionId}${agentName === undefined ? "" : `:${agentName}:${cwd}`}`);
      },
      loadMore: (agentName) => calls.push(`load-more:${agentName}`),
      openSession: (ref) => calls.push(`open:${ref.agentName}:${ref.cwd}:${ref.sessionId}`),
      consent: (agentName) => calls.push(`consent:${agentName}`),
      authenticate: (agentName) => calls.push(`authenticate:${agentName}`),
    },
    log: noopLog,
  });
  const fake = makeFakeView();
  const token = { isCancellationRequested: false, onCancellationRequested: () => ({ dispose: () => undefined }) };
  handle.provider.resolveWebviewView(fake.view as never, { state: {} }, token as never);
  return { fake, handle };
}

const snapshots = (fake: FakeView): AgentsSnapshot[] =>
  fake.posts.filter((p) => p.t === "agents").map((p) => p.snapshot as AgentsSnapshot);

describe("agentsViewProvider lifecycle + snapshot stream (13-02 Task 2)", () => {
  beforeEach(() => { state = baseState(); });

  it("serves a nonce'd CSP shell loading agentsView.js", () => {
    const { fake } = makeAgents([]);
    const html = fake.html();
    assert.match(html, /Content-Security-Policy/);
    assert.match(html, /default-src 'none'/);
    assert.match(html, /script-src 'nonce-/);
    assert.match(html, /agentsView\.js/);
  });

  it("resolve, agents/ready and visibility→visible each replay a FRESH snapshot", () => {
    const { fake } = makeAgents([]);
    const atResolve = snapshots(fake).length;
    assert.equal(atResolve, 1);
    fake.receive({ command: "agents/ready" });
    assert.equal(snapshots(fake).length, 2);
    fake.setVisible(false);
    fake.setVisible(true);
    assert.equal(snapshots(fake).length, 3);
  });

  it("posts are dropped while the view is hidden", () => {
    const calls: ActionCall[] = [];
    const providerModule = loadProviderModule<ProviderModule>(require.resolve("../src/agentsView/provider.js"));
    const handle = providerModule.createAgentsProvider({
      extensionUri: { toString: () => "file:///ext" } as never,
      project,
      validatorState,
      actions: new Proxy({}, { get: () => () => undefined }) as never,
      log: noopLog,
    });
    const fake = makeFakeView();
    handle.provider.resolveWebviewView(fake.view as never, { state: {} }, TOKEN);
    fake.setVisible(false);
    handle.push();
    assert.equal(snapshots(fake).length, 1); // only the resolve replay
    void calls;
  });

  it("a replaced document owns nothing: its late messages are inert", () => {
    const calls: ActionCall[] = [];
    const providerModule = loadProviderModule<ProviderModule>(require.resolve("../src/agentsView/provider.js"));
    const handle = providerModule.createAgentsProvider({
      extensionUri: { toString: () => "file:///ext" } as never,
      project,
      validatorState,
      actions: new Proxy({}, { get: () => () => { calls.push("routed"); } }) as never,
      log: noopLog,
    });
    const first = makeFakeView();
    const second = makeFakeView();
    handle.provider.resolveWebviewView(first.view as never, { state: {} }, TOKEN);
    handle.provider.resolveWebviewView(second.view as never, { state: {} }, TOKEN);
    first.receive({ command: "agents/refresh", agentName: "demo-agent" });
    first.setVisible(false); // replaced document's visibility event
    assert.deepEqual(calls, []);
    assert.equal(snapshots(first).length, 1); // nothing new posted to doc 1
    assert.ok(snapshots(second).length >= 1);
  });

  it("push dedups on JSON equality; a real change re-posts with a strictly greater rev", () => {
    const providerModule = loadProviderModule<ProviderModule>(require.resolve("../src/agentsView/provider.js"));
    const handle = providerModule.createAgentsProvider({
      extensionUri: { toString: () => "file:///ext" } as never,
      project,
      validatorState,
      actions: new Proxy({}, { get: () => () => undefined }) as never,
      log: noopLog,
    });
    const fake = makeFakeView();
    handle.provider.resolveWebviewView(fake.view as never, { state: {} }, TOKEN);
    const revAtResolve = snapshots(fake).at(-1)!.rev;
    handle.push(); // identical projection → deduped
    handle.push();
    assert.equal(snapshots(fake).length, 1);
    state = { ...state, refreshing: { "demo-agent": true } }; // a real model change (spinner row)
    handle.push();
    const posted = snapshots(fake);
    assert.equal(posted.length, 2);
    assert.ok(posted[1]!.rev > revAtResolve, "rev strictly increases on re-post");
  });
});

describe("agentsViewProvider intent dispatch (13-02 Task 2)", () => {
  beforeEach(() => { state = baseState(); });

  it("routes every validated intent to its exact seam with exact args", () => {
    const calls: ActionCall[] = [];
    const { fake } = makeAgents(calls);
    fake.receive({ command: "agents/refresh", agentName: "demo-agent" });
    fake.receive({ command: "agents/retry", agentName: "demo-agent" });
    fake.receive({ command: "agents/choose-folder" });
    fake.receive({ command: "agents/choose-folder-hint", agentName: "demo-agent" });
    fake.receive({ command: "agents/add" });
    fake.receive({ command: "agents/edit", agentName: "demo-agent" });
    fake.receive({ command: "agents/remove", agentName: "demo-agent" });
    fake.receive({ command: "agents/copy-session-id", sessionId: "live-1" });
    fake.receive({ command: "agents/forget-session", sessionId: "live-1" });
    fake.receive({ command: "agents/load-more", agentName: "demo-agent" });
    fake.receive({ command: "agents/open-session", agentName: "demo-agent", cwd: CWD, sessionId: "live-1" });
    fake.receive({ command: "agents/consent", agentName: "demo-agent" });
    fake.receive({ command: "agents/authenticate", agentName: "demo-agent" });
    assert.deepEqual(calls, [
      "refresh:demo-agent",
      "refresh:demo-agent", // retry rides the refresh seam
      "choose-folder",
      "choose-folder",
      "add-agent",
      "edit:demo-agent",
      "remove:demo-agent",
      "copy:live-1",
      "forget:live-1",
      "load-more:demo-agent",
      `open:demo-agent:${CWD}:live-1`,
      "consent:demo-agent",
      "authenticate:demo-agent",
    ]);
  });

  it("F25: forget-session forwards the row's agentName and cwd to the forget seam", () => {
    state = correlatedState();
    const calls: ActionCall[] = [];
    const { fake } = makeAgents(calls);
    fake.receive({ command: "agents/forget-session", sessionId: "live-1", agentName: "gemini", cwd: CWD });
    assert.deepEqual(calls, [`forget:live-1:gemini:${CWD}`]);
  });

  it("toggle-expand expands a collapsed agent and collapses an expanded one (single-flight parity)", () => {
    const calls: ActionCall[] = [];
    const { fake, handle } = makeAgents(calls);
    assert.equal(handle.isExpanded("demo-agent"), false);
    fake.receive({ command: "agents/toggle-expand", agentName: "demo-agent" });
    assert.equal(handle.isExpanded("demo-agent"), true, "the host owns the expansion intent");
    fake.receive({ command: "agents/toggle-expand", agentName: "demo-agent" });
    assert.equal(handle.isExpanded("demo-agent"), false);
    assert.deepEqual(calls, ["expand:demo-agent", "collapse:demo-agent"]);
    // The snapshot carries the expanded flag after the first toggle.
    const withFlag = snapshots(fake).find((s) => s.rows.some((r) => r.expanded === true));
    assert.ok(withFlag !== undefined, "expanded flag reaches the snapshot");
  });

  it("routes agents/add to the add-agent seam", () => {
    const calls: ActionCall[] = [];
    const providerModule = loadProviderModule<ProviderModule>(require.resolve("../src/agentsView/provider.js"));
    const handle = providerModule.createAgentsProvider({
      extensionUri: { toString: () => "file:///ext" } as never,
      project,
      validatorState,
      actions: new Proxy({}, {
        get: (_target, key) => () => { calls.push(String(key)); },
      }) as never,
      log: noopLog,
    });
    const fake = makeFakeView();
    handle.provider.resolveWebviewView(fake.view as never, { state: {} }, TOKEN);
    fake.receive({ command: "agents/add" });
    assert.deepEqual(calls, ["addAgent"]);
  });

  it("membership gate: a forged agentName/sessionId never reaches a seam (T-13-08)", () => {
    const calls: ActionCall[] = [];
    const logs: string[] = [];
    const providerModule = loadProviderModule<ProviderModule>(require.resolve("../src/agentsView/provider.js"));
    const handle = providerModule.createAgentsProvider({
      extensionUri: { toString: () => "file:///ext" } as never,
      project,
      validatorState,
      actions: new Proxy({}, { get: () => () => { calls.push("routed"); } }) as never,
      log: collectLog((line) => logs.push(line)),
    });
    const fake = makeFakeView();
    handle.provider.resolveWebviewView(fake.view as never, { state: {} }, TOKEN);
    fake.receive({ command: "agents/refresh", agentName: "forged" });
    fake.receive({ command: "agents/copy-session-id", sessionId: "forged" });
    fake.receive({ command: "agents/open-session", agentName: "demo-agent", cwd: CWD, sessionId: "forged" });
    assert.deepEqual(calls, []);
    assert.equal(logs.length, 3);
    assert.match(logs[0]!, /not a listed agent/);
    assert.match(logs[1]!, /not a listed session/);
  });

  it("FIX-17: open-session requires one exact current row — mismatched tuples never dispatch", () => {
    state = correlatedState();
    const calls: ActionCall[] = [];
    const { fake } = makeAgents(calls);

    // Exact rows open: the duplicate id lives under BOTH agents and each
    // exact agent/cwd/id triple is independently valid.
    fake.receive({ command: "agents/open-session", agentName: "demo-agent", cwd: CWD, sessionId: "live-1" });
    fake.receive({ command: "agents/open-session", agentName: "gemini", cwd: CWD, sessionId: "live-1" });
    assert.deepEqual(calls, [`open:demo-agent:${CWD}:live-1`, `open:gemini:${CWD}:live-1`]);

    calls.length = 0;
    // Same session id, wrong agent: local-1 belongs to demo-agent only.
    fake.receive({ command: "agents/open-session", agentName: "gemini", cwd: CWD, sessionId: "local-1" });
    // Forged cwd on an otherwise valid row.
    fake.receive({ command: "agents/open-session", agentName: "demo-agent", cwd: `${CWD}-forged`, sessionId: "live-1" });
    // Case and one-character differences are never normalized.
    fake.receive({ command: "agents/open-session", agentName: "demo-agent", cwd: CWD.toUpperCase(), sessionId: "live-1" });
    fake.receive({ command: "agents/open-session", agentName: "demo-agent", cwd: `${CWD} `, sessionId: "live-1" });
    fake.receive({ command: "agents/open-session", agentName: "demo-agent", cwd: CWD, sessionId: "live-11" });
    assert.deepEqual(calls, [], "no mismatched tuple reaches the open seam");
  });

  it("malformed payloads are rejected before dispatch", () => {
    const calls: ActionCall[] = [];
    const { fake } = makeAgents(calls);
    fake.receive("not-an-object");
    fake.receive({ command: "agents/takeover" });
    fake.receive({ command: "agents/refresh", agentName: "demo-agent", extra: 1 });
    assert.deepEqual(calls, []);
  });
});

describe("agentsViewProvider projection passthrough (13-02)", () => {
  it("posts rows byte-identical to the pure projection incl. model tooltips", () => {
    state = baseState();
    const { fake } = makeAgents([]);
    fake.receive({ command: "agents/toggle-expand", agentName: "demo-agent" });
    const rows = snapshots(fake).at(-1)!.rows as AgentsRowView[];
    const model = buildSessionTree(state);
    const agentRow = rows.find((r) => r.id === "agent:demo-agent")!;
    assert.equal(agentRow.tooltip, model[0]!.tooltip); // \n preserved verbatim
    const liveRow = rows.find((r) => r.id === `session:demo-agent:${CWD}:live-1`)!;
    const liveModel = model[0]!.children.find((c): c is Extract<typeof c, { type: "session" }> => c.type === "session" && c.sessionId === "live-1")!;
    assert.equal(liveRow.label, liveModel.label);
    assert.equal(liveRow.description, liveModel.description);
    assert.equal(liveRow.tooltip, liveModel.tooltip);
    assert.equal(liveRow.source, "live");
  });
});

void ROOT;

// --- 57-02 Task 3: copy-result is logged and ignored (HIST-04) --------------

describe("agentsViewProvider: copy-result handling (57-02 Task 3)", () => {
  beforeEach(() => { state = baseState(); });

  it("logs and ignores agents/copy-result without calling any host seam", () => {
    const calls: ActionCall[] = [];
    const logs: string[] = [];
    const providerModule = loadProviderModule<ProviderModule>(require.resolve("../src/agentsView/provider.js"));
    const handle = providerModule.createAgentsProvider({
      extensionUri: { toString: () => "file:///ext" } as never,
      project,
      validatorState,
      actions: new Proxy({}, { get: () => () => { calls.push("routed"); } }) as never,
      log: collectLog((line) => logs.push(line)),
    });
    const fake = makeFakeView();
    handle.provider.resolveWebviewView(fake.view as never, { state: {} }, TOKEN);
    fake.receive({ command: "agents/copy-result", agentName: "demo-agent", cwd: CWD, sessionId: "live-1", outcome: "copied" });
    assert.deepEqual(calls, []);
    assert.ok(logs.some((l) => l.includes("agents/copy-result")), "the result is logged");
  });

  it("every listed agents command is routed or explicitly ignored (runtime table)", () => {
    const calls: ActionCall[] = [];
    const { fake } = makeAgents(calls);
    const payloads: Record<string, unknown> = {
      "agents/ready": { command: "agents/ready" },
      "agents/toggle-expand": { command: "agents/toggle-expand", agentName: "demo-agent" },
      "agents/refresh": { command: "agents/refresh", agentName: "demo-agent" },
      "agents/choose-folder": { command: "agents/choose-folder" },
      "agents/edit": { command: "agents/edit", agentName: "demo-agent" },
      "agents/remove": { command: "agents/remove", agentName: "demo-agent" },
      "agents/copy-session-id": { command: "agents/copy-session-id", sessionId: "live-1" },
      "agents/forget-session": { command: "agents/forget-session", sessionId: "live-1" },
      "agents/load-more": { command: "agents/load-more", agentName: "demo-agent" },
      "agents/open-session": { command: "agents/open-session", agentName: "demo-agent", cwd: CWD, sessionId: "live-1" },
      "agents/consent": { command: "agents/consent", agentName: "demo-agent" },
      "agents/authenticate": { command: "agents/authenticate", agentName: "demo-agent" },
      "agents/retry": { command: "agents/retry", agentName: "demo-agent" },
      "agents/choose-folder-hint": { command: "agents/choose-folder-hint", agentName: "demo-agent" },
      "agents/add": { command: "agents/add" },
      "agents/copy-result": { command: "agents/copy-result", agentName: "demo-agent", cwd: CWD, sessionId: "live-1", outcome: "copy-failed" },
    };
    assert.equal(Object.keys(payloads).length, AGENTS_COMMAND_LIST.length, "payload table covers every listed command");
    for (const command of AGENTS_COMMAND_LIST) {
      assert.ok(command in payloads, `${command} has a runtime payload`);
      fake.receive(payloads[command]);
    }
    // ready replays a snapshot and copy-result is ignored; the rest route.
    assert.equal(calls.length, AGENTS_COMMAND_LIST.length - 2);
  });
});
