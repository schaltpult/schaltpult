// Golden ordering/membership for projectSubagentTree over deep and wide trees;
// exercises the indexed subtree-inactive walk without changing row order.
import assert from "node:assert/strict";
import { flattenSubagentRows, projectSubagentTree, type ChildRowJoin, type SubagentTreeView } from "../src/agentOverview/treeProjection.js";

const state = { label: "Running", error: false, tag: "running" };
let order = 0;
const join = (childId: string, parentSessionId: string, extra: Partial<ChildRowJoin> = {}): ChildRowJoin => ({
  childId,
  sessionId: `s-${childId}`,
  parentSessionId,
  announcementOrder: ++order,
  title: childId,
  state,
  depth: 1,
  ancestorTitles: [],
  ancestorIds: [],
  unread: false,
  needsInput: false,
  cancelPermitted: false,
  ...extra,
});
const shape = (view: SubagentTreeView) => view.groups.map((group) => ({
  parent: group.parentSessionId,
  rows: group.rows.map((row) => row.childId),
  idle: group.idleGroup?.childIds,
  idleRows: (group.idleRows ?? []).map((row) => row.childId),
}));

describe("projectSubagentTree golden deep/wide trees", () => {
  it("groups a deep all-inactive chain per parent and keeps active branches in main", () => {
    order = 0;
    const joins: ChildRowJoin[] = [];
    // Inactive chain a0 -> a1 -> ... -> a39 (each inactiveConfirmed).
    joins.push(join("a0", "root", { inactiveConfirmed: true }));
    for (let i = 1; i < 40; i++) joins.push(join(`a${i}`, `s-a${i - 1}`, { inactiveConfirmed: true }));
    // Branch b0 is inactive itself but has an active leaf b1: neither groups.
    joins.push(join("b0", "root", { inactiveConfirmed: true, announcementOrder: 1000 }));
    joins.push(join("b1", "s-b0", { inactiveConfirmed: false, announcementOrder: 1001 }));
    // Another direct inactive child after the active branch.
    joins.push(join("c0", "root", { inactiveConfirmed: true, announcementOrder: 1002 }));

    const view = projectSubagentTree("root", joins);
    assert.deepEqual(shape(view).slice(0, 2), [
      { parent: "root", rows: ["b0"], idle: ["c0", "a0"], idleRows: ["c0", "a0"] },
      { parent: "s-a0", rows: [], idle: ["a1"], idleRows: ["a1"] },
    ]);
    assert.equal(view.groups.length, 41, "one group for root and one per chain parent");
    for (let i = 1; i < 39; i++) {
      const group = view.groups.find((candidate) => candidate.parentSessionId === `s-a${i}`)!;
      assert.deepEqual(group.idleGroup?.childIds, [`a${i + 1}`]);
    }
    const bGroup = view.groups.find((candidate) => candidate.parentSessionId === "s-b0")!;
    assert.deepEqual(bGroup.rows.map((row) => row.childId), ["b1"]);
    assert.equal(bGroup.idleGroup, undefined);
  });

  it("wide tree keeps main ascending announcement order and idle newest-first", () => {
    order = 0;
    const joins: ChildRowJoin[] = [];
    for (let i = 1; i <= 120; i++) {
      joins.push(join(`w${i}`, "root", { inactiveConfirmed: i % 2 === 0 }));
    }
    const view = projectSubagentTree("root", joins);
    assert.deepEqual(shape(view), [{
      parent: "root",
      rows: Array.from({ length: 60 }, (_, i) => `w${i * 2 + 1}`),
      idle: Array.from({ length: 60 }, (_, i) => `w${120 - i * 2}`),
      idleRows: Array.from({ length: 60 }, (_, i) => `w${120 - i * 2}`),
    }]);
    assert.deepEqual(flattenSubagentRows(view).map((row) => row.childId), [
      ...Array.from({ length: 60 }, (_, i) => `w${i * 2 + 1}`),
      ...Array.from({ length: 60 }, (_, i) => `w${120 - i * 2}`),
    ]);
  });
});
