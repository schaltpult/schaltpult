// 13-02 Task 2: the Agents-view provider — full intent dispatch to injected
// seams (D13-09), membership gates before any seam call (T-13-08), lifecycle
// replay (resolve/ready/visibility), JSON dedup + host-monotonic rev
// (D13-14), replaced-document guards. Loads the compiled provider under a
// Module._load vscode stub (agentOverviewProvider.test.ts precedent) and
// drives it through a fake WebviewView; the projection input is the REAL
// pure projection over sessionTree.test.ts-style fixtures.

import assert from "node:assert/strict";
import { projectAgentsSnapshot } from "../src/agentsView/projection.js";
import { buildSessionTree, type SessionTreeState } from "../src/sessionTree/model.js";
import type { LiveListingState } from "../src/discovery/discoveryListing.js";
import type { ListingSlot } from "../src/host/historyDiscoveryCoordinator.js";
import type { HistoryEntry } from "../src/chat/historyStore.js";
import type { AgentsRowView, AgentsSnapshot } from "../src/agentsView/contract.js";
import { AGENTS_COMMAND_LIST } from "../src/agentsView/intentValidator.js";
import { agentsProviderActions, agentsProviderDeps, loadAgentsProvider, type AgentsProviderDeps } from "./support/agentsProviderHarness.js";
import { sinkLog } from "./support/recordingLog.js";
import { fakeWebviewView, resolveView, type FakeWebviewView } from "./support/fakeWebviewView.js";

const NOW = 1_000_000_000_000;
const CWD = "/ws/project";

// --- Fixtures (sessionTree.test.ts style) ------------------------------------

function baseState(): SessionTreeState {
  return {
    agents: [{ name: "demo-agent", displayName: "Demo Agent" }],
    historyCwd: CWD,
    capabilities: { "demo-agent": { sessionList: true, loadSession: true, sessionResume: false } },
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

type ProviderFixture = Pick<AgentsProviderDeps, "project" | "validatorState"> & { state: SessionTreeState };

/** Per-test fixture: the mutable session tree plus the closures handed to the provider. */
function fixture(initial: SessionTreeState = baseState()): ProviderFixture {
  const fx: ProviderFixture = {
    state: initial,
    project: (expanded) => projectAgentsSnapshot({ state: fx.state, expandedAgents: expanded, focusedRowId: null }),
    validatorState: () => {
      const rows = fx.project(new Set(fx.state.agents.map((a) => a.name))).rows;
      return {
        agentNames: rows.filter((r) => r.type === "agent").map((r) => r.agentName ?? ""),
        sessionIds: rows.filter((r) => r.type === "session").map((r) => r.sessionId ?? ""),
        sessionRows: rows.flatMap((r) =>
          r.type === "session" && r.agentName !== undefined && r.cwd !== undefined && r.sessionId !== undefined
            ? [{ agentName: r.agentName, cwd: r.cwd, sessionId: r.sessionId }]
            : [],
        ),
      };
    },
  };
  return fx;
}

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
      gemini: { sessionList: true, loadSession: true, sessionResume: false },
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

function loadProvider(fx: ProviderFixture, overrides: Partial<AgentsProviderDeps> = {}) {
  return loadAgentsProvider(agentsProviderDeps({ project: fx.project, validatorState: fx.validatorState, ...overrides }));
}



type FakeView = FakeWebviewView;

// --- Harness -------------------------------------------------------------------

type ActionCall = string;

function makeAgents(fx: ProviderFixture, calls: ActionCall[]) {
  const handle = loadProvider(fx, {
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
      deleteSession: (ref) => calls.push(`delete:${ref.agentName}:${ref.cwd}:${ref.sessionId}`),
      loadMore: (agentName) => calls.push(`load-more:${agentName}`),
      openSession: (ref) => calls.push(`open:${ref.agentName}:${ref.cwd}:${ref.sessionId}`),
      consent: (agentName) => calls.push(`consent:${agentName}`),
      authenticate: (agentName) => calls.push(`authenticate:${agentName}`),
    },
  });
  const fake = fakeWebviewView("schaltpult-sessions");
  resolveView(handle.provider, fake);
  return { fake, handle };
}

const snapshots = (fake: FakeView): AgentsSnapshot[] =>
  fake.posts.filter((p) => p.t === "agents").map((p) => p.snapshot as AgentsSnapshot);

describe("agentsViewProvider lifecycle + snapshot stream (13-02 Task 2)", () => {
  it("serves a nonce'd CSP shell loading agentsView.js", () => {
    const { fake } = makeAgents(fixture(), []);
    const html = fake.html();
    assert.match(html, /Content-Security-Policy/);
    assert.match(html, /default-src 'none'/);
    assert.match(html, /script-src 'nonce-/);
    assert.match(html, /agentsView\.js/);
  });

  it("resolve, agents/ready and visibility→visible each replay a FRESH snapshot", () => {
    const { fake } = makeAgents(fixture(), []);
    const atResolve = snapshots(fake).length;
    assert.equal(atResolve, 1);
    fake.receive({ command: "agents/ready" });
    assert.equal(snapshots(fake).length, 2);
    fake.setVisible(false);
    fake.setVisible(true);
    assert.equal(snapshots(fake).length, 3);
  });

  it("posts are dropped while the view is hidden", () => {
    const handle = loadProvider(fixture());
    const fake = fakeWebviewView("schaltpult-sessions");
    resolveView(handle.provider, fake);
    fake.setVisible(false);
    handle.push();
    assert.equal(snapshots(fake).length, 1); // only the resolve replay
  });

  it("a replaced document owns nothing: its late messages are inert", () => {
    const calls: ActionCall[] = [];
    const handle = loadProvider(fixture(), {
      actions: agentsProviderActions(() => calls.push("routed")),
    });
    const first = fakeWebviewView("schaltpult-sessions");
    const second = fakeWebviewView("schaltpult-sessions");
    resolveView(handle.provider, first);
    resolveView(handle.provider, second);
    first.receive({ command: "agents/refresh", agentName: "demo-agent" });
    first.setVisible(false); // replaced document's visibility event
    assert.deepEqual(calls, []);
    assert.equal(snapshots(first).length, 1); // nothing new posted to doc 1
    assert.ok(snapshots(second).length >= 1);
  });

  it("push dedups on JSON equality; a real change re-posts with a strictly greater rev", () => {
    const fx = fixture();
    const handle = loadProvider(fx);
    const fake = fakeWebviewView("schaltpult-sessions");
    resolveView(handle.provider, fake);
    const revAtResolve = snapshots(fake).at(-1)!.rev;
    handle.push(); // identical projection → deduped
    handle.push();
    assert.equal(snapshots(fake).length, 1);
    fx.state = { ...fx.state, refreshing: { "demo-agent": true } }; // a real model change (spinner row)
    handle.push();
    const posted = snapshots(fake);
    assert.equal(posted.length, 2);
    assert.ok(posted[1]!.rev > revAtResolve, "rev strictly increases on re-post");
  });
});

describe("agentsViewProvider intent dispatch (13-02 Task 2)", () => {
  it("routes every validated intent to its exact seam with exact args", () => {
    const calls: ActionCall[] = [];
    const { fake } = makeAgents(fixture(), calls);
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
    const calls: ActionCall[] = [];
    const { fake } = makeAgents(fixture(correlatedState()), calls);
    fake.receive({ command: "agents/forget-session", sessionId: "live-1", agentName: "gemini", cwd: CWD });
    assert.deepEqual(calls, [`forget:live-1:gemini:${CWD}`]);
  });

  it("toggle-expand expands a collapsed agent and collapses an expanded one (single-flight parity)", () => {
    const calls: ActionCall[] = [];
    const { fake, handle } = makeAgents(fixture(), calls);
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

  it("membership gate: a forged agentName/sessionId never reaches a seam (T-13-08)", () => {
    const calls: ActionCall[] = [];
    const logs: string[] = [];
    const handle = loadProvider(fixture(), {
      actions: agentsProviderActions(() => calls.push("routed")),
      log: sinkLog((line) => logs.push(line)),
    });
    const fake = fakeWebviewView("schaltpult-sessions");
    resolveView(handle.provider, fake);
    fake.receive({ command: "agents/refresh", agentName: "forged" });
    fake.receive({ command: "agents/copy-session-id", sessionId: "forged" });
    fake.receive({ command: "agents/open-session", agentName: "demo-agent", cwd: CWD, sessionId: "forged" });
    assert.deepEqual(calls, []);
    assert.equal(logs.length, 3);
    assert.match(logs[0]!, /not a listed agent/);
    assert.match(logs[1]!, /not a listed session/);
  });
});

describe("agentsViewProvider projection passthrough (13-02)", () => {
  it("posts rows byte-identical to the pure projection incl. model tooltips", () => {
    const fx = fixture();
    const { fake } = makeAgents(fx, []);
    fake.receive({ command: "agents/toggle-expand", agentName: "demo-agent" });
    const rows = snapshots(fake).at(-1)!.rows as AgentsRowView[];
    const model = buildSessionTree(fx.state);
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

// --- 57-02 Task 3: copy-result is logged and ignored (HIST-04) --------------

describe("agentsViewProvider: copy-result handling (57-02 Task 3)", () => {
  it("every listed agents command is routed or explicitly ignored (runtime table)", () => {
    const calls: ActionCall[] = [];
    const { fake } = makeAgents(fixture(), calls);
    const payloads: Record<string, unknown> = {
      "agents/ready": { command: "agents/ready" },
      "agents/toggle-expand": { command: "agents/toggle-expand", agentName: "demo-agent" },
      "agents/refresh": { command: "agents/refresh", agentName: "demo-agent" },
      "agents/choose-folder": { command: "agents/choose-folder" },
      "agents/edit": { command: "agents/edit", agentName: "demo-agent" },
      "agents/remove": { command: "agents/remove", agentName: "demo-agent" },
      "agents/copy-session-id": { command: "agents/copy-session-id", sessionId: "live-1" },
      "agents/forget-session": { command: "agents/forget-session", sessionId: "live-1" },
      "agents/delete-session": { command: "agents/delete-session", agentName: "demo-agent", cwd: CWD, sessionId: "live-1" },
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
