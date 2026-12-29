// 06-05 (G-06-2): refresh-aware integration regressions against the REAL
// compiled extension/provider/discovery/initializeConnection/model/stores —
// only VS Code, spawn/transport/RPC boundaries and the chat panel are fake
// (test/support/sessionDiscoveryHarness.ts).
//
// Task 1 (tracer): explicit expansion produces exactly one initialize/list
// cycle and one greeting; observational reads produce zero work and the
// invalidation queue drains to quiescence.
// Task 2: fetching indicators are bound to ACCEPTED discovery work, and every
// cursor-bearing successful page exposes idle, actionable pagination.
import { RequestError } from "@agentclientprotocol/sdk/unstable";
import { SESSION_TREE_COPY } from "../src/sessionTree/model.js";
import { deferred } from "./support/deferred.js";
import assert from "node:assert/strict";
import { activatedHarness, agentRowOf, expandAgent, labelsOf, lastLabel, agentIcon, greeting } from "./support/sessionDiscoveryAssertions.js";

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
        [SESSION_TREE_COPY.noSessionsForFolder, SESSION_TREE_COPY.loadMore],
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
        [SESSION_TREE_COPY.noSessionsForFolder, SESSION_TREE_COPY.loadMore],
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
      assert.equal(lastLabel(h), SESSION_TREE_COPY.loadMore);

      await h.commands.get("schaltpult.loadMoreSessions")!({ agentName: h.agentName, cwd: h.cwd });
      await h.turn();
      assert.equal(lastLabel(h), SESSION_TREE_COPY.loadingMore);
      assert.equal(agentIcon(h), "sync~spin", "spinner owned by the accepted load-more");
      assert.ok(labelsOf(h).includes("S1"), "rows stay visible and clickable underneath");

      await h.commands.get("schaltpult.loadMoreSessions")!({ agentName: h.agentName, cwd: h.cwd });
      await h.turn();
      assert.deepEqual(h.cursors, ["FIRST", "cursor-2"], "duplicate load-more issues no second RPC");
      assert.equal(agentIcon(h), "sync~spin", "duplicate cannot clear the owning spinner");
      assert.equal(lastLabel(h), SESSION_TREE_COPY.loadingMore);

      page2.resolve({ sessions: [{ sessionId: "s2", cwd: h.cwd, title: "S2" }], nextCursor: "cursor-3" });
      await h.drainWorkbench();
      assert.equal(agentIcon(h), "robot");
      assert.equal(lastLabel(h), SESSION_TREE_COPY.loadMore);
      assert.ok(labelsOf(h).includes("S2"), "page appended in order");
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
        [SESSION_TREE_COPY.noSessionsForFolder, SESSION_TREE_COPY.loadMore],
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
      assert.deepEqual(labelsOf(h), [SESSION_TREE_COPY.loadHistoryFailed]);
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
      assert.deepEqual(labelsOf(auth), [SESSION_TREE_COPY.authenticationRequired]);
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
      assert.deepEqual(labelsOf(authMessage), [SESSION_TREE_COPY.authenticationRequired]);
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
      assert.deepEqual(labelsOf(cancelled), [SESSION_TREE_COPY.loadHistoryFailed]);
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
      assert.deepEqual(labelsOf(unconsented), [SESSION_TREE_COPY.grantAccess]);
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
