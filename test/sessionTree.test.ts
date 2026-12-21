// D-01..D-03/D-06 + HIST-01/02/03 (plan 06-01 Task 2): the pure Agents tree
// model — label caps/precedence, open-in-Chat suffix, state hints, purity —
// plus the mock-store end-to-end tracer: upsert → tree rows → findBySession
// → focus path invoked.

import assert from "node:assert/strict";
import {
  buildSessionTree,
  openSessionRefsOf,
  selectTier2Source,
  truncateLabel,
  sessionLabel,
  shortCwd,
  forgetConfirmation,
  TREE_LABEL_CAP,
  HISTORY_HELP,
  type SessionTreeState,
} from "../src/sessionTree/model.js";
import { relativeTime } from "../src/util/format.js";
import type { LiveListingState } from "../src/discovery/discoveryListing.js";
import type { ListingSlot } from "../src/host/historyDiscoveryCoordinator.js";
import { createHistoryStore, type HistoryEntry } from "../src/chat/historyStore.js";
import { createChatRegistry } from "../src/chat/chatRegistry.js";
import type { ChatRegistryEntry } from "../src/chat/chatRegistry.js";
import { memoryState } from "./support/memoryState.js";
import { noopLog } from "../src/util/log.js";

const NOW = 1_000_000_000_000;

function baseState(overrides: Partial<SessionTreeState> = {}): SessionTreeState {
  return {
    agents: [{ name: "demo-agent", displayName: "Demo Agent" }],
    historyCwd: "/ws/project",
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

describe("sessionTree model: truncation + label precedence (HIST-02)", () => {
  it("truncates at 60 UTF-16 code units with a SINGLE U+2026, never ASCII dots", () => {
    const long = "a".repeat(100);
    const out = truncateLabel(long);
    assert.equal(out.length, TREE_LABEL_CAP);
    assert.ok(out.endsWith("…"));
    assert.ok(!out.includes("..."), "never three ASCII dots");
    assert.equal(truncateLabel("short"), "short");
    // UTF-16 units: surrogate pairs count per unit
    const emoji = "😀".repeat(40); // 80 units
    const capped = truncateLabel(emoji);
    assert.equal(capped.length, TREE_LABEL_CAP);
  });

  it("label precedence: title → firstPrompt ≤60 → `Session {id[0..8]}`", () => {
    assert.equal(sessionLabel({ sessionId: "abcdefgh1234", title: "T", firstPrompt: "P" }), "T");
    assert.equal(sessionLabel({ sessionId: "abcdefgh1234", firstPrompt: "hello world" }), "hello world");
    assert.equal(sessionLabel({ sessionId: "abcdefgh1234" }), "Session abcdefgh");
    // empty strings fall through to the next tier
    assert.equal(sessionLabel({ sessionId: "abcdefgh1234", title: "", firstPrompt: "p" }), "p");
  });

  it("shortCwd takes the basename across separators; relativeTime buckets m/h/d", () => {
    assert.equal(shortCwd("/home/buz/proj"), "proj");
    assert.equal(shortCwd("C:\\dev\\proj"), "proj");
    assert.equal(relativeTime(NOW - 30_000, NOW), "just now");
    assert.equal(relativeTime(NOW - 5 * 60_000, NOW), "5m ago");
    assert.equal(relativeTime(NOW - 2 * 3_600_000, NOW), "2h ago");
    assert.equal(relativeTime(NOW - 3 * 86_400_000, NOW), "3d ago");
  });
});

describe("sessionTree model: tiers + states (D-01..D-03, D-06)", () => {
  it("renders one tier-1 row per catalog agent: label = display name, description = short cwd, no session count", () => {
    const tree = buildSessionTree(baseState({
      agents: [
        { name: "demo-agent", displayName: "Demo Agent" },
        { name: "other", displayName: "Other Agent" },
      ],
    }));
    assert.deepEqual(tree.map((n) => n.label), ["Demo Agent", "Other Agent"]);
    assert.deepEqual(tree.map((n) => n.description), ["project", "project"]);
    assert.equal(tree[0].icon, "$(robot)");
    assert.equal(tree[0].contextValue, "acpAgent");
    // 3-line tooltip per UI-SPEC
    assert.deepEqual(tree[0].tooltip.split("\n"), [
      "Demo Agent",
      "History folder: /ws/project",
      "Right-click to change the history folder",
    ]);
  });

  it("no history folder resolved → the 'Choose a history folder to list sessions' hint leaf", () => {
    const tree = buildSessionTree(baseState({ historyCwd: undefined }));
    assert.equal(tree[0].description, undefined);
    const hint = tree[0].children[0];
    assert.equal(hint.type, "hint");
    assert.equal(hint.label, "Choose a history folder to list sessions");
    assert.equal(hint.command, "schaltpult.chooseHistoryFolder");
  });

  it("cold start (no cache entry, empty store) → non-expandable 'No history yet' (D-06)", () => {
    const tree = buildSessionTree(baseState());
    const hint = tree[0].children[0];
    assert.equal(hint.type, "hint");
    assert.equal(hint.label, "No history yet");
    assert.equal(hint.command, undefined, "non-expandable, no action");
  });

  it("no session capability advertised → 'History unavailable'", () => {
    const tree = buildSessionTree(baseState({
      capabilities: { "demo-agent": { sessionList: false, loadSession: false, sessionResume: false } },
    }));
    assert.equal((tree[0].children[0] as { label: string }).label, "History unavailable");
  });

  it("tier-2 local-store rows: cwd-filtered, newest first, tooltip per UI-SPEC", () => {
    const tree = buildSessionTree(baseState({
      entries: [
        { agentName: "demo-agent", cwd: "/ws/project", sessionId: "s-old", createdAt: 1, lastActiveAt: NOW - 86_400_000 },
        { agentName: "demo-agent", cwd: "/elsewhere", sessionId: "s-other", createdAt: 2, lastActiveAt: NOW },
        { agentName: "demo-agent", cwd: "/ws/project", sessionId: "s-new", title: "Kept title", createdAt: 3, lastActiveAt: NOW - 60_000 },
      ],
    }));
    const rows = tree[0].children;
    assert.equal(rows.length, 2, "cwd filter");
    assert.equal(rows[0].type, "session");
    if (rows[0].type !== "session") return;
    assert.equal(rows[0].sessionId, "s-new", "newest first");
    assert.equal(rows[0].label, "Kept title");
    assert.equal(rows[0].description, "1m ago");
    assert.equal(rows[0].contextValue, "acpSession.local");
    assert.equal(rows[0].icon, "$(comment-discussion)");
    assert.deepEqual(rows[0].tooltip.split("\n"), [
      "Demo Agent",
      "s-new",
      "/ws/project",
      "Last active 1m ago",
      "Source: Local history",
      "Local history is stored by this editor; agent-listed history comes from the agent's session list.",
    ]);
  });

  it("a row matching an open chat carries the ' (open in Chat)' label suffix", () => {
    const tree = buildSessionTree(baseState({
      entries: [
        { agentName: "demo-agent", cwd: "/ws/project", sessionId: "s1", createdAt: 1, lastActiveAt: NOW },
        { agentName: "demo-agent", cwd: "/ws/project", sessionId: "s2", createdAt: 2, lastActiveAt: NOW },
      ],
      openSessions: [{ agentName: "demo-agent", cwd: "/ws/project", sessionId: "s2" }],
    }));
    const byId = new Map(tree[0].children.filter((r) => r.type === "session").map((r) => [(r as { sessionId: string }).sessionId, r as { label: string }]));
    assert.equal(byId.get("s1")!.label, "Session s1");
    assert.equal(byId.get("s2")!.label, "Session s2 (open in Chat)");
  });
});

describe("sessionTree end-to-end tracer (store → rows → findBySession → focus)", () => {
  it("upsert entry → tree rows → registry hit → the focus path is invoked, never a second process", async () => {
    // 1. a real store write (as the panel's history recorder would do)
    const store = createHistoryStore(memoryState(), { flushMs: 5 });
    store.upsert({ agentName: "mock", cwd: "/ws", sessionId: "sess-12345678", firstPrompt: "first prompt text" });

    // 2. an open chat owning that session, surfaced through findBySession
    const registry = createChatRegistry();
    const focused: string[] = [];
    const entry = registry.register({
      agentName: "mock", cwd: "/ws", chatId: "c1",
      agentDefinition: { command: "mock", args: [] },
      deps: {
        spawnAgent: (() => { throw new Error("spawn not expected"); }) as never,
        createConnection: () => { throw new Error("connection not expected"); },
        initialize: () => Promise.resolve({ protocolVersion: 1 }) as never,
        isAuthIntent: () => false,
        isAuthRequired: () => false,
        log: noopLog, emit: () => {}, onStateChange: () => {},
      },
    });
    // the aggregate owns the session id host-side (post session/new)
    const fakeChat = entry.chat as unknown as { state(): { sessionId?: string } };
    // simulate the session id existing without any process
    Object.defineProperty(entry.chat, "state", {
      value: () => ({ lifecycle: { phase: "ready" }, turn: { phase: "idle" }, sessionId: "sess-12345678" }),
    });
    assert.equal(fakeChat.state().sessionId, "sess-12345678");

    // 3. tree rows from the store + registry live-match
    const state: SessionTreeState = {
      agents: [{ name: "mock", displayName: "Mock" }],
      historyCwd: "/ws",
      capabilities: { mock: { sessionList: false, loadSession: true, sessionResume: false } },
      entries: store.snapshot(),
      openSessions: registry
        .all()
        .flatMap((e) => {
          const sid = e.chat.state().sessionId;
          return sid === undefined ? [] : [{ agentName: e.agentName, cwd: e.cwd, sessionId: sid }];
        }),
      consented: {},
      listings: {},
      refreshing: {},
      now: Date.now(),
    };
    const rows = buildSessionTree(state)[0].children;
    assert.equal(rows.length, 1);
    const row = rows[0];
    assert.equal(row.type, "session");
    if (row.type !== "session") return;
    assert.equal(row.label, "first prompt text (open in Chat)");

    // 4. the tree's click path: findBySession hit → focusChat invoked
    const hit = registry.findBySession(row.agentName, row.cwd, row.sessionId);
    assert.ok(hit, "findBySession resolves the open chat");
    if (hit) focused.push(hit.chatId);
    assert.deepEqual(focused, ["c1"]);
    assert.equal(registry.findBySession("mock", "/ws", "nope"), undefined);
    assert.equal(registry.findBySession("other", "/ws", "sess-12345678"), undefined);
    assert.equal(registry.findBySession("mock", "/other", "sess-12345678"), undefined);
  });
});

// --- 06-03: tier-2 source selection + the full live state machine -----------

const CAPS_LIST = { sessionList: true, loadSession: true, sessionResume: false };

function liveState(overrides: Partial<SessionTreeState> = {}): Partial<SessionTreeState> {
  return { listings: {}, refreshing: {}, consented: {}, ...overrides };
}

describe("sessionTree model: tier-2 source selection truth table (D-00/D-08, HIST-02)", () => {
  it("selectTier2Source covers all six selections", () => {
    assert.equal(selectTier2Source(CAPS_LIST, true, true), "live");
    assert.equal(selectTier2Source(CAPS_LIST, false, true), "consent");
    assert.equal(selectTier2Source({ sessionList: false, loadSession: true, sessionResume: false }, true, true), "local");
    assert.equal(selectTier2Source({ sessionList: false, loadSession: false, sessionResume: true }, true, true), "local");
    assert.equal(selectTier2Source({ sessionList: false, loadSession: false, sessionResume: false }, true, true), "unavailable");
    assert.equal(selectTier2Source(undefined, true, false), "cold", "D-06: no cache entry + empty store");
    assert.equal(selectTier2Source(undefined, true, true), "local", "no cache entry but local rows exist");
  });

  it("consent leaf: sessionList advertised but NOT consented → single 'Grant access…' leaf routing to the consent card (D-04)", () => {
    const tree = buildSessionTree({
      ...baseState(),
      ...liveState({ consented: { "demo-agent": false } }),
      capabilities: { "demo-agent": CAPS_LIST },
    });
    const child = tree[0].children[0] as { type: string; label: string; command: string; icon: string };
    assert.equal(child.label, "Grant access…");
    assert.equal(child.command, "schaltpult.grantAgentAccess");
    assert.equal(child.icon, "$(shield)");
    assert.equal(tree[0].children.length, 1, "a single leaf — declining cancels only the tree lookup");
  });

  it("unconsented load/resume-only agent still shows LOCAL rows (consent gates only the discovery spawn)", () => {
    const tree = buildSessionTree({
      ...baseState({
        entries: [{ agentName: "demo-agent", cwd: "/ws/project", sessionId: "s1", createdAt: 1, lastActiveAt: NOW }],
        capabilities: { "demo-agent": { sessionList: false, loadSession: true, sessionResume: false } },
      }),
      ...liveState({ consented: { "demo-agent": false } }),
    });
    assert.equal(tree[0].children.length, 1);
    assert.equal(tree[0].children[0].type, "session");
  });
});

describe("sessionTree model: live tier-2 state machine (HIST-02, D-07/D-08)", () => {
  const listing = (over: Partial<LiveListingState> = {}, slot: Partial<ListingSlot> = {}): ListingSlot => ({
    cwd: "/ws/project", generation: 0, launchIdentity: "identity",
    state: { status: "rows", rows: [], nextCursor: null, error: undefined, loadingMore: false, ...over },
    ...slot,
  });

  it("B06/A03: a listing slot from a foreign folder is never re-labeled onto the visible folder", () => {
    const tree = buildSessionTree({
      ...baseState({ capabilities: { "demo-agent": CAPS_LIST } }),
      ...liveState({
        consented: { "demo-agent": true },
        listings: {
          "demo-agent": listing(
            { rows: [{ sessionId: "stale", cwd: "/old", title: "Stale", lastActiveAt: NOW }] },
            { cwd: "/old", generation: 0 },
          ),
        },
      }),
    });
    const child = tree[0].children[0] as { label: string };
    assert.equal(child.label, "Loading…", "foreign-folder slot renders no rows — treated as absent");
  });

  it("live rows render in agent page order with human source tooltips", () => {
    const tree = buildSessionTree({
      ...baseState({ capabilities: { "demo-agent": { sessionList: true, loadSession: true, sessionResume: true } } }),
      ...liveState({ consented: { "demo-agent": true }, listings: { "demo-agent": listing({
        rows: [
          { sessionId: "pg1-first", cwd: "/ws/project", title: "Page one", lastActiveAt: NOW - 60_000 },
          { sessionId: "pg2-first", cwd: "/ws/project", title: "Page two", lastActiveAt: NOW - 3_600_000 },
        ],
      }) } }),
    });
    const rows = tree[0].children;
    assert.equal(rows.length, 2);
    assert.equal(rows[0].type, "session");
    assert.equal((rows[0] as { label: string }).label, "Page one");
    assert.equal((rows[0] as { contextValue: string }).contextValue, "acpSession.live");
    assert.ok((rows[0] as { tooltip: string }).tooltip.includes("Source: Agent-listed history"));
    assert.ok((rows[0] as { tooltip: string }).tooltip.includes(HISTORY_HELP));
    // agent page order preserved, NOT re-sorted by recency
    assert.equal((rows[0] as { sessionId: string }).sessionId, "pg1-first");
  });

  it("source labels keep the reopen limitation as the final tooltip line", () => {
    const tree = buildSessionTree({
      ...baseState({ capabilities: { "demo-agent": { sessionList: true, loadSession: false, sessionResume: false } } }),
      ...liveState({ consented: { "demo-agent": true }, listings: { "demo-agent": listing({
        rows: [{ sessionId: "s1", cwd: "/ws/project", title: "T", lastActiveAt: NOW - 60_000 }],
      }) } }),
    });
    const lines = (tree[0].children[0] as { tooltip: string }).tooltip.split("\n");
    assert.equal(lines.at(-1), "Reopening this session is not supported by this agent.");
    assert.equal(lines.at(-2), HISTORY_HELP);
  });

  it("suffix rules: list-only rows say ' — Cannot reopen'; resume-only rows say ' — Earlier messages unavailable'", () => {
    const mk = (caps: { loadSession: boolean; sessionResume: boolean }) =>
      buildSessionTree({
        ...baseState({ capabilities: { "demo-agent": { sessionList: true, ...caps } } }),
        ...liveState({ consented: { "demo-agent": true }, listings: { "demo-agent": listing({
          rows: [{ sessionId: "s1", cwd: "/ws/project", title: "T", lastActiveAt: NOW - 60_000 }],
        }) } }),
      })[0].children[0] as { description: string };
    assert.equal(mk({ loadSession: false, sessionResume: false }).description, "1m ago — Cannot reopen");
    assert.equal(mk({ loadSession: false, sessionResume: true }).description, "1m ago — Earlier messages unavailable");
    assert.equal(mk({ loadSession: true, sessionResume: true }).description, "1m ago");
  });

  it("live-empty list → 'No sessions for this folder' — distinct from cold and no-folder hints", () => {
    const tree = buildSessionTree({
      ...baseState({ capabilities: { "demo-agent": CAPS_LIST } }),
      ...liveState({ consented: { "demo-agent": true }, listings: { "demo-agent": listing({ status: "empty" }) } }),
    });
    const child = tree[0].children[0] as { label: string; icon: string };
    assert.equal(child.label, "No sessions for this folder");
    assert.equal(child.icon, "$(info)");
  });

  it("listing error → 'Couldn't load history' + Retry; LOCAL ROWS NEVER MIX IN (D-08)", () => {
    const tree = buildSessionTree({
      ...baseState({
        entries: [{ agentName: "demo-agent", cwd: "/ws/project", sessionId: "local-1", createdAt: 1, lastActiveAt: NOW }],
        capabilities: { "demo-agent": CAPS_LIST },
      }),
      ...liveState({ consented: { "demo-agent": true }, listings: { "demo-agent": listing({ status: "error", error: "boom" }) } }),
    });
    assert.equal(tree[0].children.length, 1, "never a mixed local fallback");
    const leaf = tree[0].children[0] as { label: string; command: string; icon: string };
    assert.equal(leaf.label, "Couldn't load history");
    assert.equal(leaf.command, "schaltpult.refreshSessions");
    assert.equal(leaf.icon, "$(error)");
  });

  it("auth-required → 'Authentication required' leaf + tree-scoped Authenticate command carrying NO chatId", () => {
    const tree = buildSessionTree({
      ...baseState({ capabilities: { "demo-agent": CAPS_LIST } }),
      ...liveState({ consented: { "demo-agent": true }, listings: { "demo-agent": listing({ status: "auth", error: "auth" }) } }),
    });
    const leaf = tree[0].children[0] as { label: string; command: string; icon: string };
    assert.equal(leaf.label, "Authentication required");
    assert.equal(leaf.command, "schaltpult.treeAuthenticate");
    assert.equal(leaf.icon, "$(key)");
  });

  it("Load-more leaf is the final child iff nextCursor is non-null; 'Loading more…' while fetching", () => {
    const withCursor = (nextCursor: string | null, loadingMore = false) =>
      buildSessionTree({
        ...baseState({ capabilities: { "demo-agent": CAPS_LIST } }),
        ...liveState({ consented: { "demo-agent": true }, listings: { "demo-agent": listing({
          rows: [{ sessionId: "s1", cwd: "/ws/project", title: "T", lastActiveAt: NOW }],
          nextCursor, loadingMore,
        }) } }),
      })[0].children;
    const more = withCursor("opaque-2");
    assert.equal(more.length, 2);
    assert.equal((more[1] as { label: string }).label, "Load more…");
    assert.equal((more[1] as { command: string }).command, "schaltpult.loadMoreSessions");
    assert.equal((more[1] as { icon: string }).icon, "$(chevron-down)");
    assert.equal(withCursor("opaque-2", true).length, 2);
    assert.equal((withCursor("opaque-2", true)[1] as { label: string }).label, "Loading more…");
    assert.equal(withCursor(null).length, 1, "leaf disappears at exhaustion");
  });

  it("first-ever expand (no cache, live source) → 'Loading…' leaf; cached expand renders rows instantly with the agent-row $(sync~spin) refresh icon (D-07)", () => {
    const loading = buildSessionTree({
      ...baseState({ capabilities: { "demo-agent": CAPS_LIST } }),
      ...liveState({ consented: { "demo-agent": true }, listings: { "demo-agent": listing({ status: "loading", rows: [] }) } }),
    });
    assert.equal((loading[0].children[0] as { label: string }).label, "Loading…");
    assert.equal((loading[0].children[0] as { icon: string }).icon, "$(loading~spin)");

    const cached = buildSessionTree({
      ...baseState({ capabilities: { "demo-agent": CAPS_LIST } }),
      ...liveState({ consented: { "demo-agent": true }, refreshing: { "demo-agent": true }, listings: { "demo-agent": listing({
        rows: [{ sessionId: "s1", cwd: "/ws/project", title: "Cached", lastActiveAt: NOW - 60_000 }],
      }) } }),
    });
    assert.equal(cached[0].icon, "$(sync~spin)", "spinner lives on the agent row");
    assert.equal(cached[0].children.length, 1, "no loading leaf while cached rows render");
    assert.equal((cached[0].children[0] as { label: string }).label, "Cached");
  });
});

// --- 06-04: session context commands (HIST-06) -----------------------------

describe("sessionTree model: Forget Session gating + copy (HIST-06, 06-04)", () => {
  const CAPS = { sessionList: true, loadSession: true, sessionResume: false };
  const ENTRY: HistoryEntry = {
    agentName: "demo-agent", cwd: "/ws/project", sessionId: "s1", title: "My chat",
    createdAt: NOW - 60_000, lastActiveAt: NOW - 60_000,
  };

  it("confirmation copy is verbatim UI-SPEC (non-modal, Forget/Cancel)", () => {
    assert.equal(
      forgetConfirmation("My chat"),
      "Forget 'My chat' from local history? The agent's own record is not deleted.",
    );
  });

  it("Forget is offered on local-store rows only — live session/list rows never carry acpSession.local", () => {
    const local = buildSessionTree(baseState({
      capabilities: { "demo-agent": { sessionList: false, loadSession: true, sessionResume: false } },
      entries: [ENTRY],
    }))[0].children;
    assert.equal(local.length, 1);
    assert.equal(local[0].contextValue, "acpSession.local");

    const live = buildSessionTree({
      ...baseState({ capabilities: { "demo-agent": CAPS }, entries: [ENTRY] }),
      consented: { "demo-agent": true },
      listings: { "demo-agent": { cwd: "/ws/project", generation: 0, launchIdentity: "identity",
        state: { status: "rows", rows: [{ sessionId: "s9", cwd: "/ws/project", title: "Live", lastActiveAt: NOW }],
          nextCursor: null, error: undefined, loadingMore: false } } },
    })[0].children;
    const liveRow = live.find((r) => r.type === "session")!;
    assert.equal(liveRow.contextValue, "acpSession.live", "D-08: live rows are never local-store rows");
  });

  it("forget removes the row — the tree renders from the store snapshot without it", () => {
    const withRow = buildSessionTree(baseState({
      capabilities: { "demo-agent": { sessionList: false, loadSession: true, sessionResume: false } },
      entries: [ENTRY],
    }))[0].children;
    assert.equal(withRow.length, 1);
    const withoutRow = buildSessionTree(baseState({
      capabilities: { "demo-agent": { sessionList: false, loadSession: true, sessionResume: false } },
      entries: [],
    }))[0].children;
    assert.equal(withoutRow.length, 1);
    assert.equal((withoutRow[0] as { label: string }).label, "No history yet");
  });
});

// --- 57-02 Task 1: additive browser switch (HIST-06) ------------------------

describe("sessionTree model: browser switch (HIST-06, 57-02 Task 1)", () => {
  const CANNOT_REOPEN = "Reopening this session is not supported by this agent.";
  const UNKNOWN_REOPEN =
    "Reopening needs this agent's capabilities, which are not known yet. Start a conversation with it once.";

  it("browser agent row: description is the executable; the tooltip omits the folder-picker sentence", () => {
    const tree = buildSessionTree(baseState({
      browser: true,
      agents: [{ name: "demo-agent", displayName: "Demo Agent", executable: "npx acp-agent --flag" }],
    }));
    assert.equal(tree[0].description, "npx acp-agent --flag");
    const lines = tree[0].tooltip.split("\n");
    assert.deepEqual(lines, ["Demo Agent", "History folder: /ws/project"]);
    assert.ok(!tree[0].tooltip.includes("Right-click"));
  });

  it("browser unsupported saved session: visible row, description suffix, reopen reason in the tooltip", () => {
    const tree = buildSessionTree(baseState({
      browser: true,
      capabilities: { "demo-agent": { sessionList: false, loadSession: false, sessionResume: false } },
      entries: [
        { agentName: "demo-agent", cwd: "/ws/project", sessionId: "s1", createdAt: 1, lastActiveAt: NOW - 60_000 },
        { agentName: "demo-agent", cwd: "/ws/project", sessionId: "s2", createdAt: 2, lastActiveAt: NOW - 120_000 },
      ],
    }));
    const rows = tree[0].children;
    assert.equal(rows.length, 2, "never hidden");
    assert.equal(rows[0].type, "session");
    if (rows[0].type !== "session") return;
    assert.equal(rows[0].reopen, "none");
    assert.equal(rows[0].description, "1m ago — Cannot reopen");
    assert.equal(rows[0].tooltip.split("\n").at(-1), CANNOT_REOPEN);
  });

  it("browser unknown capability record: the tooltip explains unknowability, never Cannot reopen", () => {
    const tree = buildSessionTree(baseState({
      browser: true,
      entries: [
        { agentName: "demo-agent", cwd: "/ws/project", sessionId: "s1", createdAt: 1, lastActiveAt: NOW - 60_000 },
      ],
    }));
    const row = tree[0].children[0];
    assert.equal(row.type, "session");
    if (row.type !== "session") return;
    assert.ok(!row.description.includes("Cannot reopen"), "unknown caps never claim a suffix");
    assert.equal(row.tooltip.split("\n").at(-1), UNKNOWN_REOPEN);
  });

  it("native mode keeps shortCwd, the folder-picker sentence and no unknown limitation", () => {
    const tree = buildSessionTree(baseState({
      entries: [
        { agentName: "demo-agent", cwd: "/ws/project", sessionId: "s1", createdAt: 1, lastActiveAt: NOW - 60_000 },
      ],
    }));
    assert.equal(tree[0].description, "project");
    assert.equal(tree[0].tooltip.split("\n").at(-1), "Right-click to change the history folder");
    const row = tree[0].children[0];
    if (row.type !== "session") return;
    assert.equal(row.reopen, "none");
    assert.ok(!row.tooltip.includes(UNKNOWN_REOPEN));
  });
});

// --- 57-02 Task 2: browser tier-2 states (HIST-02) --------------------------

function browserBase(overrides: Partial<SessionTreeState> = {}): SessionTreeState {
  return baseState({ browser: true, ...overrides });
}

function listingSlot(over: Partial<LiveListingState> = {}, cwd = "/ws/project"): ListingSlot {
  return {
    cwd, generation: 0, launchIdentity: "identity",
    state: { status: "rows", rows: [], nextCursor: null, error: undefined, loadingMore: false, ...over },
  };
}

describe("sessionTree model: browser tier-2 states (57-02 Task 2)", () => {
  it("unconsented with unknown caps asks for permission; native keeps the cold hint", () => {
    const leaf = buildSessionTree(browserBase())[0].children[0] as { label: string; command?: string; hintKind?: string };
    assert.equal(leaf.label, "Grant access…");
    assert.equal(leaf.command, "schaltpult.grantAgentAccess");
    assert.equal(leaf.hintKind, "consent");
    assert.equal(buildSessionTree(baseState())[0].children[0].label, "No history yet");
  });

  it("cold: unknown caps + no entries gives No history yet with its body; entries give local rows", () => {
    const cold = buildSessionTree(browserBase({ consented: { "demo-agent": true } }));
    const leaf = cold[0].children[0] as { label: string; description?: string };
    assert.equal(leaf.label, "No history yet");
    assert.equal(leaf.description, "Saved sessions appear here after an agent conversation.");

    const withRows = buildSessionTree(browserBase({
      consented: { "demo-agent": true },
      entries: [{ agentName: "demo-agent", cwd: "/ws/project", sessionId: "s1", createdAt: 1, lastActiveAt: NOW }],
    }));
    assert.equal(withRows[0].children[0].type, "session");
  });

  it("consent + local: local rows then exactly one trailing Grant access leaf", () => {
    const state = browserBase({
      capabilities: { "demo-agent": { sessionList: true, loadSession: true, sessionResume: false } },
      entries: [
        { agentName: "demo-agent", cwd: "/ws/project", sessionId: "s1", createdAt: 1, lastActiveAt: NOW },
        { agentName: "demo-agent", cwd: "/ws/project", sessionId: "s2", createdAt: 2, lastActiveAt: NOW - 60_000 },
      ],
    });
    const rows = buildSessionTree(state)[0].children;
    assert.equal(rows.length, 3);
    assert.deepEqual(rows.slice(0, 2).map((r) => r.type), ["session", "session"]);
    const leaf = rows.at(-1)! as { id: string; label: string; command?: string; description?: string };
    assert.equal(leaf.id, "agent:demo-agent:consent");
    assert.equal(leaf.label, "Grant access…");
    assert.equal(leaf.command, "schaltpult.grantAgentAccess");
    assert.equal(leaf.description, undefined);

    const none = buildSessionTree(browserBase({
      capabilities: { "demo-agent": { sessionList: true, loadSession: true, sessionResume: false } },
    }))[0].children;
    assert.equal(none.length, 1);
    assert.equal((none[0] as { description?: string }).description, "No local sessions for this folder yet.");

    const native = buildSessionTree(baseState({
      capabilities: { "demo-agent": { sessionList: true, loadSession: true, sessionResume: false } },
      entries: [{ agentName: "demo-agent", cwd: "/ws/project", sessionId: "s1", createdAt: 1, lastActiveAt: NOW }],
    }))[0].children;
    assert.equal(native.length, 1, "native mode still shows only the consent leaf");
  });

  it("unavailable: no entries gives History unavailable with body; entries give inert local rows", () => {
    const caps = { "demo-agent": { sessionList: false, loadSession: false, sessionResume: false } };
    const none = buildSessionTree(browserBase({ capabilities: caps }))[0].children;
    assert.equal((none[0] as { label: string }).label, "History unavailable");
    assert.equal(
      (none[0] as { description?: string }).description,
      "This agent does not advertise session listing or reopening.",
    );

    const rows = buildSessionTree(browserBase({
      capabilities: caps,
      entries: [{ agentName: "demo-agent", cwd: "/ws/project", sessionId: "s1", createdAt: 1, lastActiveAt: NOW }],
    }))[0].children;
    assert.equal(rows.length, 1);
    assert.equal(rows[0].type, "session");
    assert.equal((rows[0] as { reopen: string }).reopen, "none");
  });

  it("live first page: Loading… while no rows; first-page error is Couldn't load history + retry body; empty is No sessions here", () => {
    const mb = (state: Partial<LiveListingState>) => buildSessionTree(browserBase({
      capabilities: { "demo-agent": { sessionList: true, loadSession: true, sessionResume: false } },
      consented: { "demo-agent": true },
      listings: { "demo-agent": listingSlot(state) },
    }))[0].children;
    const loading = mb({ status: "loading", rows: [] });
    assert.equal(loading.length, 1);
    assert.equal((loading[0] as { label: string }).label, "Loading…");

    const error = mb({ status: "error", rows: [], error: "boom" });
    assert.equal(error.length, 1);
    assert.equal((error[0] as { label: string }).label, "Couldn't load history");
    assert.equal((error[0] as { description?: string }).description, "Retry to load this agent's sessions.");

    const empty = mb({ status: "empty", rows: [] });
    assert.equal((empty[0] as { label: string }).label, "No sessions for this folder");
  });

  it("load more: rows then Load more… last; loadingMore keeps every row; leaf disappears at exhaustion", () => {
    const page = (over: Partial<LiveListingState>) => buildSessionTree(browserBase({
      capabilities: { "demo-agent": { sessionList: true, loadSession: true, sessionResume: false } },
      consented: { "demo-agent": true },
      listings: { "demo-agent": listingSlot({
        status: "rows",
        rows: [{ sessionId: "s1", cwd: "/ws/project", title: "One", lastActiveAt: NOW }],
        ...over,
      }) },
    }))[0].children;
    const more = page({ nextCursor: "c2" });
    assert.equal(more.length, 2);
    assert.equal((more.at(-1) as { label: string }).label, "Load more…");
    const fetching = page({ nextCursor: "c2", loadingMore: true });
    assert.equal(fetching.length, 2);
    assert.equal((fetching[0] as { label: string }).label, "One");
    assert.equal((fetching.at(-1) as { label: string }).label, "Loading more…");
    assert.equal(page({ nextCursor: null }).length, 1);
  });

  it("page error: accumulated rows stay and one trailing Couldn't load more leaf is added", () => {
    const state = browserBase({
      capabilities: { "demo-agent": { sessionList: true, loadSession: true, sessionResume: false } },
      consented: { "demo-agent": true },
      listings: { "demo-agent": listingSlot({
        status: "error",
        rows: [
          { sessionId: "s1", cwd: "/ws/project", title: "One", lastActiveAt: NOW },
          { sessionId: "s2", cwd: "/ws/project", title: "Two", lastActiveAt: NOW - 60_000 },
        ],
        error: "page failed",
      }) },
    });
    const rows = buildSessionTree(state)[0].children;
    assert.equal(rows.length, 3);
    assert.deepEqual(rows.slice(0, 2).map((r) => (r as { sessionId?: string }).sessionId), ["s1", "s2"]);
    const leaf = rows.at(-1)! as { id: string; label: string; command?: string; description?: string };
    assert.equal(leaf.id, "agent:demo-agent:error");
    assert.equal(leaf.label, "Couldn't load more");
    assert.equal(leaf.command, "schaltpult.refreshSessions");
    assert.equal(leaf.description, "The sessions already shown are unchanged. Retry to continue.");

    const native = buildSessionTree({
      ...baseState({ capabilities: { "demo-agent": { sessionList: true, loadSession: true, sessionResume: false } } }),
      consented: { "demo-agent": true },
      listings: { "demo-agent": listingSlot({ status: "error", rows: [], error: "boom" }) },
    })[0].children;
    assert.equal(native.length, 1);
    assert.equal((native[0] as { label: string }).label, "Couldn't load history");
  });

  it("auth: one Authentication required intro then one row per advertised method; terminal leaks env NAMES only", () => {
    const ENV_SECRET_VALUE = "super-secret-token-value";
    const state = browserBase({
      agents: [{ name: "demo-agent", displayName: "Demo Agent", executable: "npx demo-agent", args: ["--serve"] }],
      capabilities: { "demo-agent": { sessionList: true, loadSession: true, sessionResume: false } },
      consented: { "demo-agent": true },
      listings: { "demo-agent": listingSlot({ status: "auth", rows: [] }) },
      authMethods: {
        "demo-agent": [
          { id: "m-agent", name: "Sign in with SSO", type: "agent", description: "Use your browser SSO" },
          { id: "m-term", name: "Sign in with a token", type: "terminal", args: ["login", "--token"], envNames: ["ACP_TOKEN", "ACP_HOME"], env: { ACP_TOKEN: ENV_SECRET_VALUE } },
        ],
      },
    } as unknown as Partial<SessionTreeState>);
    const rows = buildSessionTree(state)[0].children;
    assert.equal(rows.length, 3);
    const intro = rows[0] as { label: string; command?: string; description?: string };
    assert.equal(intro.label, "Authentication required");
    assert.equal(intro.description, "Sign in to list this agent's history.");
    assert.equal(intro.command, undefined);

    const agentMethod = rows[1] as { label: string; description?: string; command?: string; methodId?: string };
    assert.equal(agentMethod.label, "Sign in with SSO");
    assert.equal(agentMethod.description, "Use your browser SSO");
    assert.equal(agentMethod.command, "schaltpult.treeAuthenticate");
    assert.equal(agentMethod.methodId, "m-agent");

    const terminal = rows[2] as { label: string; description?: string; command?: string; methodId?: string; tooltip?: string };
    assert.equal(terminal.description, "Terminal sign-in — run this method outside the browser.");
    assert.equal(terminal.command, undefined);
    assert.equal(terminal.methodId, undefined);
    const tooltip = terminal.tooltip ?? "";
    assert.ok(tooltip.includes("npx demo-agent"));
    assert.ok(tooltip.includes("--serve"));
    assert.ok(tooltip.includes("login"));
    assert.ok(tooltip.includes("--token"));
    assert.ok(tooltip.includes("/ws/project"));
    assert.ok(tooltip.includes("ACP_TOKEN"));
    assert.ok(tooltip.includes("ACP_HOME"));
    assert.ok(!tooltip.includes(ENV_SECRET_VALUE), "env values never appear");

    const zero = buildSessionTree(browserBase({
      capabilities: { "demo-agent": { sessionList: true, loadSession: true, sessionResume: false } },
      consented: { "demo-agent": true },
      listings: { "demo-agent": listingSlot({ status: "auth", rows: [] }) },
      authMethods: { "demo-agent": [] },
    } as unknown as Partial<SessionTreeState>))[0].children;
    assert.equal(zero.length, 1, "intro only, never a bare control");
  });

  it("ordering and idempotence: equal lastActiveAt keeps insertion order; repeated builds are JSON-equal; labels cap at 60", () => {
    const title = "t".repeat(120);
    const state = browserBase({
      entries: [
        { agentName: "demo-agent", cwd: "/ws/project", sessionId: "first", title: "First", createdAt: 1, lastActiveAt: NOW },
        { agentName: "demo-agent", cwd: "/ws/project", sessionId: "second", title: "Second", createdAt: 2, lastActiveAt: NOW },
        { agentName: "demo-agent", cwd: "/ws/project", sessionId: "long", title, createdAt: 3, lastActiveAt: NOW - 60_000 },
      ],
    });
    const rows = buildSessionTree(state)[0].children.filter((r) => r.type === "session");
    assert.deepEqual(rows.map((r) => (r as { sessionId: string }).sessionId), ["first", "second", "long"]);
    assert.equal(JSON.stringify(buildSessionTree(state)), JSON.stringify(buildSessionTree(state)));
    const long = rows.find((r) => (r as { sessionId: string }).sessionId === "long") as { label: string; description: string };
    assert.equal(long.label.length, 60);
    assert.ok(long.label.endsWith("…"));
    assert.ok(!long.description.includes(title), "the full value never enters the description");
  });
});

describe("openSessionRefsOf (shared open-session list)", () => {
  it("maps live chats with a non-empty session id and drops empty or missing ids", () => {
    const registry = {
      all: () => [
        { agentName: "a", cwd: "/one", chat: { state: () => ({ sessionId: "s1" }) } },
        { agentName: "b", cwd: "/two", chat: { state: () => ({ sessionId: "" }) } },
        { agentName: "c", cwd: "/three", chat: { state: () => ({ sessionId: undefined }) } },
        { agentName: "d", cwd: "/four", chat: { state: () => ({ sessionId: "s2" }) } },
      ],
    };
    assert.deepEqual(openSessionRefsOf(registry), [
      { agentName: "a", cwd: "/one", sessionId: "s1" },
      { agentName: "d", cwd: "/four", sessionId: "s2" },
    ]);
  });
});
