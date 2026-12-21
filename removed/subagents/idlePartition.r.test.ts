// Extracted from ./idlePartition.test.ts by scripts/extract-r-tests.mjs — R-bucket tests only.
// Review, then: node scripts/test-tiers.mjs archive --bucket R
// 22-01 (Wave-0 suite per 22-VALIDATION.md): the pure idle partition in
// treeProjection — truth-table matrix over the WorkStateView union
// (IDLE-01). Table style per treeView.test.ts: production-path fixtures via
// sessionTreeHarness (no private DOM stubs), pure layer driven through
// chatAggregate.subagentTree() whose join computes inactiveConfirmed from
// record.workState + node.cancelPending() + the needsInput formula — the
// WorkStateView matrix therefore exercises the join end-to-end.

import assert from "node:assert/strict";
import { projectSubagentTree, type ChildRowJoin, type SubagentTreeParentGroup, type SubagentTreeView } from "../../src/agentOverview/treeProjection.js";
import { makeTreeFixture, waitFor, type TreeFixture } from "../support/sessionTreeHarness.js";

// --- 22-01: whole-subtree predicate + partition truth table -----------------

const groupOf = (view: SubagentTreeView, parentSessionId: string): SubagentTreeParentGroup =>
  view.groups.find((g) => g.parentSessionId === parentSessionId)!;

const rowsOf = (f: TreeFixture): SubagentTreeView => f.chat.subagentTree();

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

describe("subagents/idlePartition — pure output shape (deterministic plain JSON)", () => {

  it("deterministic key-stable plain JSON: identical state → deep-equal view, byte-identical serialization, no undefined-valued keys (publish-dedup safe)", async () => {
    const f = await fixture("idle-part-6");
    try {
      f.mock.announceSubagent("s1", "child-1", { title: "Steady", state: { state: "running" } });
      f.mock.announceSubagent("s1", "child-2", { title: "Settled", state: { state: "running" } });
      f.mock.announceSubagent("s1", "child-2", { state: { state: "idle", stopReason: "end_turn" } });
      await waitRows(f, 2, "two children");
      const a = rowsOf(f);
      const b = rowsOf(f);
      assert.deepEqual(a, b);
      assert.equal(JSON.stringify(a), JSON.stringify(b), "byte-identical serialization");
      assert.ok(!JSON.stringify(a).includes("undefined"), "no undefined-valued keys in the wire shape");
      assert.ok(!JSON.stringify(a).match(/"idleGroup":/g) || JSON.parse(JSON.stringify(a)).groups.every((g: SubagentTreeParentGroup) => g.idleGroup === undefined || Array.isArray(g.idleGroup?.childIds)), "absent group omits the key entirely (JSON never carries an undefined value)");
    } finally {
      await f.dispose();
    }
  });

  it("empty/none-groupable input yields no idle-group shape at all (backstop)", async () => {
    const f = await fixture("idle-part-7");
    try {
      assert.deepEqual(rowsOf(f).groups, [], "empty input — no groups");
      f.mock.announceSubagent("s1", "child-1", { title: "Busy", state: { state: "running" } });
      await waitRows(f, 1, "one child");
      const group = groupOf(rowsOf(f), "s1");
      assert.equal(group.idleGroup, undefined, "a parent with zero groupable children emits no idle-group shape");
      assert.equal("idleGroup" in group === (group.idleGroup !== undefined), true, "the key appears only when a group exists");
    } finally {
      await f.dispose();
    }
  });
});

// --- 22-01 Task 3: join-level boundary rows (inactiveConfirmed computation) -----

describe("subagents/idlePartition — chatAggregate join boundary rows (IDLE-01)", () => {
  it("idle snapshot + no cancel pending + no needs-input → true (the child groups end-to-end)", async () => {
    const f = await fixture("idle-join-1");
    try {
      f.mock.announceSubagent("s1", "child-1", { title: "Done", state: { state: "idle", stopReason: "end_turn" } });
      await waitRows(f, 1, "child row");
      const group = groupOf(rowsOf(f), "s1");
      assert.deepEqual(group.idleGroup?.childIds, ["c1"], "idle + no cancel pending + no needs-input groups");
      assert.deepEqual(group.rows, [], "grouped row leaves the main partition");
    } finally {
      await f.dispose();
    }
  });

  it("idle snapshot + cancelPending node flag → false (cancelling is not idle)", async () => {
    const f = await fixture("idle-join-2");
    try {
      f.mock.announceSubagent("s1", "child-1", { title: "W", state: { state: "running" }, capabilities: { cancel: {} } });
      await waitRows(f, 1, "child row");
      f.mock.announceSubagent("s1", "child-1", { state: { state: "idle", stopReason: "cancelled" } });
      await waitFor(() => groupOf(rowsOf(f), "s1").idleGroup?.childIds.join() === "c1", "idle groups first");
      // Arm the node flag on the settled-idle child (public node seam) — the
      // join must treat cancelling as not-idle regardless of the stored kind.
      f.chat.childNodes()[0]!.setCancelPending(true);
      const group = groupOf(rowsOf(f), "s1");
      assert.equal(group.idleGroup, undefined, "cancelPending at the join decision disqualifies");
      assert.equal(group.rows.length, 1);
    } finally {
      await f.dispose();
    }
  });

  it("requires_action record → false", async () => {
    const f = await fixture("idle-join-3");
    try {
      f.mock.announceSubagent("s1", "child-1", { state: { state: "requires_action" } });
      await waitRows(f, 1, "child row");
      assert.equal(groupOf(rowsOf(f), "s1").idleGroup, undefined);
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

  it("a descendant absent from the join set entirely does not disqualify", () => {
    const view = projectSubagentTree("s1", [idleJoin({})]);
    assert.deepEqual(view.groups[0]!.idleGroup?.childIds, ["c1"]);
  });

  it("idle siblings reverse into newest-announced-first order; idleGroup.childIds and idleRows agree", () => {
    const view = projectSubagentTree("s1", [
      idleJoin({ childId: "c1", sessionId: "s2", announcementOrder: 1, title: "C1" }),
      idleJoin({ childId: "c2", sessionId: "s3", announcementOrder: 2, title: "C2" }),
      idleJoin({ childId: "c3", sessionId: "s4", announcementOrder: 3, title: "C3" }),
    ]);
    const group = view.groups[0]!;
    assert.deepEqual(group.idleGroup?.childIds, ["c3", "c2", "c1"]);
    assert.deepEqual(group.idleRows?.map((r) => r.childId), ["c3", "c2", "c1"]);
  });

  it("an active sibling keeps its announcement position while the idle group reverses around it", () => {
    const view = projectSubagentTree("s1", [
      idleJoin({ childId: "c1", sessionId: "s2", announcementOrder: 1, title: "C1" }),
      idleJoin({
        childId: "c2", sessionId: "s3", announcementOrder: 2, title: "C2",
        state: { label: "Running", error: false, tag: "running" }, inactiveConfirmed: undefined,
      }),
      idleJoin({ childId: "c3", sessionId: "s4", announcementOrder: 3, title: "C3" }),
    ]);
    const group = view.groups[0]!;
    assert.deepEqual(group.rows.map((r) => r.childId), ["c2"], "active partition keeps announcement order");
    assert.deepEqual(group.idleGroup?.childIds, ["c3", "c1"], "only the idle group reverses");
  });
});
