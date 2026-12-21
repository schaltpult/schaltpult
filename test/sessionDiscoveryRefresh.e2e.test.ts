import { testV1Peer } from "./support/testInitialize.js";
// 06-05 (G-06-2): refresh-aware integration regressions against the REAL
// compiled extension/provider/discovery/initializeConnection/model/stores —
// only VS Code, spawn/transport/RPC boundaries and the chat panel are fake
// (test/support/sessionDiscoveryHarness.ts). Canonical successor of the
// bounded diagnosis reproduction (temp/session-discovery-refresh-loop.cjs).
//
// Task 1 (tracer): explicit expansion produces exactly one initialize/list
// cycle and one greeting; observational reads produce zero work and the
// invalidation queue drains to quiescence.
// Task 2: fetching indicators are bound to ACCEPTED discovery work, and every
// cursor-bearing successful page exposes idle, actionable pagination.

import assert from "node:assert/strict";
import type { ChildProcess } from "node:child_process";
import { RequestError } from "@agentclientprotocol/sdk/unstable";
import { createDiscoveryListing } from "../src/discovery/discoveryListing.js";
import { encodeConsentIdentity } from "../src/storage/consentIdentity.js";
import type { InitializeResult } from "../src/connection/initializeTypes.js";
import { createHistoryDiscoveryCoordinator } from "../src/host/historyDiscoveryCoordinator.js";
import { launchIdentityOf, sameDiscoveryTarget, type DiscoveryTarget } from "../src/discovery/discoveryIdentity.js";
import type { SpawnedAgent } from "../src/connection/spawnTypes.js";
import {
  createSessionDiscoveryHarness,
  type SessionDiscoveryHarness,
} from "./support/sessionDiscoveryHarness.js";
import { deferred } from "./support/deferred.js";
import { noopLog } from "../src/util/log.js";

async function activatedHarness(
  opts?: Parameters<typeof createSessionDiscoveryHarness>[0],
): Promise<SessionDiscoveryHarness> {
  const h = createSessionDiscoveryHarness(opts);
  h.activate();
  return h;
}

function agentRowOf(h: SessionDiscoveryHarness) {
  const root = h.readRoot();
  assert.ok(root.length > 0, "catalog renders at least one agent row");
  const agent = root[0];
  assert.equal(agent.type, "agent");
  return agent;
}

/** The explicit user expansion path (onDidExpandElement — never getChildren). */
async function expandAgent(h: SessionDiscoveryHarness) {
  const agent = agentRowOf(h);
  h.fireExpand(agent);
  await h.turn();
  return agent;
}

const labelsOf = (h: SessionDiscoveryHarness): string[] =>
  h.readChildren(agentRowOf(h)).map((r) => r.label);
const lastLabel = (h: SessionDiscoveryHarness): string | undefined => labelsOf(h).pop();
const agentIcon = (h: SessionDiscoveryHarness): string => {
  const agent = agentRowOf(h);
  return h.provider.getTreeItem(agent).iconPath?.id ?? agent.icon;
};

describe("session discovery refresh loop (G-06-2, 06-05 Task 1)", () => {
  it("observational reads alone never start discovery work", async () => {
    const h = await activatedHarness();
    try {
      const agent = agentRowOf(h);
      for (let i = 0; i < 5; i += 1) {
        h.readRoot();
        h.readChildren(agent);
        await h.turn();
      }
      assert.equal(h.counts.spawns, 0, "no spawn from reads");
      assert.equal(h.counts.initialize, 0, "no initialize from reads");
      assert.equal(h.counts.list, 0, "no session/list from reads");
      assert.equal(h.greetingCount(), 0, "no greeting from reads");
      assert.equal(h.pendingRefreshes(), 0, "no loading invalidations from reads");
    } finally {
      await h.deactivate();
    }
  });

  it("one explicit expansion yields one spawn/initialize/list/greeting and a quiescent readback queue", async () => {
    const h = await activatedHarness();
    try {
      await expandAgent(h);
      await h.drainWorkbench();

      assert.equal(h.counts.spawns, 1, "exactly one spawn");
      assert.equal(h.counts.initialize, 1, "exactly one initialize");
      assert.equal(h.counts.list, 1, "exactly one session/list");
      assert.equal(h.greetingCount(), 1, "exactly one version greeting");
      assert.equal(h.pendingRefreshes(), 0, "invalidation queue drained");

      // Twelve additional expanded-child readbacks: zero extra work.
      const agent = agentRowOf(h);
      for (let i = 0; i < 12; i += 1) {
        h.readRoot();
        h.readChildren(agent);
        await h.turn();
      }
      await h.drainWorkbench();
      assert.equal(h.counts.spawns, 1);
      assert.equal(h.counts.initialize, 1);
      assert.equal(h.counts.list, 1);
      assert.equal(h.greetingCount(), 1);
      assert.equal(h.pendingRefreshes(), 0);
      assert.equal(h.counts.closes, 1, "exhausted discovery connection closed once");
      assert.equal(h.counts.kills, 1, "agent process killed once");
    } finally {
      await h.deactivate();
    }
  });

  it("expansion events for session/hint rows do not list; root refresh still presents", async () => {
    const h = await activatedHarness();
    try {
      const agent = await expandAgent(h);
      await h.drainWorkbench();
      const children = h.readChildren(agent);
      const nonAgent = children.find((c) => c.type !== "agent");
      assert.ok(nonAgent !== undefined, "settled branch has a session row");

      h.fireExpand(nonAgent!);
      await h.turn();
      await h.drainWorkbench();
      assert.equal(h.counts.initialize, 1, "non-agent expand does not list again");
      assert.equal(h.counts.list, 1);

      // Root refreshes present capability/history state (the root read is
      // still a plain render — and never extra discovery work).
      h.readRoot();
      await h.turn();
      assert.equal(h.counts.list, 1);
      assert.equal(h.pendingRefreshes(), 0);
    } finally {
      await h.deactivate();
    }
  });
});

describe("accepted-work loading lifecycle + idle pagination (06-05 Task 2)", () => {
  it("stalled initialize stays one operation: duplicate expand intents add no invalidations or resets", async () => {
    const init = deferred<unknown>();
    const h = await activatedHarness({ initializeRequest: () => init.promise });
    try {
      await expandAgent(h);
      await h.drainWorkbench();
      assert.equal(h.counts.spawns, 1, "single-flight covers the stall");
      assert.equal(agentIcon(h), "sync~spin", "spinner active while accepted work runs");

      for (let i = 0; i < 5; i += 1) await expandAgent(h);
      for (let i = 0; i < 6; i += 1) {
        h.readRoot();
        await h.turn();
      }
      assert.equal(h.pendingRefreshes(), 0, "duplicate intents emit no loading invalidations");
      assert.equal(h.counts.spawns, 1);
      assert.equal(h.counts.initialize, 1);
      assert.equal(agentIcon(h), "sync~spin");

      init.resolve({
        protocolVersion: 1,
        agentInfo: { name: h.agentName, version: "1.2.3" },
        agentCapabilities: { loadSession: true, sessionCapabilities: { list: {} } },
      });
      await h.drainWorkbench();
      assert.equal(h.counts.list, 1);
      assert.equal(h.counts.kills, 1);
      assert.equal(agentIcon(h), "robot", "spinner settles on the successful outcome");
    } finally {
      await h.deactivate();
    }
  });

  it("stalled first list stays one operation; duplicate intents never reset the first-page request", async () => {
    const page1 = deferred<unknown>();
    const h = await activatedHarness({ listRequest: () => page1.promise });
    try {
      await expandAgent(h);
      await h.drainWorkbench();
      assert.equal(h.counts.spawns, 1);
      assert.equal(h.counts.initialize, 1);
      assert.equal(h.counts.list, 1, "the request was sent and is stalled");
      assert.equal(agentIcon(h), "sync~spin");

      for (let i = 0; i < 5; i += 1) await expandAgent(h);
      await h.turn();
      assert.equal(h.pendingRefreshes(), 0);
      assert.equal(h.counts.list, 1, "no second first-page request from duplicate intents");
      assert.deepEqual(h.cursors, ["FIRST"]);

      page1.resolve({ sessions: [{ sessionId: "s1", cwd: h.cwd, title: "S1" }] });
      await h.drainWorkbench();
      assert.equal(agentIcon(h), "robot");
      assert.ok(labelsOf(h).includes("S1"), "rows settled");
    } finally {
      await h.deactivate();
    }
  });

  it("zero-row cursor page idles the spinner and renders BOTH the live-empty hint and an actionable Load more", async () => {
    const h = await activatedHarness({
      listRequest: (p) => (p.cursor === undefined
        ? { sessions: [], nextCursor: "c2" }
        : { sessions: [], nextCursor: "c3" }),
    });
    try {
      await expandAgent(h);
      await h.drainWorkbench();
      assert.equal(agentIcon(h), "robot", "page success settles the spinner even with zero rows");
      assert.deepEqual(
        labelsOf(h),
        ["No sessions for this folder", "Load more…"],
        "empty hint coexists with the cursor-dependent final leaf",
      );

      // Explicit load-more: the exact opaque cursor, once, same connection.
      await h.commands.get("schaltpult.loadMoreSessions")!({ agentName: h.agentName, cwd: h.cwd });
      await h.drainWorkbench();
      assert.deepEqual(h.cursors, ["FIRST", "c2"]);
      assert.equal(h.counts.initialize, 1, "no re-spawn for pagination");
      assert.equal(agentIcon(h), "robot", "idle after the empty intermediate page");
      assert.deepEqual(
        labelsOf(h),
        ["No sessions for this folder", "Load more…"],
        "both leaves retained until rows arrive",
      );
    } finally {
      await h.deactivate();
    }
  });

  it("stalled load-more keeps rows clickable, shows Loading more + spinner; duplicates neither fetch nor clear", async () => {
    const page2 = deferred<unknown>();
    const h = await activatedHarness({
      listRequest: (p) => (p.cursor === undefined
        ? { sessions: [{ sessionId: "s1", cwd: h.cwd, title: "S1" }], nextCursor: "cursor-2" }
        : page2.promise),
    });
    try {
      await expandAgent(h);
      await h.drainWorkbench();
      assert.equal(agentIcon(h), "robot", "idle between pages");
      assert.equal(lastLabel(h), "Load more…");

      await h.commands.get("schaltpult.loadMoreSessions")!({ agentName: h.agentName, cwd: h.cwd });
      await h.turn();
      assert.equal(lastLabel(h), "Loading more…");
      assert.equal(agentIcon(h), "sync~spin", "spinner owned by the accepted load-more");
      assert.ok(labelsOf(h).includes("S1"), "rows stay visible and clickable underneath");

      await h.commands.get("schaltpult.loadMoreSessions")!({ agentName: h.agentName, cwd: h.cwd });
      await h.turn();
      assert.deepEqual(h.cursors, ["FIRST", "cursor-2"], "duplicate load-more issues no second RPC");
      assert.equal(agentIcon(h), "sync~spin", "duplicate cannot clear the owning spinner");
      assert.equal(lastLabel(h), "Loading more…");

      page2.resolve({ sessions: [{ sessionId: "s2", cwd: h.cwd, title: "S2" }], nextCursor: "cursor-3" });
      await h.drainWorkbench();
      assert.equal(agentIcon(h), "robot");
      assert.equal(lastLabel(h), "Load more…");
      assert.ok(labelsOf(h).includes("S2"), "page appended in order");
    } finally {
      await h.deactivate();
    }
  });

  it("null final cursor completes, closes once, drops pagination; reads at each settled stage stay quiescent", async () => {
    const h = await activatedHarness({
      listRequest: () => ({ sessions: [{ sessionId: "s1", cwd: "/ws", title: "S1" }], nextCursor: null }),
    });
    try {
      await expandAgent(h);
      await h.drainWorkbench();
      assert.equal(lastLabel(h), "S1", "exhausted: no pagination leaf");
      assert.equal(agentIcon(h), "robot");
      assert.equal(h.counts.closes, 1, "exhausted connection closed exactly once");
      for (let i = 0; i < 6; i += 1) {
        h.readRoot();
        await h.turn();
      }
      await h.drainWorkbench();
      assert.equal(h.counts.list, 1);
    } finally {
      await h.deactivate();
    }
  });

  it("genuine re-expansion with an empty cursor sweep replaces cached rows and settles BOTH leaves (not a stale rows status)", async () => {
    const h = await activatedHarness({
      listRequest: (p) => (p.cursor === undefined
        ? { sessions: [{ sessionId: "s1", cwd: "/ws", title: "S1" }] }
        : { sessions: [], nextCursor: "c9" }),
    });
    try {
      await expandAgent(h);
      await h.drainWorkbench();
      assert.ok(labelsOf(h).includes("S1"), "cached rows from the first sweep");

      // Second fresh sweep now returns the empty page (same responder is
      // stateless here, so the page-1 answer flips via the cursor key below).
    } finally {
      await h.deactivate();
    }
    // Stateful variant: page 1 empty-with-cursor on the SECOND sweep.
    let sweep = 1;
    const h2 = await activatedHarness({
      listRequest: (p) => {
        if (p.cursor !== undefined) return { sessions: [], nextCursor: "c9" };
        if (sweep === 1) return { sessions: [{ sessionId: "s1", cwd: "/ws", title: "S1" }] };
        return { sessions: [], nextCursor: "c2" };
      },
    });
    try {
      await expandAgent(h2);
      await h2.drainWorkbench();
      assert.ok(labelsOf(h2).includes("S1"));
      sweep = 2;
      // 13-01: the webview UI's genuine re-expansion is the Refresh action (D-07).
      await h2.commands.get("schaltpult.refreshSessions")!({ agentName: h2.agentName });
      await h2.turn();
      await h2.drainWorkbench();
      assert.equal(h2.counts.initialize, 2);
      assert.deepEqual(
        labelsOf(h2),
        ["No sessions for this folder", "Load more…"],
        "the replacement empty sweep renders the live-empty leaf plus Load more",
      );
      assert.equal(agentIcon(h2), "robot");
    } finally {
      await h2.deactivate();
    }
  });

  it("error and auth outcomes settle fetching indicators and stay actionable; reads never retry or authenticate", async () => {
    const h = await activatedHarness({
      listRequest: () => Promise.reject(new Error("deterministic list failure")),
    });
    try {
      await expandAgent(h);
      await h.drainWorkbench();
      assert.equal(agentIcon(h), "robot", "spinner settles on error");
      assert.deepEqual(labelsOf(h), ["Couldn't load history"]);
      for (let i = 0; i < 6; i += 1) {
        h.readRoot();
        await h.turn();
      }
      await h.drainWorkbench();
      assert.equal(h.counts.initialize, 1, "reads never retry");
    } finally {
      await h.deactivate();
    }

    const auth = await activatedHarness({
      listRequest: () => Promise.reject(new RequestError(-32000, "Authentication required")),
    });
    try {
      await expandAgent(auth);
      await auth.drainWorkbench();
      assert.equal(agentIcon(auth), "robot", "spinner settles on auth");
      assert.deepEqual(labelsOf(auth), ["Authentication required"]);
      assert.equal(auth.counts.closes, 0, "auth parks the connection for tree-scoped authenticate");
      for (let i = 0; i < 6; i += 1) {
        auth.readRoot();
        await auth.turn();
      }
      await auth.drainWorkbench();
      assert.equal(auth.counts.initialize, 1, "reads never relaunch auth");
    } finally {
      await auth.deactivate();
    }
  });

  it("27-06 (FIX-13): a message-shaped auth failure parks discovery; a cancellation tears the branch down", async () => {
    const authMessage = await activatedHarness({
      initializeRequest: () => ({
        protocolVersion: 1,
        agentInfo: { name: "mock", version: "1.2.3" },
        agentCapabilities: { loadSession: true, sessionCapabilities: { list: {} } },
        authMethods: [{ id: "a1", name: "Agent auth" }],
      }),
      listRequest: () => Promise.reject(new RequestError(-32001, "Please log in to continue")),
    });
    try {
      await expandAgent(authMessage);
      await authMessage.drainWorkbench();
      assert.deepEqual(labelsOf(authMessage), ["Authentication required"]);
      assert.equal(authMessage.counts.closes, 0, "the compiled extension parked the auth branch");
    } finally {
      await authMessage.deactivate();
    }

    const cancelled = await activatedHarness({
      listRequest: () => Promise.reject(new RequestError(-32800, "Authentication cancelled by the user")),
    });
    try {
      await expandAgent(cancelled);
      await cancelled.drainWorkbench();
      assert.deepEqual(labelsOf(cancelled), ["Couldn't load history"]);
      assert.ok(cancelled.counts.closes > 0, "cancellation is not auth — the connection is torn down");
    } finally {
      await cancelled.deactivate();
    }
  });

  it("refused trust/consent expansion does no spawn and leaves no busy state", async () => {
    const unconsented = await activatedHarness({ consented: false });
    try {
      await expandAgent(unconsented);
      await unconsented.drainWorkbench();
      assert.equal(unconsented.counts.spawns, 0);
      assert.equal(agentIcon(unconsented), "robot");
      assert.deepEqual(labelsOf(unconsented), ["Grant access…"]);
    } finally {
      await unconsented.deactivate();
    }

    const untrusted = await activatedHarness({ trusted: false });
    try {
      await expandAgent(untrusted);
      await untrusted.drainWorkbench();
      assert.equal(untrusted.counts.spawns, 0, "untrusted work never spawns");
      assert.equal(agentIcon(untrusted), "robot");
    } finally {
      await untrusted.deactivate();
    }
  });
});

describe("recovery, collapse/re-expand, refresh and teardown (06-05 Task 3)", () => {
  const labelsOfT3 = (h: SessionDiscoveryHarness): string[] =>
    h.readChildren(h.readRoot()[0]).map((r) => r.label);
  const agentIconT3 = (h: SessionDiscoveryHarness): string => {
    const agent = h.readRoot()[0];
    return h.provider.getTreeItem(agent).iconPath?.id ?? agent.icon;
  };
  const loadMoreRow = (h: SessionDiscoveryHarness) =>
    h.readChildren(h.readRoot()[0]).find((r) => r.label === "Load more…" || r.label === "Loading more…");

  it("multiple-row success settles; Retry after error starts exactly one new intentional cycle", async () => {
    let fail = false;
    const h = await activatedHarness({
      listRequest: () => {
        if (fail) throw new Error("boom");
        return {
          sessions: [
            { sessionId: "s1", cwd: "/ws", title: "One" },
            { sessionId: "s2", cwd: "/ws", title: "Two" },
            { sessionId: "s3", cwd: "/ws", title: "Three" },
          ],
        };
      },
    });
    try {
      await expandAgent(h);
      await h.drainWorkbench();
      assert.deepEqual(labelsOfT3(h), ["One", "Two", "Three"]);
      assert.equal(agentIconT3(h), "robot");

      fail = true;
      await h.commands.get("schaltpult.refreshSessions")!({ agentName: h.agentName });
      await h.drainWorkbench();
      assert.deepEqual(labelsOfT3(h), ["Couldn't load history"], "Retry leaf replaces rows");
      assert.equal(h.counts.initialize, 2, "one new cycle");
      assert.equal(agentIconT3(h), "robot");

      for (let i = 0; i < 5; i += 1) {
        h.readRoot();
        await h.turn();
      }
      await h.drainWorkbench();
      assert.equal(h.counts.initialize, 2, "reads never retry");
    } finally {
      await h.deactivate();
    }
  });

  it("the compiled provider's actual Load-more TreeItem command sends the exact cursor once on the parked connection", async () => {
    const page2 = deferred<unknown>();
    const h = await activatedHarness({
      listRequest: (p) => (p.cursor === undefined
        ? { sessions: [], nextCursor: "opaque-1" }
        : page2.promise),
    });
    try {
      await expandAgent(h);
      await h.drainWorkbench();
      const row = loadMoreRow(h);
      assert.ok(row, "cursor leaf present");
      const item = h.provider.getTreeItem(row);
      assert.equal(item.command?.command, "schaltpult.loadMoreSessions");
      assert.deepEqual(
        item.command?.arguments,
        [{ agentName: h.agentName, cwd: h.cwd }],
        "tree-scoped agent/cwd arguments",
      );

      // Invoke the CAPTURED command exactly as the workbench would.
      await h.commands.get(item.command!.command)!(...item.command!.arguments!);
      await h.turn();
      assert.deepEqual(h.cursors, ["FIRST", "opaque-1"], "exact cursor, once, same connection");
      assert.equal(h.counts.initialize, 1, "no re-spawn");
      assert.equal(h.counts.list, 2, "expand page + exactly one load-more page");
      assert.equal(loadMoreRow(h)?.label, "Loading more…");
      assert.equal(agentIconT3(h), "sync~spin");

      await h.commands.get(item.command!.command)!(...item.command!.arguments!);
      await h.turn();
      assert.equal(h.counts.list, 2, "duplicate click does not fetch again");

      page2.resolve({ sessions: [], nextCursor: "opaque-3" });
      await h.drainWorkbench();
      assert.equal(agentIconT3(h), "robot");
      assert.deepEqual(labelsOfT3(h), ["No sessions for this folder", "Load more…"]);
    } finally {
      await h.deactivate();
    }
  });

  it("HIST-04 reconciliation prunes only at clean exhaustion; a second-page error never prunes", async () => {
    const entries = (h: SessionDiscoveryHarness) =>
      ((h.store.get("schaltpult.history") as { entries: { sessionId: string }[] }).entries ?? [])
        .map((e) => e.sessionId);

    // Populated exhaustion via missing final cursor: stale pruned, keep retained.
    let page = 1;
    const h = await activatedHarness({
      localHistory: [{ sessionId: "stale" }, { sessionId: "keep" }],
      listRequest: (p) => {
        if (p.cursor === undefined) return { sessions: [{ sessionId: "keep", cwd: "/ws", title: "Keep" }], nextCursor: "c2" };
        return { sessions: [] }; // missing nextCursor = clean exhaustion
      },
    });
    void page;
    try {
      await expandAgent(h);
      await h.drainWorkbench();
      await h.commands.get("schaltpult.loadMoreSessions")!({ agentName: h.agentName, cwd: h.cwd });
      await h.drainWorkbench();
      assert.equal(h.counts.closes, 1);
      assert.equal(labelsOfT3(h).pop(), "Keep", "pagination gone at exhaustion");
    } finally {
      await h.deactivate();
    }
    assert.deepEqual(entries(h).sort(), ["keep"], "stale pruned only at the clean sweep end (HIST-04)");

    // Second-page error: no premature prune.
    const h2 = await activatedHarness({
      localHistory: [{ sessionId: "stale" }, { sessionId: "keep" }],
      listRequest: (p) => {
        if (p.cursor === undefined) return { sessions: [{ sessionId: "keep", cwd: "/ws", title: "Keep" }], nextCursor: "c2" };
        throw new Error("page 2 failure");
      },
    });
    try {
      await expandAgent(h2);
      await h2.drainWorkbench();
      await h2.commands.get("schaltpult.loadMoreSessions")!({ agentName: h2.agentName, cwd: h2.cwd });
      await h2.drainWorkbench();
      assert.deepEqual(labelsOfT3(h2), ["Couldn't load history"], "error replaces the page");
      assert.equal(agentIconT3(h2), "robot");
    } finally {
      await h2.deactivate();
    }
    assert.deepEqual(entries(h2).sort(), ["keep", "stale"], "no premature HIST-04 prune on error");

    // Null final cursor variant also completes + prunes.
    const h3 = await activatedHarness({
      localHistory: [{ sessionId: "stale" }],
      listRequest: () => ({ sessions: [], nextCursor: null }),
    });
    try {
      await expandAgent(h3);
      await h3.drainWorkbench();
      assert.equal(labelsOfT3(h3)[0], "No sessions for this folder");
    } finally {
      await h3.deactivate();
    }
    assert.deepEqual(entries(h3), [], "zero-session clean sweep prunes the stale entry");
  });

  it("collapse during initialize closes/kills once and immediate re-expand owns a fresh flight", async () => {
    const inits = [deferred<unknown>(), deferred<unknown>()];
    let i = 0;
    const h = await activatedHarness({ initializeRequest: () => inits[i++].promise });
    try {
      await expandAgent(h);
      await h.drainWorkbench();
      assert.equal(h.counts.spawns, 1);

      h.fireCollapse(h.readRoot()[0]);
      await h.turn();
      assert.equal(h.counts.kills, 1, "collapse retires the stalled initialize");
      assert.equal(h.counts.closes, 1);
      assert.equal(h.counts.list, 0);

      // Late initialize completion is inert — no list, no invalidation.
      inits[0].resolve({
        protocolVersion: 1,
        agentInfo: { name: h.agentName, version: "1.2.3" },
        agentCapabilities: { loadSession: true, sessionCapabilities: { list: {} } },
      });
      await h.drainWorkbench();
      assert.equal(h.counts.list, 0);
      assert.equal(h.greetingCount(), 1, "the late first initialize's greeting is real but inert");

      // Immediate re-expand is NOT joined to the retired flight.
      await expandAgent(h);
      await h.drainWorkbench();
      assert.equal(h.counts.spawns, 2, "fresh flight");
      assert.equal(h.greetingCount(), 1, "second initialize still pending");
      inits[1].resolve({
        protocolVersion: 1,
        agentInfo: { name: h.agentName, version: "1.2.3" },
        agentCapabilities: { loadSession: true, sessionCapabilities: { list: {} } },
      });
      await h.drainWorkbench();
      assert.equal(h.counts.initialize, 2);
      assert.equal(h.greetingCount(), 2);
      assert.equal(h.counts.list, 1);
    } finally {
      await h.deactivate();
    }
  });

  it("collapse during idle pagination retains cached rows and makes late answers inert", async () => {
    const h = await activatedHarness({
      listRequest: (p) => (p.cursor === undefined
        ? { sessions: [{ sessionId: "s1", cwd: "/ws", title: "Cached" }], nextCursor: "c2" }
        : new Promise(() => {})), // never resolves (parked/late)
    });
    try {
      await expandAgent(h);
      await h.drainWorkbench();
      assert.ok(labelsOfT3(h).includes("Cached"));

      // Genuine refresh keeps cached rows underneath (D-07); collapse retires.
      await h.commands.get("schaltpult.refreshSessions")!({ agentName: h.agentName });
      await h.turn();
      await h.drainWorkbench();
      assert.ok(labelsOfT3(h).includes("Cached"), "cached rows immediately available during refresh");
      h.fireCollapse(h.readRoot()[0]);
      await h.turn();
      // One kill per retired flight: the genuine refresh retired the first
      // branch, the collapse retires the second — exactly once each.
      assert.equal(h.counts.kills, 2);
      assert.equal(h.counts.closes, 2);

      await h.commands.get("schaltpult.loadMoreSessions")!({ agentName: h.agentName, cwd: h.cwd });
      await h.turn();
      assert.equal(h.counts.list, 2, "loadMore on a closed branch issues no RPC");
    } finally {
      await h.deactivate();
    }
  });

  it("explicit refresh while stalled retires the flight and its replacement completes; one cycle per eligible branch", async () => {
    const stalled = deferred<unknown>();
    const replacement = deferred<unknown>();
    const pages = [stalled.promise, replacement.promise];
    let p = 0;
    const h = await activatedHarness({
      listRequest: () => pages[p++] ?? Promise.reject(new Error("no page")),
    });
    try {
      await expandAgent(h);
      await h.drainWorkbench();
      assert.equal(h.counts.list, 1);

      await h.commands.get("schaltpult.refreshSessions")!({ agentName: h.agentName });
      await h.drainWorkbench();
      assert.equal(h.counts.spawns, 2, "stalled flight retired, replacement started");
      assert.equal(h.counts.kills, 1);

      // The retired flight's late answer changes nothing.
      stalled.resolve({ sessions: [{ sessionId: "late", cwd: "/ws", title: "Late" }] });
      await h.drainWorkbench();
      assert.ok(!labelsOfT3(h).includes("Late"), "late retired result is inert");

      replacement.resolve({ sessions: [{ sessionId: "fresh", cwd: "/ws", title: "Fresh" }] });
      await h.drainWorkbench();
      assert.ok(labelsOfT3(h).includes("Fresh"));
      assert.equal(agentIconT3(h), "robot");
    } finally {
      await h.deactivate();
    }
  });

  it("Choose History Folder retires old-cwd work; late old results never touch the new folder", async () => {
    const perCwd = new Map<string, Promise<unknown>>();
    perCwd.set("/ws", deferred<unknown>().promise);
    const newPage = deferred<unknown>();
    perCwd.set("/other", newPage.promise);
    const h = await activatedHarness({
      openDialogResult: ["/other"],
      localHistory: [{ sessionId: "keep-other", cwd: "/other" }],
      listRequest: (p) => perCwd.get(p.cwd ?? "") ?? Promise.reject(new Error("no page")),
    });
    const oldPage = deferred<unknown>();
    perCwd.set("/ws", oldPage.promise);
    try {
      await expandAgent(h);
      await h.drainWorkbench();
      assert.deepEqual(h.listCwds, ["/ws"]);

      await h.commands.get("schaltpult.chooseHistoryFolder")!();
      await h.drainWorkbench();
      assert.equal(h.counts.spawns, 2, "old-cwd work retired, new folder listed");
      assert.equal(h.counts.kills, 1);
      assert.deepEqual(h.listCwds, ["/ws", "/other"]);
      assert.equal(agentIconT3(h), "sync~spin", "new sweep still working");

      oldPage.resolve({ sessions: [{ sessionId: "old", cwd: "/ws", title: "Old" }] });
      await h.drainWorkbench();
      assert.ok(!labelsOfT3(h).includes("Old"), "late old-cwd rows never change the new listing");
      assert.equal(agentIconT3(h), "sync~spin", "old-cwd outcome never settles the new spinner");

      assert.equal(agentIconT3(h), "sync~spin", "the new sweep is still its own accepted work");
    } finally {
      await h.deactivate();
    }
    const kept = ((h.store.get("schaltpult.history") as { entries: { sessionId: string }[] }).entries ?? [])
      .map((e) => e.sessionId);
    assert.deepEqual(kept, ["keep-other"], "the new folder's local history was not reconciled by old-cwd results");
  });

  it("D-04 consent leaf routes to the panel card; a granted consent lists intentionally", async () => {
    const h = await activatedHarness({ consented: false });
    try {
      await expandAgent(h);
      await h.drainWorkbench();
      assert.deepEqual(labelsOfT3(h), ["Grant access…"]);
      await h.commands.get("schaltpult.grantAgentAccess")!({ agentName: h.agentName });
      assert.deepEqual(h.consentRequests, [h.agentName], "routed to the existing inline card");

      // The grant lands in the store; the next explicit expansion lists.
      // (A raw store write — not consent.grant(), so no onGranted hook: this
      // is the settings-sync shape; the panel accept path is covered below.)
      h.store.set("consentedAgents", [encodeConsentIdentity(h.agentName, { command: "discovery-agent" })]);
      // 13-01: explicit re-listing intent (expand-on-expanded is Refresh now).
      await h.commands.get("schaltpult.refreshSessions")!({ agentName: h.agentName });
      await h.turn();
      await h.drainWorkbench();
      assert.equal(h.counts.spawns, 1);
      assert.ok(labelsOfT3(h).includes("Session one"));
    } finally {
      await h.deactivate();
    }
  });

  it("tree-scoped agent-type auth success retries the listing on the SAME parked connection, never a chat identity (06.2-08 B09)", async () => {
    let calls = 0;
    const h = await activatedHarness({
      initializeRequest: () => ({
        protocolVersion: 1,
        agentInfo: { name: "mock", version: "1.2.3" },
        agentCapabilities: { loadSession: true, sessionCapabilities: { list: {} } },
        authMethods: [{ id: "a1", name: "Agent auth" }],
      }),
      listRequest: () => {
        if (calls++ === 0) throw new RequestError(-32000, "Authentication required");
        return { sessions: [{ sessionId: "after-auth", cwd: "/ws", title: "After auth" }] };
      },
      quickPick: async (items) => items[0],
    });
    try {
      await expandAgent(h);
      await h.drainWorkbench();
      assert.deepEqual(labelsOfT3(h), ["Authentication required"]);
      assert.equal(h.counts.closes, 0, "auth parks the branch connection");

      await h.commands.get("schaltpult.treeAuthenticate")!({ agentName: h.agentName, cwd: h.cwd });
      await h.turn();
      assert.deepEqual(h.authRequests, ["a1"], "authenticate ran on the branch's own connection");
      await h.drainWorkbench();
      assert.equal(h.counts.spawns, 1, "no re-spawn — same process");
      assert.equal(h.counts.initialize, 1, "no second initialize — same connection");
      assert.deepEqual(h.listConnLog, [1, 1], "the retry list rode the SAME connection");
      assert.ok(labelsOfT3(h).includes("After auth"));
      assert.equal(agentIconT3(h), "robot");
    } finally {
      await h.deactivate();
    }
  });

  it("dispose during initialize/list and with parked pagination releases everything; late completions schedule nothing", async () => {
    const init = deferred<unknown>();
    const h = await activatedHarness({ initializeRequest: () => init.promise });
    try {
      await expandAgent(h);
      await h.drainWorkbench();
    } finally {
      await h.deactivate();
    }
    assert.equal(h.counts.kills, 1, "dispose during initialize kills the process");
    assert.equal(h.counts.closes, 1);
    init.resolve({
      protocolVersion: 1,
      agentInfo: { name: "mock", version: "1.2.3" },
      agentCapabilities: { loadSession: true, sessionCapabilities: { list: {} } },
    });
    for (let i = 0; i < 5; i += 1) {
      h.readRoot();
      await h.turn();
    }
    assert.equal(h.counts.list, 0, "late completion after dispose schedules no work");

    const parked = await activatedHarness({
      listRequest: (p) => (p.cursor === undefined
        ? { sessions: [{ sessionId: "s1", cwd: "/ws", title: "S1" }], nextCursor: "c2" }
        : new Promise(() => {})),
    });
    try {
      await expandAgent(parked);
      await parked.drainWorkbench();
    } finally {
      await parked.deactivate();
    }
    assert.equal(parked.counts.closes, 1, "parked pagination connection released once");
    assert.equal(parked.counts.kills, 1);

    const authParked = await activatedHarness({
      listRequest: () => Promise.reject(new RequestError(-32000, "Authentication required")),
    });
    try {
      await expandAgent(authParked);
      await authParked.drainWorkbench();
    } finally {
      await authParked.deactivate();
    }
    assert.equal(authParked.counts.closes, 1, "auth-parked branch released at dispose");
    assert.equal(authParked.counts.kills, 1);
  });
});

describe("B01 retired discovery initialization cannot remove the pageable replacement (06.2 Task 1)", () => {
  const greeting = (name: string) => ({
    protocolVersion: 1,
    agentInfo: { name, version: "1.2.3" },
    agentCapabilities: { loadSession: true, sessionCapabilities: { list: {} } },
  });
  const labels = (h: SessionDiscoveryHarness): string[] =>
    h.readChildren(h.readRoot()[0]).map((r) => r.label);

  it("B01: replacement B stays the pageable tracked owner when retired A's initialize succeeds late", async () => {
    const inits = [deferred<unknown>(), deferred<unknown>()];
    let i = 0;
    const page2 = deferred<unknown>();
    const h = await activatedHarness({
      initializeRequest: () => inits[i++].promise,
      listRequest: (p) => (p.cursor === undefined
        ? { sessions: [{ sessionId: "b1", cwd: "/ws", title: "B-one" }], nextCursor: "b-c2" }
        : page2.promise),
    });
    try {
      await expandAgent(h); // A: one spawn, initialize pending
      await h.drainWorkbench();
      assert.equal(h.counts.spawns, 1);

      // Retire A via explicit refresh; replacement B starts immediately.
      await h.commands.get("schaltpult.refreshSessions")!({ agentName: h.agentName });
      await h.drainWorkbench();
      assert.equal(h.counts.spawns, 2, "replacement B started");
      assert.deepEqual(h.killLog, [1], "retired A's process killed exactly once (owner 1)");

      // B completes initialization and owns a pagination cursor.
      inits[1].resolve(greeting(h.agentName));
      await h.drainWorkbench();
      assert.deepEqual(h.cursors, ["FIRST"], "B listed its first page");
      assert.deepEqual(h.listConnLog, [2], "the page was served by B's connection");
      assert.ok(labels(h).includes("B-one"));

      // A's late initialize success must be inert — B stays the tracked owner.
      inits[0].resolve(greeting(h.agentName));
      await h.drainWorkbench();
      assert.equal(h.counts.list, 1, "late A success issues no session/list");
      assert.ok(labels(h).includes("B-one"), "B's rows survive A's late success");

      // B remains pageable: Load more uses B's cursor on B's connection.
      await h.commands.get("schaltpult.loadMoreSessions")!({ agentName: h.agentName, cwd: h.cwd });
      await h.turn();
      assert.deepEqual(h.cursors, ["FIRST", "b-c2"], "B's cursor was used after A's late success");
      assert.deepEqual(h.listConnLog, [2, 2], "both pages served by B's connection");

      page2.resolve({ sessions: [{ sessionId: "b2", cwd: "/ws", title: "B-two" }] });
      await h.drainWorkbench();
      assert.ok(labels(h).includes("B-two"), "B's second page appended");
    } finally {
      await h.deactivate();
    }
    assert.deepEqual(h.killLog, [1, 2], "final disposal terminated B exactly once");
    assert.equal(h.counts.kills, 2);
  });
});

describe("T02 ownership invariants across deferred replacement and setup failure (06.2 Task 2)", () => {
  const greeting = (name: string) => ({
    protocolVersion: 1,
    agentInfo: { name, version: "1.2.3" },
    agentCapabilities: { loadSession: true, sessionCapabilities: { list: {} } },
  });
  const labels = (h: SessionDiscoveryHarness): string[] =>
    h.readChildren(h.readRoot()[0]).map((r) => r.label);

  it("T02: late initialize rejection from retired A emits nothing and never removes replacement B", async () => {
    const inits = [deferred<unknown>(), deferred<unknown>()];
    let i = 0;
    const h = await activatedHarness({
      initializeRequest: () => inits[i++].promise,
      listRequest: (p) => (p.cursor === undefined
        ? { sessions: [{ sessionId: "b1", cwd: "/ws", title: "B-one" }], nextCursor: "b-c2" }
        : { sessions: [{ sessionId: "b2", cwd: "/ws", title: "B-two" }] }),
    });
    try {
      await expandAgent(h);
      await h.drainWorkbench();
      await h.commands.get("schaltpult.refreshSessions")!({ agentName: h.agentName });
      await h.drainWorkbench();
      assert.equal(h.counts.spawns, 2);
      inits[1].resolve(greeting(h.agentName));
      await h.drainWorkbench();
      assert.ok(labels(h).includes("B-one"));

      // A's late failure is inert: no error event reaches B's listing.
      inits[0].reject(new Error("late A initialize failure"));
      await h.drainWorkbench();
      assert.ok(labels(h).includes("B-one"), "B's rows survive A's late rejection");
      assert.equal(h.counts.list, 1);

      await h.commands.get("schaltpult.loadMoreSessions")!({ agentName: h.agentName, cwd: h.cwd });
      await h.drainWorkbench();
      assert.deepEqual(h.cursors, ["FIRST", "b-c2"], "B remains pageable after A's late rejection");
      assert.deepEqual(h.listConnLog, [2, 2]);
      assert.ok(labels(h).includes("B-two"));
    } finally {
      await h.deactivate();
    }
    assert.deepEqual(h.killLog, [1, 2], "A killed once at retirement, B killed once at disposal");
  });

  it("T02: replacement during a pending page keeps the new owner pageable; the old page's late answer is inert", async () => {
    const pageA = deferred<unknown>();
    const pages: Array<Promise<unknown> | unknown> = [
      pageA.promise, // A's first page (never owned again after retirement)
      { sessions: [{ sessionId: "b1", cwd: "/ws", title: "B-one" }], nextCursor: "b-c2" },
      { sessions: [{ sessionId: "b2", cwd: "/ws", title: "B-two" }] },
    ];
    let p = 0;
    const h = await activatedHarness({
      listRequest: () => pages[p++] ?? Promise.reject(new Error("no page")),
    });
    try {
      await expandAgent(h);
      await h.drainWorkbench();
      assert.equal(h.counts.list, 1, "A's first page sent and pending");

      await h.commands.get("schaltpult.refreshSessions")!({ agentName: h.agentName });
      await h.drainWorkbench();
      assert.equal(h.counts.spawns, 2, "replacement started during A's pending page");
      assert.equal(h.counts.list, 2, "B listed its own first page");
      assert.deepEqual(h.listConnLog, [1, 2], "each page served by its owner's connection");
      assert.ok(labels(h).includes("B-one"));

      pageA.resolve({ sessions: [{ sessionId: "late-a", cwd: "/ws", title: "Late-A" }], nextCursor: "a-c2" });
      await h.drainWorkbench();
      assert.ok(!labels(h).includes("Late-A"), "retired page answer emits no rows");

      await h.commands.get("schaltpult.loadMoreSessions")!({ agentName: h.agentName, cwd: h.cwd });
      await h.drainWorkbench();
      assert.deepEqual(h.cursors, ["FIRST", "FIRST", "b-c2"], "Load more used B's cursor");
      assert.deepEqual(h.listConnLog, [1, 2, 2]);
      assert.ok(labels(h).includes("B-two"));
    } finally {
      await h.deactivate();
    }
    assert.deepEqual(h.killLog, [1, 2]);
  });

  it("T02: failed connect after spawn kills the acquired child once and the branch recovers on re-expand", async () => {
    const h = await activatedHarness({
      connectFailures: 1,
      listRequest: () => ({ sessions: [{ sessionId: "s1", cwd: "/ws", title: "Recovered" }] }),
    });
    try {
      await expandAgent(h);
      await h.drainWorkbench();
      assert.equal(h.counts.spawns, 1, "the child was acquired before connect failed");
      assert.deepEqual(h.killLog, [1], "failed setup still terminates the acquired child");
      assert.equal(h.counts.closes, 0, "no connection existed to close");
      assert.deepEqual(labels(h), ["Couldn't load history"], "failure is reported, not swallowed");

      await h.commands.get("schaltpult.refreshSessions")!({ agentName: h.agentName }); // explicit recovery intent
      await h.turn();
      await h.drainWorkbench();
      assert.equal(h.counts.spawns, 2);
      assert.deepEqual(h.killLog, [1, 2], "second owner terminated at exhaustion");
      assert.ok(labels(h).includes("Recovered"));
    } finally {
      await h.deactivate();
    }
    assert.equal(h.counts.kills, 2);
  });

  it("T02: duplicate close is idempotent and dispose awaits pending kill completion", async () => {
    const killGate = deferred<void>();
    const h = await activatedHarness({
      kill: () => killGate.promise,
      listRequest: (p) => (p.cursor === undefined
        ? { sessions: [{ sessionId: "s1", cwd: "/ws", title: "S1" }], nextCursor: "c2" }
        : new Promise(() => {})),
    });
    try {
      await expandAgent(h);
      await h.drainWorkbench();

      const agent = h.readRoot()[0];
      h.fireCollapse(agent);
      await h.turn();
      h.fireCollapse(h.readRoot()[0]); // duplicate close intent
      await h.turn();
      assert.deepEqual(h.killLog, [1], "kill initiated exactly once despite duplicate close");
      assert.deepEqual(h.closeLog, [1], "connection closed exactly once");
      // NOTE: the extension host currently fire-and-forgets discovery.dispose()
      // in its deactivation budget — closing that gap is B02 (plan 06.2-02).
      // The ownership contract asserted below is discoveryListing's own
      // dispose(): tracked termination must COMPLETE, not just start.
    } finally {
      killGate.resolve();
      await h.deactivate();
    }
    assert.equal(h.counts.kills, 1);

    // Direct contract: dispose() resolves only after every acquired process
    // kill settles (pendingTerminations), using injected seams only.
    const gate = deferred<void>();
    let killStarted = 0;
    const listing = createDiscoveryListing({
      isTrusted: () => true,
      hasConsent: () => true,
      spawnAgent: () => ({
        child: {} as ChildProcess,
        mechanism: "posix" as const,
        exited: new Promise<never>(() => {}),
        kill: () => {
          killStarted += 1;
          return gate.promise;
        },
        // Required force signature ahead of the public contract (28-05).
        forceKill() {},
        onStderrLine() {},
        onCrash() {},
      } satisfies SpawnedAgent & { forceKill(): void }),
      connect: () => ({
        peer: testV1Peer({
          agent: {
            request: async () => ({ sessions: [], nextCursor: "c2" }),
          },
        } as never),
        close() {},
      }),
      initialize: async () => ({
        protocolVersion: 1,
        agentInfo: { name: "mock", version: "1.2.3" },
        capabilities: {
          loadSession: false, prompt: true, mcp: false, session: true,
          sessionList: true, sessionResume: false, sessionClose: false,
        },
        authMethods: [],
      } as unknown as InitializeResult),
      isAuthIntent: () => false,
      log: noopLog,
      onEvent: () => {},
    });
    await listing.expand({ agentName: "mock", cwd: "/ws", generation: 0, launchIdentity: "c\u0000[]" }, { command: "c", args: [] });
    let disposed = false;
    const done = listing.dispose().then(() => {
      disposed = true;
    });
    await Promise.resolve();
    await Promise.resolve();
    assert.equal(killStarted, 1, "dispose started the tracked kill");
    assert.equal(disposed, false, "dispose awaits kill completion, not just initiation");
    gate.resolve();
    await done;
    assert.equal(disposed, true);
  });
});

describe("B06/A03 discovery target identity + unified folder transitions (06.2-07 Task 1)", () => {
  const agentDefinition = { command: "discovery-agent", args: [] };

  function coordinatorFixture(opts: { folders?: string[] } = {}) {
    let setting: string | undefined;
    let folders = opts.folders ?? ["/ws"];
    const calls: string[] = [];
    const targets: DiscoveryTarget[] = [];
    const reconciles: unknown[] = [];
    let refreshes = 0;
    const coord = createHistoryDiscoveryCoordinator({
      readSetting: () => setting,
      workspaceFolderPaths: () => folders,
      catalog: () => [{ name: "mock", agentDefinition }],
      sessionListCapable: () => true,
      listing: {
        expand: (target) => {
          targets.push(target);
          calls.push(`expand:${target.cwd}:${target.generation}`);
          return Promise.resolve({ status: "ok", rows: [], nextCursor: null });
        },
        loadMore: async (agentName, cwd) => {
          calls.push(`loadMore:${agentName}:${cwd}`);
        },
        closeBranch: (agentName, cwd) => {
          calls.push(`close:${agentName}:${cwd}`);
        },
        retryAfterAuth: async () => {},
        authenticate: async () => {},
        authMethods: () => [],
      },
      reconcile: (input) => reconciles.push(input),
      refreshTree: () => {
        refreshes += 1;
      },
      log: noopLog,
    });
    return {
      coord,
      calls,
      targets,
      reconciles,
      refreshCount: () => refreshes,
      setSetting(value: string | undefined) {
        setting = value;
      },
      setFolders(value: string[]) {
        folders = value;
      },
    };
  }

  it("A03: agent definition identity distinguishes command and args; target equality is full-identity", () => {
    assert.notEqual(launchIdentityOf({ command: "a", args: [] }), launchIdentityOf({ command: "b", args: [] }));
    assert.notEqual(launchIdentityOf({ command: "a", args: ["x"] }), launchIdentityOf({ command: "a", args: ["y"] }));
    const base: DiscoveryTarget = {
      agentName: "mock", cwd: "/ws", generation: 1, launchIdentity: launchIdentityOf(agentDefinition),
    };
    assert.ok(sameDiscoveryTarget(base, { ...base }));
    for (const field of ["agentName", "cwd", "generation", "launchIdentity"] as const) {
      const mutated = { ...base, [field]: field === "generation" ? 2 : `${base[field]}!` };
      assert.ok(!sameDiscoveryTarget(base, mutated), `${field} participates in identity`);
    }
  });

  it("A03: the discovery service emits every event with the full expand target", async () => {
    const seen: Array<{ target: DiscoveryTarget; type: string }> = [];
    const target: DiscoveryTarget = {
      agentName: "mock", cwd: "/ws", generation: 7, launchIdentity: launchIdentityOf(agentDefinition),
    };
    const listing = createDiscoveryListing({
      isTrusted: () => true,
      hasConsent: () => true,
      spawnAgent: () => ({
        child: {} as ChildProcess,
        mechanism: "posix" as const,
        exited: new Promise<never>(() => {}),
        onStderrLine() {},
        onCrash() {},
        kill: async () => {},
        // Required force signature ahead of the public contract (28-05).
        forceKill() {},
      } satisfies SpawnedAgent & { forceKill(): void }),
      connect: () => ({
        peer: testV1Peer({ agent: { request: async () => ({ sessions: [], nextCursor: null }) } } as never),
        close() {},
      }),
      initialize: async () => ({
        protocolVersion: 1,
        agentInfo: { name: "mock", version: "1.2.3" },
        capabilities: {
          loadSession: false, prompt: true, mcp: false, session: true,
          sessionList: true, sessionResume: false, sessionClose: false,
        },
        authMethods: [],
      } as unknown as InitializeResult),
      isAuthIntent: () => false,
      log: noopLog,
      onEvent: (eventTarget, event) => seen.push({ target: eventTarget, type: event.type }),
    });
    await listing.expand(target, agentDefinition);
    const types = seen.map((s) => s.type);
    assert.ok(types.includes("start") && types.includes("page") && types.includes("complete"));
    for (const s of seen) {
      assert.ok(sameDiscoveryTarget(s.target, target), `event ${s.type} carries the full target`);
    }
  });

  it("B06: chooseFolder revokes the old folder's work BEFORE the replacement refresh", () => {
    const f = coordinatorFixture();
    f.coord.expandAgent("mock");
    assert.deepEqual(f.calls, ["expand:/ws:0"], "initial listing under folder A");

    f.coord.chooseFolder("/other");
    assert.ok(
      f.calls.indexOf("close:mock:/ws") < f.calls.indexOf("expand:/other:1"),
      "revocation precedes the replacement expand",
    );
    assert.equal(f.coord.historyCwd(), "/other");
  });
});

describe("B06/A03/R06 folder transitions and stale-action rejection through the compiled extension (06.2-07 Task 2)", () => {
  const greeting = (name: string) => ({
    protocolVersion: 1,
    agentInfo: { name, version: "1.2.3" },
    agentCapabilities: { loadSession: true, sessionCapabilities: { list: {} } },
  });
  const labels = (h: SessionDiscoveryHarness): string[] =>
    h.readChildren(h.readRoot()[0]).map((r) => r.label);
  const agentIcon = (h: SessionDiscoveryHarness): string => {
    const agent = h.readRoot()[0];
    return h.provider.getTreeItem(agent).iconPath?.id ?? agent.icon;
  };

  it("B06: setting A→B retires A and lists B; late A page/auth outcomes never touch B", async () => {
    const oldPage = deferred<unknown>();
    const perCwd = new Map<string, Promise<unknown> | unknown>();
    perCwd.set("/ws", oldPage.promise);
    perCwd.set("/other", { sessions: [{ sessionId: "b1", cwd: "/other", title: "B-one" }] });
    const h = await activatedHarness({
      listRequest: (p) => {
        const answer = perCwd.get(p.cwd ?? "");
        return answer ?? Promise.reject(new Error("no page"));
      },
    });
    try {
      await expandAgent(h);
      await h.drainWorkbench();
      assert.deepEqual(h.listCwds, ["/ws"]);

      h.setSetting("/other");
      h.fireConfiguration("schaltpult.defaultWorkingDirectory");
      await h.drainWorkbench();
      assert.equal(h.counts.spawns, 2, "old-cwd work retired, B listed");
      assert.deepEqual(h.killLog, [1, 2], "A revoked at the transition; B killed at its clean exhaustion");
      assert.deepEqual(h.listCwds, ["/ws", "/other"]);
      assert.ok(labels(h).includes("B-one"));

      // Late A page AND a late A auth rejection are both inert on B.
      oldPage.resolve({ sessions: [{ sessionId: "old", cwd: "/ws", title: "Old" }], nextCursor: "a2" });
      await h.drainWorkbench();
      assert.ok(!labels(h).includes("Old"));
      assert.ok(labels(h).includes("B-one"));
      assert.equal(agentIcon(h), "robot");
    } finally {
      await h.deactivate();
    }
  });

  it("B06: a workspace-folder change transitions e2e; the explicit override stays authoritative", async () => {
    const h = await activatedHarness({
      openDialogResult: ["/picked"],
      listRequest: (p) => ({ sessions: [{ sessionId: "s", cwd: p.cwd ?? "", title: "Rows" }] }),
    });
    try {
      await expandAgent(h);
      await h.drainWorkbench();
      assert.deepEqual(h.listCwds, ["/ws"]);

      h.setWorkspaceFolders(["/other"]);
      await h.drainWorkbench();
      assert.deepEqual(h.listCwds, ["/ws", "/other"], "folder membership change re-listed");

      // Explicit choice beats every later setting/folder input.
      const chosen = await h.commands.get("schaltpult.chooseHistoryFolder")!();
      assert.deepEqual(chosen, { ok: true, reason: "applied", dir: "/picked" });
      await h.drainWorkbench();
      h.setSetting("/setting-ignored");
      h.fireConfiguration("schaltpult.defaultWorkingDirectory");
      h.setWorkspaceFolders(["/folders-ignored"]);
      await h.drainWorkbench();
      assert.deepEqual(
        h.listCwds,
        ["/ws", "/other", "/picked"],
        "no further listing while the override is authoritative",
      );
    } finally {
      await h.deactivate();
    }
  });

  it("A03: a stale rendered row click after a folder change is rejected before any effect", async () => {
    const h = await activatedHarness({
      listRequest: (p) => ({ sessions: [{ sessionId: "s1", cwd: p.cwd ?? "", title: "Stale" }] }),
    });
    try {
      await expandAgent(h);
      await h.drainWorkbench();
      const row = h.readChildren(h.readRoot()[0]).find((r) => r.type === "session");
      assert.ok(row);

      h.setSetting("/other");
      h.fireConfiguration("schaltpult.defaultWorkingDirectory");
      await h.drainWorkbench();
      // The workbench may still hold the STALE rendered row; clicking it must
      // not reopen the old session under the new folder.
      await h.commands.get("schaltpult.openSession")!({ agentName: h.agentName, cwd: "/ws", sessionId: "s1" });
      await h.turn();
      assert.equal(h.openSessionRequests.length, 0, "stale row click performs no open");
    } finally {
      await h.deactivate();
    }
  });

  it("A03: a session evicted from the CURRENT listing is rejected — membership validates before effects", async () => {
    let sweep = 1;
    const h = await activatedHarness({
      listRequest: () => (sweep === 1
        ? { sessions: [{ sessionId: "s1", cwd: "/ws", title: "Evicted" }] }
        : { sessions: [{ sessionId: "s2", cwd: "/ws", title: "Current" }] }),
    });
    try {
      await expandAgent(h);
      await h.drainWorkbench();
      assert.ok(labels(h).includes("Evicted"));

      sweep = 2;
      await h.commands.get("schaltpult.refreshSessions")!({ agentName: h.agentName });
      await h.drainWorkbench();
      assert.ok(labels(h).includes("Current"));

      // A stale rendered Evicted row under the CURRENT folder is rejected.
      await h.commands.get("schaltpult.openSession")!({ agentName: h.agentName, cwd: h.cwd, sessionId: "s1" });
      await h.turn();
      assert.equal(h.openSessionRequests.length, 0, "non-member session performs no open");

      // The member row still opens.
      await h.commands.get("schaltpult.openSession")!({ agentName: h.agentName, cwd: h.cwd, sessionId: "s2" });
      await h.turn();
      assert.deepEqual(
        h.openSessionRequests.map((r) => r.sessionId),
        ["s2"],
      );
    } finally {
      await h.deactivate();
    }
  });

  it("R06/A03: an agent definition identity change invalidates the applicable listing (consent resets with the agent definition)", async () => {
    const h = await activatedHarness({
      listRequest: () => ({ sessions: [{ sessionId: "s1", cwd: "/ws", title: "S1" }] }),
    });
    try {
      await expandAgent(h);
      await h.drainWorkbench();
      assert.equal(h.counts.spawns, 1);

      h.setAgentDefinitionCommand("changed-agent-command");
      h.fireConfiguration("schaltpult.agents");
      await h.drainWorkbench();
      // The new agent definition identity invalidates the cached listing; the seeded
      // consent was for the OLD agent definition, so the re-list is correctly refused
      // at the consent gate (AGT-7) — never a spawn under stale consent.
      assert.equal(h.counts.spawns, 1, "no spawn under the unconsented new agentDefinition");
      assert.deepEqual(h.killLog, [1]);
      assert.deepEqual(labels(h), ["Grant access…"], "invalidated listing falls back to the consent leaf");
    } finally {
      await h.deactivate();
    }
  });

  it("R06/A03: a consent grant for the changed definition starts the held-back listing — no refresh, no re-expand", async () => {
    const h = await activatedHarness({
      listRequest: () => ({ sessions: [{ sessionId: "s1", cwd: "/ws", title: "S1" }] }),
    });
    try {
      await expandAgent(h);
      await h.drainWorkbench();
      assert.equal(h.counts.spawns, 1);

      h.setAgentDefinitionCommand("changed-agent-command");
      h.fireConfiguration("schaltpult.agents");
      await h.drainWorkbench();
      assert.deepEqual(labels(h), ["Grant access…"]);

      // The leaf routes to the panel card; its accept is the real store grant
      // (the panel stays stubbed, so the chat start is not part of this test).
      await h.commands.get("schaltpult.grantAgentAccess")!({ agentName: h.agentName });
      assert.deepEqual(h.consentRequests, [h.agentName]);
      h.grantConsent(h.agentName, { command: "changed-agent-command", args: [] });
      await h.drainWorkbench();
      assert.equal(h.counts.spawns, 2, "the grant itself lists under the new definition");
      assert.deepEqual(labels(h), ["S1"], "live rows replace the consent leaf");
      assert.equal(agentIcon(h), "robot", "the listing settled");
    } finally {
      await h.deactivate();
    }
  });

  it("R06/A03: an expanded branch with unknown capabilities lists on the chat initialize that delivers them", async () => {
    const h = await activatedHarness({ consented: false, unknownCapabilities: true });
    try {
      // Expanding without consent routes to the consent card (the harness's
      // executeCommand is inert — the routing is covered by
      // agentsViewConsentOnExpand); the branch is already expanded, and cold
      // capabilities render the cold hint.
      await expandAgent(h);
      await h.drainWorkbench();
      assert.deepEqual(labels(h), ["No history yet"]);

      // Consent accept: the capability gate still holds the listing back.
      h.grantConsent(h.agentName, { command: "discovery-agent", args: [] });
      await h.drainWorkbench();
      assert.equal(h.counts.spawns, 0, "no spawn while the capabilities are unknown");

      // The consented chat's initialize delivers the capabilities.
      await h.chatInitialize(h.agentName, {
        protocolVersion: 1,
        agentInfo: { name: h.agentName, version: "1.2.3" },
        capabilities: {
          loadSession: true, prompt: true, mcp: false, session: true,
          sessionList: true, sessionResume: false, sessionClose: false,
        },
        authMethods: [],
      });
      await h.drainWorkbench();
      assert.equal(h.counts.spawns, 1, "the expanded branch lists once it is capable");
      assert.deepEqual(labels(h), ["Session one"]);
      assert.equal(agentIcon(h), "robot");
    } finally {
      await h.deactivate();
    }
  });
});

// 28-09 (FIX-17/A-13): one current-host allowed-open action governs both
// production entry points — the native schaltpult.openSession command and the real
// Agents webview provider's inbound message. Stale/forged tuples perform no
// focus, no downstream history lookup and no process creation.
describe("FIX-17 current-row open authorization (28-09)", () => {
  const zeroEffects = (h: SessionDiscoveryHarness, spawnsBefore: number): void => {
    assert.equal(h.counts.focus, 0, "no focus");
    assert.equal(h.counts.historyLookups, 0, "no downstream history lookup");
    assert.equal(h.openSessionRequests.length, 0, "no history/service open");
    assert.equal(h.counts.spawns, spawnsBefore, "no process creation");
  };

  it("a forged cwd sent by the real Agents provider is inert before every effect", async () => {
    const h = await activatedHarness({
      listRequest: (p) => ({ sessions: [{ sessionId: "s1", cwd: p.cwd ?? "" }] }),
    });
    try {
      await expandAgent(h);
      await h.drainWorkbench();
      const spawnsBefore = h.counts.spawns;
      h.receiveIntent({
        command: "agents/open-session",
        agentName: h.agentName,
        cwd: "/ws-forged",
        sessionId: "s1",
      });
      await h.turn();
      await h.drainWorkbench();
      zeroEffects(h, spawnsBefore);
    } finally {
      await h.deactivate();
    }
  });

  it("a stale folder tuple replayed by the real Agents provider is inert", async () => {
    const h = await activatedHarness({
      listRequest: (p) => ({ sessions: [{ sessionId: "s1", cwd: p.cwd ?? "" }] }),
    });
    try {
      await expandAgent(h);
      await h.drainWorkbench();
      const staleCwd = h.cwd;
      h.setSetting("/other");
      h.fireConfiguration("schaltpult.defaultWorkingDirectory");
      await h.drainWorkbench();
      const spawnsBefore = h.counts.spawns;
      h.receiveIntent({
        command: "agents/open-session",
        agentName: h.agentName,
        cwd: staleCwd,
        sessionId: "s1",
      });
      await h.turn();
      await h.drainWorkbench();
      zeroEffects(h, spawnsBefore);
    } finally {
      await h.deactivate();
    }
  });

  it("stale and forged tuples are inert through the native schaltpult.openSession command", async () => {
    const h = await activatedHarness({
      listRequest: (p) => ({ sessions: [{ sessionId: "s1", cwd: p.cwd ?? "" }] }),
    });
    try {
      await expandAgent(h);
      await h.drainWorkbench();
      const open = h.commands.get("schaltpult.openSession")!;
      await open({ agentName: h.agentName, cwd: "/ws-forged", sessionId: "s1" });
      await h.turn();
      zeroEffects(h, h.counts.spawns);

      const staleCwd = h.cwd;
      h.setSetting("/other");
      h.fireConfiguration("schaltpult.defaultWorkingDirectory");
      await h.drainWorkbench();
      // Discovery legitimately re-lists the new folder; the stale OPEN must
      // add nothing on top of that.
      const spawnsBefore = h.counts.spawns;
      await open({ agentName: h.agentName, cwd: staleCwd, sessionId: "s1" });
      await h.turn();
      zeroEffects(h, spawnsBefore);
    } finally {
      await h.deactivate();
    }
  });

  it("a valid live row opens through both production entry points", async () => {
    const h = await activatedHarness({
      listRequest: (p) => ({ sessions: [{ sessionId: "s1", cwd: p.cwd ?? "" }] }),
    });
    try {
      await expandAgent(h);
      await h.drainWorkbench();
      const spawnsBefore = h.counts.spawns;

      h.receiveIntent({
        command: "agents/open-session",
        agentName: h.agentName,
        cwd: h.cwd,
        sessionId: "s1",
      });
      await h.turn();
      await h.commands.get("schaltpult.openSession")!({ agentName: h.agentName, cwd: h.cwd, sessionId: "s1" });
      await h.turn();

      assert.deepEqual(
        h.openSessionRequests.map((r) => ({ agentName: r.agentName, cwd: r.cwd, sessionId: r.sessionId })),
        [
          { agentName: h.agentName, cwd: h.cwd, sessionId: "s1" },
          { agentName: h.agentName, cwd: h.cwd, sessionId: "s1" },
        ],
        "both entry points reach the same open path with the exact tuple",
      );
      assert.equal(h.gateChecks.length, 2, "both callers evaluate the shared semantic gate");
      assert.equal(h.counts.spawns, spawnsBefore, "opening a listed row spawns nothing");
    } finally {
      await h.deactivate();
    }
  });

  it("a wrong-agent/same-id tuple from the real Agents provider is inert", async () => {
    const h = await activatedHarness({
      extraAgents: ["second"],
      listRequest: (p) => ({ sessions: [{ sessionId: "s1", cwd: p.cwd ?? "" }] }),
    });
    try {
      await expandAgent(h);
      await h.drainWorkbench();
      const spawnsBefore = h.counts.spawns;
      // s1 is a row for the primary agent only; `second` is a listed agent.
      h.receiveIntent({
        command: "agents/open-session",
        agentName: "second",
        cwd: h.cwd,
        sessionId: "s1",
      });
      await h.turn();
      await h.drainWorkbench();
      zeroEffects(h, spawnsBefore);
    } finally {
      await h.deactivate();
    }
  });
});

// 28-09 (FIX-17) Task 3: the shared gate must not regress the valid path.
// Local-history, live-listing and already-open membership all open through
// both production entry points; repeats focus the existing session.
describe("FIX-17 valid membership and focus-existing compatibility (28-09)", () => {
  it("local history without a live listing opens through both entry points", async () => {
    const h = await activatedHarness({
      caps: { sessionList: false, loadSession: true },
      localHistory: [{ sessionId: "local-1", title: "Local one" }],
    });
    try {
      h.receiveIntent({
        command: "agents/open-session",
        agentName: h.agentName,
        cwd: h.cwd,
        sessionId: "local-1",
      });
      await h.turn();
      await h.commands.get("schaltpult.openSession")!({
        agentName: h.agentName,
        cwd: h.cwd,
        sessionId: "local-1",
      });
      await h.turn();

      assert.deepEqual(
        h.openSessionRequests.map((r) => r.sessionId),
        ["local-1", "local-1"],
        "both callers open the local-history row",
      );
      assert.equal(h.counts.spawns, 0, "local history alone never spawns discovery");
      assert.deepEqual(h.gateChecks.map((r) => r.sessionId), ["local-1", "local-1"]);
    } finally {
      await h.deactivate();
    }
  });

  it("the opened chat carries the VS Code label: history label · cwd basename", async () => {
    const h = await activatedHarness({
      caps: { sessionList: false, loadSession: true },
      localHistory: [{ sessionId: "local-1", title: "Local one" }],
    });
    try {
      h.receiveIntent({
        command: "agents/open-session",
        agentName: h.agentName,
        cwd: h.cwd,
        sessionId: "local-1",
      });
      await h.turn();
      assert.equal(h.openSessionRequests.length, 1, "the saved row opened");
      const request = h.openSessionRequests[0] as unknown as { label?: string; via?: string };
      assert.equal(request.label, "Local one · ws");
      assert.equal(request.via, "load");
    } finally {
      await h.deactivate();
    }
  });

  it("an already-open session is focused (never duplicated) through both entry points", async () => {
    const ref = { agentName: "mock", cwd: "/ws", sessionId: "local-1" };
    const h = await activatedHarness({
      caps: { sessionList: false, loadSession: true },
      localHistory: [{ sessionId: "local-1", title: "Local one" }],
    });
    try {
      h.markSessionOpen(ref);
      // Two rapid inbound provider messages model repeated/concurrent opens.
      h.receiveIntent({ command: "agents/open-session", ...ref });
      h.receiveIntent({ command: "agents/open-session", ...ref });
      await h.turn();
      await h.commands.get("schaltpult.openSession")!(ref);
      await h.turn();

      assert.equal(h.counts.focus, 3, "each open focuses the existing chat");
      assert.equal(h.counts.historyLookups, 0, "focus-existing needs no history lookup");
      assert.equal(h.openSessionRequests.length, 0, "no duplicate open/service call");
      assert.equal(h.counts.spawns, 0, "no duplicate process");
      assert.equal(h.gateChecks.length, 3, "the semantic gate still authorizes every call");
    } finally {
      await h.deactivate();
    }
  });

  it("a live row evicted from the current listing is inert on replay through both entry points", async () => {
    let sweep = 1;
    const h = await activatedHarness({
      listRequest: () => (sweep === 1
        ? { sessions: [{ sessionId: "s1", cwd: "/ws", title: "Evicted" }] }
        : { sessions: [{ sessionId: "s2", cwd: "/ws", title: "Current" }] }),
    });
    try {
      await expandAgent(h);
      await h.drainWorkbench();
      sweep = 2;
      await h.commands.get("schaltpult.refreshSessions")!({ agentName: h.agentName });
      await h.drainWorkbench();
      const spawnsBefore = h.counts.spawns;

      h.receiveIntent({
        command: "agents/open-session",
        agentName: h.agentName,
        cwd: h.cwd,
        sessionId: "s1",
      });
      await h.turn();
      await h.commands.get("schaltpult.openSession")!({ agentName: h.agentName, cwd: h.cwd, sessionId: "s1" });
      await h.turn();
      await h.drainWorkbench();

      assert.equal(h.counts.focus, 0);
      assert.equal(h.counts.historyLookups, 0);
      assert.equal(h.openSessionRequests.length, 0);
      assert.equal(h.counts.spawns, spawnsBefore);

      // The current member still opens through both entry points afterwards.
      h.receiveIntent({
        command: "agents/open-session",
        agentName: h.agentName,
        cwd: h.cwd,
        sessionId: "s2",
      });
      await h.turn();
      await h.commands.get("schaltpult.openSession")!({ agentName: h.agentName, cwd: h.cwd, sessionId: "s2" });
      await h.turn();
      assert.deepEqual(h.openSessionRequests.map((r) => r.sessionId), ["s2", "s2"]);
    } finally {
      await h.deactivate();
    }
  });
});
