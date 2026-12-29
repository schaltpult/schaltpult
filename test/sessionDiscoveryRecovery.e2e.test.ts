// 06-05 Task 3 + 06.2 Task 1/2: error/recovery, collapse/re-expand, refresh,
// teardown, consent/auth and deferred-replacement ownership against the REAL
// compiled extension (test/support/sessionDiscoveryHarness.ts).
import { RequestError } from "@agentclientprotocol/sdk/unstable";
import { createDiscoveryListing } from "../src/discovery/discoveryListing.js";
import type { InitializeResult } from "../src/connection/initializeTypes.js";
import { fakeSpawned } from "./support/fakeSpawned.js";
import { testV1Peer } from "./support/testInitialize.js";
import { noopLog } from "../src/util/log.js";
import { encodeConsentIdentity } from "../src/storage/consentIdentity.js";
import { SESSION_TREE_COPY } from "../src/sessionTree/model.js";
import { deferred } from "./support/deferred.js";
import assert from "node:assert/strict";
import { activatedHarness, expandAgent, labelsOf, agentIcon, loadMoreRow, historySessionIds, greeting } from "./support/sessionDiscoveryAssertions.js";

describe("recovery, collapse/re-expand, refresh and teardown (06-05 Task 3)", () => {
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
      assert.deepEqual(labelsOf(h), ["One", "Two", "Three"]);
      assert.equal(agentIcon(h), "robot");

      fail = true;
      await h.commands.get("schaltpult.refreshSessions")!({ agentName: h.agentName });
      await h.drainWorkbench();
      assert.deepEqual(labelsOf(h), [SESSION_TREE_COPY.loadHistoryFailed], "Retry leaf replaces rows");
      assert.equal(h.counts.initialize, 2, "one new cycle");
      assert.equal(agentIcon(h), "robot");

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
      assert.equal(loadMoreRow(h)?.label, SESSION_TREE_COPY.loadingMore);
      assert.equal(agentIcon(h), "sync~spin");

      await h.commands.get(item.command!.command)!(...item.command!.arguments!);
      await h.turn();
      assert.equal(h.counts.list, 2, "duplicate click does not fetch again");

      page2.resolve({ sessions: [], nextCursor: "opaque-3" });
      await h.drainWorkbench();
      assert.equal(agentIcon(h), "robot");
      assert.deepEqual(labelsOf(h), [SESSION_TREE_COPY.noSessionsForFolder, SESSION_TREE_COPY.loadMore]);
    } finally {
      await h.deactivate();
    }
  });

  it("HIST-04 reconciliation prunes only at clean exhaustion; a second-page error never prunes", async () => {

    // Populated exhaustion via missing final cursor: stale pruned, keep retained.
    const h = await activatedHarness({
      localHistory: [{ sessionId: "stale" }, { sessionId: "keep" }],
      listRequest: (p) => {
        if (p.cursor === undefined) return { sessions: [{ sessionId: "keep", cwd: "/ws", title: "Keep" }], nextCursor: "c2" };
        return { sessions: [] }; // missing nextCursor = clean exhaustion
      },
    });
    try {
      await expandAgent(h);
      await h.drainWorkbench();
      await h.commands.get("schaltpult.loadMoreSessions")!({ agentName: h.agentName, cwd: h.cwd });
      await h.drainWorkbench();
      assert.equal(h.counts.closes, 1);
      assert.equal(labelsOf(h).pop(), "Keep", "pagination gone at exhaustion");
    } finally {
      await h.deactivate();
    }
    assert.deepEqual(historySessionIds(h).sort(), ["keep"], "stale pruned only at the clean sweep end (HIST-04)");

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
      assert.deepEqual(labelsOf(h2), [SESSION_TREE_COPY.loadHistoryFailed], "error replaces the page");
      assert.equal(agentIcon(h2), "robot");
    } finally {
      await h2.deactivate();
    }
    assert.deepEqual(historySessionIds(h2).sort(), ["keep", "stale"], "no premature HIST-04 prune on error");

    // Null final cursor variant also completes + prunes.
    const h3 = await activatedHarness({
      localHistory: [{ sessionId: "stale" }],
      listRequest: () => ({ sessions: [], nextCursor: null }),
    });
    try {
      await expandAgent(h3);
      await h3.drainWorkbench();
      assert.equal(labelsOf(h3)[0], SESSION_TREE_COPY.noSessionsForFolder);
    } finally {
      await h3.deactivate();
    }
    assert.deepEqual(historySessionIds(h3), [], "zero-session clean sweep prunes the stale entry");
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
      assert.ok(labelsOf(h).includes("Cached"));

      // Genuine refresh keeps cached rows underneath (D-07); collapse retires.
      await h.commands.get("schaltpult.refreshSessions")!({ agentName: h.agentName });
      await h.turn();
      await h.drainWorkbench();
      assert.ok(labelsOf(h).includes("Cached"), "cached rows immediately available during refresh");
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
      assert.ok(!labelsOf(h).includes("Late"), "late retired result is inert");

      replacement.resolve({ sessions: [{ sessionId: "fresh", cwd: "/ws", title: "Fresh" }] });
      await h.drainWorkbench();
      assert.ok(labelsOf(h).includes("Fresh"));
      assert.equal(agentIcon(h), "robot");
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
      assert.equal(agentIcon(h), "sync~spin", "new sweep still working");

      oldPage.resolve({ sessions: [{ sessionId: "old", cwd: "/ws", title: "Old" }] });
      await h.drainWorkbench();
      assert.ok(!labelsOf(h).includes("Old"), "late old-cwd rows never change the new listing");
      assert.equal(agentIcon(h), "sync~spin", "old-cwd outcome never settles the new spinner");

      assert.equal(agentIcon(h), "sync~spin", "the new sweep is still its own accepted work");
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
      assert.deepEqual(labelsOf(h), [SESSION_TREE_COPY.grantAccess]);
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
      assert.ok(labelsOf(h).includes("Session one"));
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
      assert.deepEqual(labelsOf(h), [SESSION_TREE_COPY.authenticationRequired]);
      assert.equal(h.counts.closes, 0, "auth parks the branch connection");

      await h.commands.get("schaltpult.treeAuthenticate")!({ agentName: h.agentName, cwd: h.cwd });
      await h.turn();
      assert.deepEqual(h.authRequests, ["a1"], "authenticate ran on the branch's own connection");
      await h.drainWorkbench();
      assert.equal(h.counts.spawns, 1, "no re-spawn — same process");
      assert.equal(h.counts.initialize, 1, "no second initialize — same connection");
      assert.deepEqual(h.listConnLog, [1, 1], "the retry list rode the SAME connection");
      assert.ok(labelsOf(h).includes("After auth"));
      assert.equal(agentIcon(h), "robot");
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
      assert.ok(labelsOf(h).includes("B-one"));

      // A's late initialize success must be inert — B stays the tracked owner.
      inits[0].resolve(greeting(h.agentName));
      await h.drainWorkbench();
      assert.equal(h.counts.list, 1, "late A success issues no session/list");
      assert.ok(labelsOf(h).includes("B-one"), "B's rows survive A's late success");

      // B remains pageable: Load more uses B's cursor on B's connection.
      await h.commands.get("schaltpult.loadMoreSessions")!({ agentName: h.agentName, cwd: h.cwd });
      await h.turn();
      assert.deepEqual(h.cursors, ["FIRST", "b-c2"], "B's cursor was used after A's late success");
      assert.deepEqual(h.listConnLog, [2, 2], "both pages served by B's connection");

      page2.resolve({ sessions: [{ sessionId: "b2", cwd: "/ws", title: "B-two" }] });
      await h.drainWorkbench();
      assert.ok(labelsOf(h).includes("B-two"), "B's second page appended");
    } finally {
      await h.deactivate();
    }
    assert.deepEqual(h.killLog, [1, 2], "final disposal terminated B exactly once");
    assert.equal(h.counts.kills, 2);
  });
});

describe("T02 ownership invariants across deferred replacement and setup failure (06.2 Task 2)", () => {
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
      assert.ok(labelsOf(h).includes("B-one"));

      // A's late failure is inert: no error event reaches B's listing.
      inits[0].reject(new Error("late A initialize failure"));
      await h.drainWorkbench();
      assert.ok(labelsOf(h).includes("B-one"), "B's rows survive A's late rejection");
      assert.equal(h.counts.list, 1);

      await h.commands.get("schaltpult.loadMoreSessions")!({ agentName: h.agentName, cwd: h.cwd });
      await h.drainWorkbench();
      assert.deepEqual(h.cursors, ["FIRST", "b-c2"], "B remains pageable after A's late rejection");
      assert.deepEqual(h.listConnLog, [2, 2]);
      assert.ok(labelsOf(h).includes("B-two"));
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
      assert.ok(labelsOf(h).includes("B-one"));

      pageA.resolve({ sessions: [{ sessionId: "late-a", cwd: "/ws", title: "Late-A" }], nextCursor: "a-c2" });
      await h.drainWorkbench();
      assert.ok(!labelsOf(h).includes("Late-A"), "retired page answer emits no rows");

      await h.commands.get("schaltpult.loadMoreSessions")!({ agentName: h.agentName, cwd: h.cwd });
      await h.drainWorkbench();
      assert.deepEqual(h.cursors, ["FIRST", "FIRST", "b-c2"], "Load more used B's cursor");
      assert.deepEqual(h.listConnLog, [1, 2, 2]);
      assert.ok(labelsOf(h).includes("B-two"));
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
      assert.deepEqual(labelsOf(h), [SESSION_TREE_COPY.loadHistoryFailed], "failure is reported, not swallowed");

      await h.commands.get("schaltpult.refreshSessions")!({ agentName: h.agentName }); // explicit recovery intent
      await h.turn();
      await h.drainWorkbench();
      assert.equal(h.counts.spawns, 2);
      assert.deepEqual(h.killLog, [1, 2], "second owner terminated at exhaustion");
      assert.ok(labelsOf(h).includes("Recovered"));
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
      spawnAgent: () => fakeSpawned({
        kill: () => {
          killStarted += 1;
          return gate.promise;
        },
      }),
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
