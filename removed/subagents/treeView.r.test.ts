// Extracted from ./treeView.test.ts by scripts/extract-r-tests.mjs — R-bucket tests only.
// Review, then: node scripts/test-tiers.mjs archive --bucket R
// 21-01 (Wave-0 suite per 21-VALIDATION.md): the subagent tree view — the
// pure work-state label vocabulary, the deterministic per-parent tree
// projection, the read-only subagentTree() aggregate seam, and the
// onSubagentsChange notification seam (RESEARCH Q8). Production path via
// sessionTreeHarness; pure rows in workState.test.ts table style.

import assert from "node:assert/strict";
import { workStateLabel } from "../../src/subagents/workStateLabels.js";
import { withCancelPending, type WorkStateView, type WorkStateWithCancel } from "../../src/subagents/workState.js";
import { makeTreeFixture, waitFor, type TreeFixture } from "../support/sessionTreeHarness.js";

// --- 21-01 Task 2: work-state label vocabulary (UI-SPEC Copywriting) -------

const RUNNING: WorkStateView = { kind: "running" };
const NEEDS_INPUT: WorkStateView = { kind: "requires_action" };
const UNCONFIRMED: WorkStateView = { kind: "unconfirmed" };
const UNKNOWN: WorkStateView = { kind: "unknown" };
const UNRECOGNIZED: WorkStateView = { kind: "unrecognized", raw: { kind: "state", tag: "mystery", payload: {} } };
const idle = (stopReason: string | null | undefined, outcome: "normal" | "error" | "unrecognized"): WorkStateView =>
  stopReason === undefined
    ? { kind: "idle", stopReason: undefined, outcome }
    : { kind: "idle", stopReason, outcome, ...(outcome === "unrecognized" ? { rawStopReason: stopReason } : {}) };

describe("subagents/treeView — work-state label vocabulary (OVER-01)", () => {
  it("truth table: the six literal labels, exact strings", () => {
    assert.equal(workStateLabel(RUNNING).label, "Running");
    assert.equal(workStateLabel(NEEDS_INPUT).label, "Needs input");
    assert.equal(workStateLabel(UNCONFIRMED).label, "Unconfirmed");
    assert.equal(workStateLabel(UNKNOWN).label, "Unknown");
    assert.equal(workStateLabel(UNRECOGNIZED).label, "Unrecognized");
    assert.equal(workStateLabel(idle("end_turn", "normal")).label, "Idle · finished");
  });

  it("the label function is pure: identical input → deep-equal output (publish-dedup safe)", () => {
    const input: WorkStateWithCancel = withCancelPending(idle("end_turn", "normal"), false);
    assert.deepEqual(workStateLabel(input), workStateLabel(structuredClone(input)));
  });
});

// --- 21-01 Task 1/3: production-path aggregate seams ------------------------

async function treeFixture(chatId: string, extraDeps: Parameters<typeof makeTreeFixture>[2] = {}): Promise<TreeFixture> {
  const f = makeTreeFixture(undefined, chatId, extraDeps);
  await f.chat.start();
  await f.chat.prompt("root turn"); // settles idle — root session id is "s1"
  return f;
}

const totalRows = (f: TreeFixture): number =>
  f.chat.subagentTree().groups.reduce((n, g) => n + g.rows.length, 0);
// 22-01: every branch — main rows plus idle-grouped rows.
const flattenRows = (f: TreeFixture) =>
  f.chat.subagentTree().groups.flatMap((g) => [...g.rows, ...(g.idleRows ?? [])]);

describe("subagents/treeView — subagentTree() rows over a 3-level tree (OVER-01)", () => {

  it("main partition keeps announcement order, the inactive group is newest-first, and streaming patches never reorder (OVER-03)", async () => {
    const f = await treeFixture("tree-view-2");
    try {
      f.mock.announceSubagent("s1", "child-1", { title: "One", state: { state: "running" } });
      f.mock.announceSubagent("s1", "child-2", { title: "Two", state: { state: "running" } });
      f.mock.announceSubagent("s1", "child-3", { title: "Three", state: { state: "running" } });
      await waitFor(() => flattenRows(f).length === 3, "three children");
      // ≥3 interleaved state patches — order must not move.
      f.mock.announceSubagent("s1", "child-3", { state: { state: "idle", stopReason: "end_turn" } });
      f.mock.announceSubagent("s1", "child-1", { state: { state: "idle", stopReason: "error" } });
      f.mock.announceSubagent("s1", "child-2", { state: { state: "requires_action" } });
      // 22-01 (IDLE-01) supersedes the pre-partition expectation: confirmed-
      // idle children move into the parent's idle group. 261108-l3x: the main
      // partition keeps announcement order; the idle group is newest-announced
      // first.
      await waitFor(() => flattenRows(f).find((r) => r.childId === "c3")!.stateLabel === "Idle · finished", "patches applied");
      const group = f.chat.subagentTree().groups[0]!;
      assert.deepEqual(group.rows.map((r) => r.childId), ["c2"], "the non-idle sibling stays in the main partition");
      assert.deepEqual(group.rows.map((r) => r.stateLabel), ["Needs input"]);
      assert.deepEqual(group.idleGroup?.childIds, ["c3", "c1"], "idle children group newest-announced first");
      assert.deepEqual(
        (group.idleRows ?? []).map((r) => [r.childId, r.errorTag]),
        [["c3", false], ["c1", true]],
        "only the error outcome carries the error tag",
      );
    } finally {
      await f.dispose();
    }
  });

  it("deterministic key-stable projection: identical child state → deep-equal view (publish dedup safe)", async () => {
    const f = await treeFixture("tree-view-3");
    try {
      f.mock.announceSubagent("s1", "child-1", { title: "Steady", state: { state: "running" }, capabilities: { cancel: {} } });
      await waitFor(() => totalRows(f) === 1, "child row");
      assert.deepEqual(f.chat.subagentTree(), f.chat.subagentTree());
      assert.equal(JSON.stringify(f.chat.subagentTree()), JSON.stringify(f.chat.subagentTree()), "byte-identical serialization");
    } finally {
      await f.dispose();
    }
  });
});

// --- 22-01 Task 3: chatAggregate join boundary rows (IDLE-01) --------------

describe("subagents/treeView — inactiveConfirmed join boundary cases (IDLE-01, 22-01)", () => {
  const mainRows = (f: TreeFixture) => f.chat.subagentTree().groups[0]!.rows;
  const grouped = (f: TreeFixture) => f.chat.subagentTree().groups[0]!.idleGroup?.childIds;

  it("idle snapshot + no cancel pending + no needs-input → true (the child groups)", async () => {
    const f = await treeFixture("idle-join-tree-1");
    try {
      f.mock.announceSubagent("s1", "child-1", { title: "Done", state: { state: "idle", stopReason: "end_turn" } });
      await waitFor(() => flattenRows(f).length === 1, "child row");
      assert.deepEqual(grouped(f), ["c1"], "confirmed idle groups through the production join");
      assert.deepEqual(mainRows(f), [], "the grouped row leaves the main partition");
    } finally {
      await f.dispose();
    }
  });

  it("idle snapshot + cancelPending node flag → false (cancelling is not idle)", async () => {
    const f = await treeFixture("idle-join-tree-2");
    try {
      f.mock.announceSubagent("s1", "child-1", { title: "W", state: { state: "running" }, capabilities: { cancel: {} } });
      await waitFor(() => flattenRows(f).length === 1, "child row");
      f.mock.announceSubagent("s1", "child-1", { state: { state: "idle", stopReason: "cancelled" } });
      await waitFor(() => grouped(f)?.join() === "c1", "idle groups first");
      f.chat.childNodes()[0]!.setCancelPending(true); // armed node flag on the settled child
      assert.equal(grouped(f), undefined, "cancelPending at the join decision disqualifies");
      assert.deepEqual(mainRows(f).map((r) => r.childId), ["c1"], "the row returns to the main partition");
    } finally {
      await f.dispose();
    }
  });

  it("requires_action record → false", async () => {
    const f = await treeFixture("idle-join-tree-3");
    try {
      f.mock.announceSubagent("s1", "child-1", { state: { state: "requires_action" } });
      await waitFor(() => flattenRows(f).length === 1, "child row");
      assert.equal(grouped(f), undefined, "a requires_action record never groups");
      assert.equal(mainRows(f)[0]!.needsInput, true);
    } finally {
      await f.dispose();
    }
  });

  it("live child-scoped interaction with idle stored state → false (the same needsInput formula)", async () => {
    const f = await treeFixture("idle-join-tree-4");
    try {
      f.mock.announceSubagent("s1", "child-1", { state: { state: "running" } });
      await waitFor(() => flattenRows(f).length === 1, "child row");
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
      await waitFor(() => flattenRows(f)[0]!.stateLabel === "Idle · finished", "stored idle");
      assert.equal(grouped(f), undefined, "a live child-scoped interaction blocks grouping");
      assert.equal(mainRows(f)[0]!.needsInput, true);
    } finally {
      await f.dispose();
    }
  });
});
