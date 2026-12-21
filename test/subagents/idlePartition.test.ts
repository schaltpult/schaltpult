// 22-01 (Wave-0 suite per 22-VALIDATION.md): the pure idle partition in
// treeProjection — truth-table matrix over the WorkStateView union
// (IDLE-01). Table style per treeView.test.ts: production-path fixtures via
// sessionTreeHarness (no private DOM stubs), pure layer driven through
// chatAggregate.subagentTree() whose join computes inactiveConfirmed from
// record.workState + node.cancelPending() + the needsInput formula — the
// WorkStateView matrix therefore exercises the join end-to-end.

import assert from "node:assert/strict";
import {
  flattenSubagentRows,
  projectSubagentTree,
  type ChildRowJoin,
  type SubagentTreeParentGroup,
  type SubagentTreeView,
} from "../../src/agentOverview/treeProjection.js";
import { makeTreeFixture, waitFor, type TreeFixture } from "../support/sessionTreeHarness.js";

// --- 22-01: whole-subtree predicate + partition truth table -----------------

const groupOf = (view: SubagentTreeView, parentSessionId: string): SubagentTreeParentGroup =>
  view.groups.find((g) => g.parentSessionId === parentSessionId)!;

const mainChildIds = (view: SubagentTreeView, parentSessionId: string): string[] =>
  groupOf(view, parentSessionId).rows.map((r) => r.childId);

const rowsOf = (f: TreeFixture): SubagentTreeView => f.chat.subagentTree();

const flatten = (view: SubagentTreeView) => flattenSubagentRows(view);

/** Wait until exactly n child rows are visible across main+idle partitions. */
async function waitRows(f: TreeFixture, n: number, what: string): Promise<void> {
  await waitFor(() => rowsOf(f).groups.reduce((acc, g) => acc + g.rows.length + (g.idleGroup?.count ?? 0), 0) === n, what);
}

async function fixture(chatId: string): Promise<TreeFixture> {
  const f = makeTreeFixture(undefined, chatId);
  await f.chat.start();
  await f.chat.prompt("root turn"); // settles idle — root session id is "s1"
  return f;
}

describe("subagents/idlePartition — stored-kind matrix (IDLE-01: only OBSERVED idle groups)", () => {
  it("stored kind \"idle\" (any outcome: normal, error, unrecognized) groups; grouped rows leave the main partition (exactly once)", async () => {
    const f = await fixture("idle-part-1");
    try {
      f.mock.announceSubagent("s1", "child-1", { title: "Done", state: { state: "idle", stopReason: "end_turn" } });
      f.mock.announceSubagent("s1", "child-2", { title: "Err", state: { state: "idle", stopReason: "error" } });
      f.mock.announceSubagent("s1", "child-3", { title: "Odd", state: { state: "idle", stopReason: "quantum-flux" } });
      await waitRows(f, 3, "three idle children");
      const group = groupOf(rowsOf(f), "s1");
      assert.deepEqual(group.idleGroup?.childIds, ["c3", "c2", "c1"], "newest-announced first; all three idle outcomes group (idle ≠ success)");
      assert.equal(group.idleGroup?.count, 3);
      assert.deepEqual(group.rows, [], "grouped rows removed from main — each branch exactly once, no copy");
    } finally {
      await f.dispose();
    }
  });

  it("kinds unconfirmed/unknown (even lastKnown idle)/unrecognized/running/requires_action never group", async () => {
    const f = await fixture("idle-part-2");
    try {
      // unconfirmed: announcement without a state field never manufactures a state.
      f.mock.announceSubagent("s1", "child-1", { title: "U" });
      f.mock.announceSubagent("s1", "child-2", { title: "R", state: { state: "running" } });
      f.mock.announceSubagent("s1", "child-3", { title: "A", state: { state: "requires_action" } });
      f.mock.announceSubagent("s1", "child-4", { title: "X", state: { state: "spawning", progress: 0.5 } }); // unrecognized
      await waitRows(f, 4, "four children");
      // unknown with a lastKnown idle: run → unknown preserves the idle as
      // context but the LIVE kind is unknown — never grouping evidence.
      f.mock.announceSubagent("s1", "child-5", { title: "K", state: { state: "idle", stopReason: "end_turn" } });
      await waitRows(f, 5, "fifth child");
      f.mock.announceSubagent("s1", "child-5", { title: "K", state: { state: "unknown" } });
      await waitFor(
        () => flatten(rowsOf(f)).find((r) => r.childId === "c5")!.stateLabel === "Unknown",
        "unknown kind live",
      );
      const group = groupOf(rowsOf(f), "s1");
      assert.equal(group.idleGroup, undefined, "no stored kind above ever groups");
      assert.deepEqual(mainChildIds(rowsOf(f), "s1"), ["c1", "c2", "c3", "c4", "c5"], "all rows stay in the main hierarchy");
    } finally {
      await f.dispose();
    }
  });

  it("whole-subtree only: an idle child with one working descendant stays in the main partition", async () => {
    const f = await fixture("idle-part-3");
    try {
      f.mock.announceSubagent("s1", "child-1", { title: "Parent", state: { state: "running" } });
      f.mock.announceSubagent("child-1", "child-1a", { title: "Kid", state: { state: "running" } });
      await waitFor(() => rowsOf(f).groups.length === 2, "two groups");
      f.mock.announceSubagent("s1", "child-1", { state: { state: "idle", stopReason: "end_turn" } });
      await waitFor(() => groupOf(rowsOf(f), "s1").rows[0]!.stateLabel === "Idle · finished", "idle parent");
      assert.equal(groupOf(rowsOf(f), "s1").idleGroup, undefined, "the working descendant keeps the branch discoverable");
      f.mock.announceSubagent("child-1", "child-1a", { state: { state: "idle", stopReason: "end_turn" } });
      await waitFor(() => groupOf(rowsOf(f), "s1").idleGroup?.count === 1, "whole subtree now groups");
      assert.deepEqual(groupOf(rowsOf(f), "s1").idleGroup?.childIds, ["c1"]);
      assert.deepEqual(groupOf(rowsOf(f), "s1").rows, [], "no copies");
      assert.deepEqual(groupOf(rowsOf(f), "child-1").idleGroup?.childIds, ["c2"], "the nested parent groups its own idle child");
    } finally {
      await f.dispose();
    }
  });

  it("unread idle child groups (unread never blocks); needsInput and cancelPending never group", async () => {
    const f = await fixture("idle-part-4");
    try {
      f.mock.announceSubagent("s1", "child-1", { title: "U", state: { state: "running" } });
      f.mock.announceSubagent("s1", "child-2", { title: "N", state: { state: "running" }, capabilities: { cancel: {} } });
      f.mock.announceSubagent("s1", "child-3", { title: "A", state: { state: "running" } });
      await waitRows(f, 3, "three children");
      // unread: view-state flag rides the row but never blocks grouping.
      const node1 = f.chat.childNodes().find((n) => n.childId === "c1")!;
      node1.setViewState({ unreadMarker: null });
      f.mock.announceSubagent("s1", "child-1", { state: { state: "idle", stopReason: "end_turn" } });
      // needsInput: a requires_action record never groups even when patched idle elsewhere.
      f.mock.announceSubagent("s1", "child-2", { state: { state: "idle", stopReason: "end_turn" } });
      await waitFor(() => groupOf(rowsOf(f), "s1").idleGroup?.count === 2, "c1+c2 grouped");
      assert.deepEqual(groupOf(rowsOf(f), "s1").idleGroup?.childIds, ["c2", "c1"], "unread idle child groups, newest-announced first");
      // cancelPending: arm the node flag on the settled-idle child — the
      // public node seam models the armed fact (an authorized wire cancel on
      // a confirmed-idle child is refused; the join formula is what is pinned).
      f.chat.childNodes().find((n) => n.childId === "c2")!.setCancelPending(true);
      assert.equal(f.chat.childNodes().find((n) => n.childId === "c2")!.cancelPending(), true, "cancel pending armed");
      const grouped2 = groupOf(rowsOf(f), "s1");
      assert.deepEqual(grouped2.idleGroup?.childIds, ["c1"], "the cancelPending child leaves the group; its idle sibling stays");
      assert.deepEqual(mainChildIds(rowsOf(f), "s1"), ["c2", "c3"], "the cancelPending row returns to the main partition (c3 stays non-idle)");
    } finally {
      await f.dispose();
    }
  });
});

describe("subagents/idlePartition — three-level branches (IDLE-01)", () => {
  it("an idle parent with a running grandchild stays in the main partition", async () => {
    const f = await fixture("idle-nested-1");
    try {
      f.mock.announceSubagent("s1", "child-1", { title: "X", state: { state: "running" } });
      f.mock.announceSubagent("child-1", "child-1a", { title: "G", state: { state: "running" } });
      f.mock.announceSubagent("child-1a", "child-1b", { title: "G2", state: { state: "running" } });
      await waitFor(() => rowsOf(f).groups.length === 3, "three groups");
      f.mock.announceSubagent("child-1", "child-1a", { state: { state: "idle", stopReason: "end_turn" } });
      await waitFor(
        () => flatten(rowsOf(f)).find((r) => r.childId === "c2")?.stateLabel === "Idle · finished",
        "G idle",
      );
      const gGroup = groupOf(rowsOf(f), "child-1");
      assert.equal(gGroup.idleGroup, undefined, "the running grandchild keeps G out of the inactive group");
      assert.deepEqual(gGroup.rows.map((r) => r.childId), ["c2"], "G stays under its parent in the main partition");
      assert.deepEqual(groupOf(rowsOf(f), "child-1a").rows.map((r) => r.childId), ["c3"], "G2 stays a main row");
    } finally {
      await f.dispose();
    }
  });

  it("an idle grandchild moves its idle parent into the inactive group", async () => {
    const f = await fixture("idle-nested-2");
    try {
      f.mock.announceSubagent("s1", "child-1", { title: "X", state: { state: "running" } });
      f.mock.announceSubagent("child-1", "child-1a", { title: "G", state: { state: "running" } });
      f.mock.announceSubagent("child-1a", "child-1b", { title: "G2", state: { state: "running" } });
      await waitFor(() => rowsOf(f).groups.length === 3, "three groups");
      f.mock.announceSubagent("child-1", "child-1a", { state: { state: "idle", stopReason: "end_turn" } });
      f.mock.announceSubagent("child-1a", "child-1b", { state: { state: "idle", stopReason: "end_turn" } });
      await waitFor(
        () => groupOf(rowsOf(f), "child-1").idleGroup?.childIds.join() === "c2",
        "G groups once the whole subtree is idle",
      );
      const gGroup = groupOf(rowsOf(f), "child-1");
      assert.deepEqual(gGroup.idleGroup, { childIds: ["c2"], count: 1 }, "G is in the inactive group");
      assert.deepEqual(gGroup.rows, [], "G leaves the main partition");
      assert.deepEqual(
        groupOf(rowsOf(f), "child-1a").idleGroup,
        { childIds: ["c3"], count: 1 },
        "G2 groups under its own parent",
      );
    } finally {
      await f.dispose();
    }
  });
});

describe("subagents/idlePartition — pure output shape (deterministic plain JSON)", () => {
  it("the main partition keeps announcement order, the idle partition is newest-first; per-parent partition and first-seen group order stay stable; a regroup on running keeps the row exactly once", async () => {
    const f = await fixture("idle-part-5");
    try {
      f.mock.announceSubagent("s1", "child-1", { title: "One", state: { state: "running" } });
      f.mock.announceSubagent("s1", "child-2", { title: "Two", state: { state: "running" } });
      f.mock.announceSubagent("s1", "child-3", { title: "Three", state: { state: "running" } });
      f.mock.announceSubagent("s1", "child-4", { title: "Four", state: { state: "running" } });
      f.mock.announceSubagent("s1", "child-5", { title: "Five", state: { state: "running" } });
      await waitRows(f, 5, "five children");
      // Interleaved state patches must not reorder anything.
      f.mock.announceSubagent("s1", "child-4", { state: { state: "idle", stopReason: "end_turn" } });
      f.mock.announceSubagent("s1", "child-2", { state: { state: "idle", stopReason: "error" } });
      f.mock.announceSubagent("s1", "child-5", { state: { state: "requires_action" } });
      await waitFor(() => groupOf(rowsOf(f), "s1").idleGroup?.count === 2, "c2+c4 grouped");
      const group = groupOf(rowsOf(f), "s1");
      assert.deepEqual(group.rows.map((r) => r.title), ["One", "Three", "Five"], "main partition keeps announcement order");
      assert.deepEqual(group.idleGroup?.childIds, ["c4", "c2"], "idle partition lists the newest announcement first");
      assert.deepEqual(rowsOf(f).groups.map((g) => g.parentSessionId), ["s1"], "first-seen group order unchanged");
      // A later running patch moves the same child out without losing its row.
      f.mock.announceSubagent("s1", "child-2", { state: { state: "running" } });
      await waitFor(() => mainChildIds(rowsOf(f), "s1").includes("c2"), "c2 returns to main");
      const regroup = groupOf(rowsOf(f), "s1");
      assert.deepEqual(regroup.idleGroup?.childIds, ["c4"]);
      assert.deepEqual(regroup.rows.map((r) => r.childId), ["c1", "c2", "c3", "c5"], "the branch appears exactly once, in order");
    } finally {
      await f.dispose();
    }
  });
});

// --- 22-01 Task 3: join-level boundary rows (inactiveConfirmed computation) -----

describe("subagents/idlePartition — chatAggregate join boundary rows (IDLE-01)", () => {

  it("261107-bpt: a non-idle child retired by the post-reconnect sweep joins the inactive group", async () => {
    const f = await fixture("idle-join-sweep");
    try {
      f.mock.announceSubagent("s1", "child-1", { title: "Worker", state: { state: "running" } });
      await waitRows(f, 1, "child row");
      assert.equal(groupOf(rowsOf(f), "s1").idleGroup, undefined, "a running child never groups while live");
      await f.chat.reconnect();
      await waitFor(
        () => groupOf(rowsOf(f), "s1").idleGroup?.childIds.join() === "c1",
        "the swept (retired, non-idle) child joins the inactive group",
      );
      const group = groupOf(rowsOf(f), "s1");
      assert.deepEqual(group.rows, [], "no main-partition row for the retired child");
      assert.equal(group.idleRows![0]!.historical, true, "the swept row renders historical");
      assert.equal(Object.keys(group.idleRows![0]!).includes("stateLabel"), false, "the swept non-idle row carries no state label key");
    } finally {
      await f.dispose();
    }
  });

  it("live child-scoped interaction with idle stored state → false (needsInput at the join)", async () => {
    const f = await fixture("idle-join-4");
    try {
      f.mock.announceSubagent("s1", "child-1", { state: { state: "running" } });
      await waitRows(f, 1, "child row");
      const pending = f.mock.requestPermission({
        sessionId: "child-1",
        toolCall: { toolCallId: "t1", title: "Sandbox" },
        options: [
          { optionId: "allow", name: "Allow", kind: "allow_once" },
          { optionId: "deny", name: "Deny", kind: "reject_once" },
        ],
      });
      void pending.catch(() => {});
      await waitFor(() => f.chat.pendingInteractions().length === 1, "child card pending");
      f.mock.announceSubagent("s1", "child-1", { state: { state: "idle", stopReason: "end_turn" } });
      await waitFor(() => groupOf(rowsOf(f), "s1").rows[0]!.stateLabel === "Idle · finished", "stored idle");
      assert.equal(groupOf(rowsOf(f), "s1").idleGroup, undefined, "a live child-scoped interaction blocks grouping");
    } finally {
      await f.dispose();
    }
  });
});

// --- WR-01: a record without a node disqualifies its ancestor ---------------

describe("subagents/idlePartition — nodeAbsent descendants (WR-01, IDLE-01)", () => {
  const idleJoin = (over: Partial<ChildRowJoin>): ChildRowJoin => ({
    childId: "c1",
    sessionId: "s2",
    parentSessionId: "s1",
    announcementOrder: 1,
    title: "C1",
    state: { label: "Idle · finished", error: false, tag: "idle" },
    depth: 1,
    ancestorTitles: [],
    unread: false,
    needsInput: false,
    cancelPermitted: false,
    inactiveConfirmed: true,
    ...over,
  });

  it("a record without a node joins WITHOUT a row and disqualifies its ancestor branch", () => {
    const view = projectSubagentTree("s1", [
      idleJoin({}),
      idleJoin({
        childId: "c2", sessionId: "s3", parentSessionId: "s2", announcementOrder: 2,
        title: "", depth: 2, ancestorTitles: ["C1"], ancestorIds: ["c1"],
        inactiveConfirmed: undefined, nodeAbsent: true,
      }),
    ]);
    assert.equal(view.groups[0]!.idleGroup, undefined,
      "c1 is idle but its unconfirmed (nodeless) descendant disqualifies grouping");
    assert.deepEqual(flatten(view).map((r) => r.childId), ["c1"],
      "the nodeless record never becomes a row");
  });
});
