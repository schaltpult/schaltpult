// 13-02 Task 1: the pure Agents-view projection — buildSessionTree output
// flattened into AgentsRowView[] with BYTE-IDENTICAL strings (D13-16/AV-07/
// AV-08/AV-21: every label/description/tooltip/suffix is copied verbatim
// from the model, never recomputed here). Fixtures follow sessionTree.test.ts.

import assert from "node:assert/strict";
import { buildSessionTree, type SessionTreeState } from "../src/sessionTree/model.js";
import type { LiveListingState } from "../src/discovery/discoveryListing.js";
import type { ListingSlot } from "../src/host/historyDiscoveryCoordinator.js";
import { projectAgentsSnapshot } from "../src/agentsView/projection.js";
import type { AgentsRowView } from "../src/agentsView/contract.js";
import type { HistoryEntry } from "../src/chat/historyStore.js";

const NOW = 1_000_000_000_000;
const CWD = "/ws/project";

function listing(state: Partial<LiveListingState>): ListingSlot {
  return {
    cwd: CWD,
    generation: 1,
    launchIdentity: "discovery-agent",
    state: {
      status: "loading", rows: [], nextCursor: null, error: undefined, loadingMore: false,
      ...state,
    },
  };
}

function entry(agentName: string, sessionId: string, lastActiveAt = NOW - 5 * 60_000): HistoryEntry {
  return { agentName, cwd: CWD, sessionId, title: undefined, firstPrompt: undefined, createdAt: 1, lastActiveAt };
}

function baseState(overrides: Partial<SessionTreeState> = {}): SessionTreeState {
  return {
    agents: [
      { name: "demo-agent", displayName: "Demo Agent" },
      { name: "helper", displayName: "Helper" },
    ],
    historyCwd: CWD,
    capabilities: {},
    entries: [],
    openSessions: [],
    consented: {},
    listings: {},
    refreshing: {},
    now: NOW,
    ...overrides,
  };
}

/** Two-agent mixed state: demo-agent = live with pagination; helper = local rows. */
function twoAgentState(overrides: Partial<SessionTreeState> = {}): SessionTreeState {
  return baseState({
    capabilities: {
      "demo-agent": { sessionList: true, loadSession: true, sessionResume: false } as never,
    },
    consented: { "demo-agent": true },
    listings: {
      "demo-agent": listing({
        status: "rows",
        rows: [
          { sessionId: "live-1", cwd: CWD, title: "Live one", lastActiveAt: NOW - 30_000 },
        ],
        nextCursor: "CURSOR",
      }),
    },
    entries: [entry("helper", "local-1")],
    ...overrides,
  });
}

const rowsOf = (state: SessionTreeState, expanded: string[] = ["demo-agent", "helper"]) =>
  projectAgentsSnapshot({ state, expandedAgents: new Set(expanded), focusedRowId: null }).rows;

describe("agentsView projection: hint glyphs (UI-SPEC state table, 13-UI-REVIEW Top-2)", () => {
  it("the Loading… leaf carries the rotating-spinner glyph while its listing is mid-flight", () => {
    const state = baseState({
      capabilities: { "demo-agent": { sessionList: true } as never },
      consented: { "demo-agent": true },
      listings: { "demo-agent": listing({ status: "loading" }) },
    });
    const hint = rowsOf(state).find((r) => r.type === "hint");
    assert.notEqual(hint, undefined);
    assert.equal(hint?.label, "Loading…");
    assert.equal(hint?.hintGlyph, "spinner");
  });
});

describe("agentsView projection: flat shape, expansion, focus (13-02 Task 1)", () => {
  it("flattens a two-agent state into level-1/2 rows with stable model ids and expanded flags", () => {
    const rows = rowsOf(twoAgentState());
    assert.deepEqual(
      rows.map((r) => [r.id, r.level, r.type]),
      [
        ["agent:demo-agent", 1, "agent"],
        ["session:demo-agent:/ws/project:live-1", 2, "session"],
        ["agent:demo-agent:load-more", 2, "load-more"],
        ["agent:helper", 1, "agent"],
        ["session:helper:/ws/project:local-1", 2, "session"],
      ],
    );
    assert.equal(rows[0].expanded, true);
    assert.equal(rows.find((r) => r.id === "agent:helper")!.expanded, true);
    // Session identity passthrough (intent payloads) and source flags.
    const live = rows[1]!;
    assert.equal(live.source, "live");
    assert.equal(live.agentName, "demo-agent");
    assert.equal(live.cwd, CWD);
    assert.equal(live.sessionId, "live-1");
    assert.equal(rows.find((r) => r.id === "session:helper:/ws/project:local-1")!.source, "local");
  });

  it("collapsed agent emits the tier-1 row WITHOUT its tier-2 children", () => {
    const rows = rowsOf(twoAgentState(), []); // both collapsed
    assert.deepEqual(rows.map((r) => r.id), ["agent:demo-agent", "agent:helper"]);
    assert.equal(rows.every((r) => r.expanded !== true), true);
  });

  it("carries the spinner flag for refreshing agents and focusedRowId passthrough", () => {
    const state = twoAgentState({ refreshing: { "demo-agent": true } });
    const out = projectAgentsSnapshot({ state, expandedAgents: new Set(["demo-agent"]), focusedRowId: "agent:demo-agent" });
    assert.equal(out.rows[0].spinner, true);
    assert.equal(out.rows.find((r) => r.id === "agent:helper")!.spinner, undefined);
    assert.equal(out.focusedRowId, "agent:demo-agent");
  });

  it("load-more row present iff the model cursor is non-null; type is load-more with its discriminator", () => {
    const withCursor = rowsOf(twoAgentState());
    assert.equal(withCursor.some((r) => r.type === "load-more"), true);
    const loadMore = withCursor.find((r) => r.type === "load-more")!;
    assert.equal(loadMore.commandHint, "schaltpult.loadMoreSessions");
    assert.equal(loadMore.agentName, "demo-agent");
    const exhausted = rowsOf(twoAgentState({
      listings: { "demo-agent": listing({ status: "rows", rows: [{ sessionId: "live-1", cwd: CWD, title: "Live one", lastActiveAt: NOW - 30_000 }], nextCursor: null }) },
    }));
    assert.equal(exhausted.some((r) => r.type === "load-more"), false);
  });

  it("purity/dedup eligibility: identical inputs produce JSON-equal snapshots", () => {
    const state = twoAgentState();
    const a = projectAgentsSnapshot({ state, expandedAgents: new Set(["demo-agent"]), focusedRowId: null });
    const b = projectAgentsSnapshot({ state, expandedAgents: new Set(["demo-agent"]), focusedRowId: null });
    assert.equal(JSON.stringify(a), JSON.stringify(b));
  });
});

describe("agentsView projection: byte-identical strings from the model (D13-16)", () => {
  it("labels/descriptions/tooltips equal buildSessionTree output verbatim, including newlines and suffixes", () => {
    const state = twoAgentState({ openSessions: [{ agentName: "demo-agent", cwd: CWD, sessionId: "live-1" }] });
    const rows = rowsOf(state);
    const tree = buildSessionTree(state);
    const demoAgent = tree[0]!;
    const helper = tree[1]!;
    const liveRow = rows.find((r) => r.id === "session:demo-agent:/ws/project:live-1")!;
    const localRow = rows.find((r) => r.id === "session:helper:/ws/project:local-1")!;
    const agentRow = rows[0]!;
    // Agent tier-1: label/description/tooltip verbatim (tooltip keeps \n).
    assert.equal(agentRow.label, demoAgent.label);
    assert.equal(agentRow.description, demoAgent.description);
    assert.equal(agentRow.tooltip, demoAgent.tooltip);
    assert.ok(agentRow.tooltip!.includes("\n"));
    // Live session with the open-in-Chat suffix.
    const liveModel = demoAgent.children.find((c) => c.type === "session")!;
    assert.equal(liveRow.label, liveModel.label);
    assert.equal(liveRow.label, "Live one (open in Chat)");
    assert.equal(liveRow.description, liveModel.description);
    assert.equal(liveRow.tooltip, liveModel.tooltip);
    // Local session row (reopenable: no suffix on this caps set).
    const localModel = helper.children.find((c) => c.type === "session")!;
    assert.equal(localRow.label, localModel.label);
    assert.equal(localRow.description, localModel.description);
    assert.equal(localRow.tooltip, localModel.tooltip);
  });

  it("projects the reopen-limitation suffixes verbatim from the model", () => {
    const state = twoAgentState({
      capabilities: {
        "demo-agent": { sessionList: true, loadSession: false, sessionResume: false } as never,
        helper: { sessionList: false, loadSession: false, sessionResume: true } as never,
      },
      listings: {
        "demo-agent": listing({
          status: "rows",
          rows: [{ sessionId: "live-1", cwd: CWD, title: "Live one", lastActiveAt: NOW - 30_000 }],
          nextCursor: null,
        }),
      },
    });
    const rows = rowsOf(state);
    assert.equal(
      rows.find((r) => r.id === "session:demo-agent:/ws/project:live-1")!.description,
      "just now — Cannot reopen",
    );
    assert.equal(
      rows.find((r) => r.id === "session:helper:/ws/project:local-1")!.description,
      "5m ago — Earlier messages unavailable",
    );
  });

  it("projects every hint label verbatim with its per-command discriminator", () => {
    const cases: Array<{
      label: string;
      state: SessionTreeState;
      commandHint: AgentsRowView["commandHint"] | undefined;
      type?: AgentsRowView["type"];
    }> = [
      {
        label: "Loading…",
        state: twoAgentState({ listings: { "demo-agent": listing({ status: "loading" }) } }),
        commandHint: undefined,
      },
      {
        label: "Loading more…",
        state: twoAgentState({
          listings: {
            "demo-agent": listing({
              status: "rows",
              rows: [{ sessionId: "live-1", cwd: CWD, title: "Live one", lastActiveAt: NOW - 30_000 }],
              nextCursor: "CURSOR",
              loadingMore: true,
            }),
          },
        }),
        commandHint: "schaltpult.loadMoreSessions",
        type: "load-more",
      },
      {
        label: "Load more…",
        state: twoAgentState(),
        commandHint: "schaltpult.loadMoreSessions",
        type: "load-more",
      },
      {
        label: "No sessions for this folder",
        state: twoAgentState({ listings: { "demo-agent": listing({ status: "rows", rows: [], nextCursor: null }) } }),
        commandHint: undefined,
      },
      {
        label: "No history yet",
        state: baseState({
          capabilities: { helper: { sessionList: false, loadSession: false, sessionResume: false } as never },
        }),
        commandHint: undefined,
      },
      {
        label: "History unavailable",
        state: baseState({
          capabilities: { helper: { sessionList: false, loadSession: false, sessionResume: false } as never },
          entries: [entry("helper", "any")],
        }),
        commandHint: undefined,
      },
      {
        label: "Couldn't load history",
        state: twoAgentState({ listings: { "demo-agent": listing({ status: "error", error: "boom" }) } }),
        commandHint: "schaltpult.refreshSessions",
      },
      {
        label: "Authentication required",
        state: twoAgentState({ listings: { "demo-agent": listing({ status: "auth" }) } }),
        commandHint: "schaltpult.treeAuthenticate",
      },
      {
        label: "Grant access…",
        state: twoAgentState({ consented: {} }),
        commandHint: "schaltpult.grantAgentAccess",
      },
      {
        label: "Choose a history folder to list sessions",
        state: baseState({ historyCwd: undefined }),
        commandHint: "schaltpult.chooseHistoryFolder",
      },
    ];
    for (const c of cases) {
      const expanded = c.state.agents.map((a) => a.name);
      const rows = rowsOf(c.state, expanded);
      const model = buildSessionTree(c.state).flatMap((n) => n.children);
      const modelRow = model.find((m) => m.type === "hint" && m.label === c.label);
      assert.ok(modelRow !== undefined, `model produces hint ${c.label}`);
      const projected = rows.find((r) => r.label === c.label);
      assert.ok(projected !== undefined, `projection carries hint ${c.label} verbatim`);
      assert.equal(projected.type, c.type ?? "hint");
      assert.equal(projected.commandHint, c.commandHint);
      assert.equal(projected.label, modelRow.label); // byte-identical to model output
    }
  });
});

// --- 57-02 Task 1: additive browser switch + annotations (HIST-06) ----------

describe("agentsView projection: browser switch (57-02 Task 1)", () => {
  function browserState(overrides: Partial<SessionTreeState> = {}): SessionTreeState {
    return baseState({
      browser: true,
      agents: [
        { name: "demo-agent", displayName: "Demo Agent", executable: "npx demo-agent" },
        { name: "helper", displayName: "Helper", executable: "helper serve" },
      ],
      ...overrides,
    });
  }

  it("agent rows: the executable path moves to the tooltip and the host's scope chip stands in", () => {
    const state = browserState();
    const bare = rowsOf(state, []).find((r) => r.id === "agent:demo-agent")!;
    assert.equal(bare.description, undefined, "the executable path leaves the row text");
    assert.ok(bare.tooltip!.includes("npx demo-agent"), "the path stays in the tooltip");
    assert.ok(!("scopeLabel" in bare), "the scope is a host fact, never derived from history state");
    const annotated = projectAgentsSnapshot({
      state, expandedAgents: new Set<string>(), focusedRowId: null,
      annotations: { "agent:demo-agent": { scopeLabel: "Global" } },
    }).rows.find((r) => r.id === "agent:demo-agent")!;
    assert.equal(annotated.scopeLabel, "Global");
  });

  it("unsupported known-capability rows are openable:false; unknown-capability rows are not inert", () => {
    const state = browserState({
      capabilities: { "demo-agent": { sessionList: false, loadSession: false, sessionResume: false } as never },
      entries: [entry("demo-agent", "s1"), entry("helper", "h1")],
    });
    const rows = rowsOf(state);
    assert.equal(rows.find((r) => r.id === "session:demo-agent:/ws/project:s1")!.openable, false);
    assert.equal(rows.find((r) => r.id === "session:helper:/ws/project:h1")!.openable, undefined);
    assert.ok(!("openable" in rows.find((r) => r.id === "session:helper:/ws/project:h1")!));
  });

  it("native mode (no browser switch) gains no browser-only field and keeps shortCwd", () => {
    const state = twoAgentState();
    const rows = rowsOf(state);
    for (const row of rows) {
      assert.ok(!("openable" in row), "no openable on native rows");
      assert.ok(!("methodId" in row), "no methodId on native rows");
      assert.ok(!("scopeLabel" in row), "no scope chip on native rows");
    }
    assert.equal(rows.find((r) => r.id === "agent:demo-agent")!.description, "project");
  });

  it("annotations merge by row id over the projection, with no own-undefined keys", () => {
    const state = twoAgentState();
    const plain = projectAgentsSnapshot({ state, expandedAgents: new Set(["demo-agent", "helper"]), focusedRowId: null });
    const withNone = projectAgentsSnapshot({
      state, expandedAgents: new Set(["demo-agent", "helper"]), focusedRowId: null, annotations: {},
    });
    assert.equal(JSON.stringify(plain), JSON.stringify(withNone), "no annotations is JSON-equal");

    const annotated = projectAgentsSnapshot({
      state,
      expandedAgents: new Set(["demo-agent", "helper"]),
      focusedRowId: null,
      annotations: {
        "session:demo-agent:/ws/project:live-1": {
          status: { tone: "error", text: "Copy failed." },
          openable: false,
        },
      },
    });
    const row = annotated.rows.find((r) => r.id === "session:demo-agent:/ws/project:live-1")!;
    assert.deepEqual(row.status, { tone: "error", text: "Copy failed." });
    assert.equal(row.openable, false);
  });
});

// --- 57-02 Task 2: flattened browser tier-2 rows (HIST-02) ------------------

describe("agentsView projection: browser tier-2 flattened rows (57-02 Task 2)", () => {
  it("cold leaf carries the browser body description; native leaves it absent", () => {
    const browser = rowsOf(baseState({ browser: true, consented: { "demo-agent": true }, agents: [{ name: "demo-agent", displayName: "Demo Agent", executable: "demo-agent" }] }), ["demo-agent"]);
    const cold = browser.find((r) => r.label === "No history yet")!;
    assert.equal(cold.description, "Saved sessions appear here after an agent conversation.");
    const native = rowsOf(baseState({ agents: [{ name: "demo-agent", displayName: "Demo Agent" }] }), ["demo-agent"]);
    assert.equal(native.find((r) => r.label === "No history yet")!.description, undefined);
  });

  it("consent + local flattens local rows then the trailing consent leaf; native keeps one leaf", () => {
    const state = baseState({
      browser: true,
      agents: [{ name: "demo-agent", displayName: "Demo Agent", executable: "demo-agent" }],
      capabilities: { "demo-agent": { sessionList: true, loadSession: true, sessionResume: false } as never },
      entries: [entry("demo-agent", "s1"), entry("demo-agent", "s2")],
    });
    const rows = rowsOf(state, ["demo-agent"]).filter((r) => r.level === 2);
    assert.deepEqual(rows.map((r) => r.id), [
      "session:demo-agent:/ws/project:s1",
      "session:demo-agent:/ws/project:s2",
      "agent:demo-agent:consent",
    ]);
    assert.equal(rows.at(-1)!.commandHint, "schaltpult.grantAgentAccess");
    assert.equal(rows.at(-1)!.description, undefined);

    const native = rowsOf(baseState({
      agents: [{ name: "demo-agent", displayName: "Demo Agent" }],
      capabilities: { "demo-agent": { sessionList: true, loadSession: true, sessionResume: false } as never },
      entries: [entry("demo-agent", "s1")],
    }), ["demo-agent"]).filter((r) => r.level === 2);
    assert.deepEqual(native.map((r) => r.id), ["agent:demo-agent:consent"]);
  });

  it("page error flattens accumulated rows then one page-error leaf with its body", () => {
    const state = baseState({
      browser: true,
      agents: [{ name: "demo-agent", displayName: "Demo Agent", executable: "demo-agent" }],
      capabilities: { "demo-agent": { sessionList: true, loadSession: true, sessionResume: false } as never },
      consented: { "demo-agent": true },
      listings: { "demo-agent": listing({
        status: "error",
        rows: [
          { sessionId: "s1", cwd: CWD, title: "One", lastActiveAt: NOW },
          { sessionId: "s2", cwd: CWD, title: "Two", lastActiveAt: NOW - 60_000 },
        ],
        error: "page failed",
      }) },
    });
    const children = rowsOf(state, ["demo-agent"]).filter((r) => r.level === 2);
    assert.deepEqual(children.map((r) => r.id), [
      "session:demo-agent:/ws/project:s1",
      "session:demo-agent:/ws/project:s2",
      "agent:demo-agent:error",
    ]);
    const leaf = children.at(-1)!;
    assert.equal(leaf.label, "Couldn't load more");
    assert.equal(leaf.description, "The sessions already shown are unchanged. Retry to continue.");
  });

  it("auth method rows flatten with methodId and no commandHint on terminal methods", () => {
    const state = baseState({
      browser: true,
      agents: [{ name: "demo-agent", displayName: "Demo Agent", executable: "demo-agent" }],
      capabilities: { "demo-agent": { sessionList: true, loadSession: true, sessionResume: false } as never },
      consented: { "demo-agent": true },
      listings: { "demo-agent": listing({ status: "auth" }) },
      authMethods: {
        "demo-agent": [
          { id: "m1", name: "SSO", type: "agent", description: "Use SSO" },
          { id: "m2", name: "Token", type: "terminal", args: ["login"], envNames: ["TOKEN"] },
        ],
      },
    } as unknown as Partial<SessionTreeState>);
    const children = rowsOf(state, ["demo-agent"]).filter((r) => r.level === 2);
    assert.deepEqual(children.map((r) => r.label), ["Authentication required", "SSO", "Token"]);
    assert.equal(children[1]!.methodId, "m1");
    assert.equal(children[1]!.commandHint, "schaltpult.treeAuthenticate");
    assert.equal(children[2]!.methodId, undefined);
    assert.equal(children[2]!.commandHint, undefined);
  });
});
