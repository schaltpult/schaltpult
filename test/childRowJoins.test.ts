// The per-root child-row join: historical nodes survive alongside live records
// after a reconnect, each child appears once, and retained chains resolve
// parents/ancestors without being confused by a coincident session id.
import assert from "node:assert/strict";
import { buildChildRowJoins } from "../src/subagents/childRowJoins.js";
import { createTreeState, type ChildRecord } from "../src/subagents/associations.js";
import type { ChildNode } from "../src/subagents/childNode.js";
import type { TreeState } from "../src/subagents/associations.js";
import { flattenSubagentRows, projectSubagentTree, type ChildRowJoin } from "../src/agentOverview/treeProjection.js";

const record = (childId: string, lifetime: number, childSessionId: string, parentSessionId: string, extra: Partial<ChildRecord> = {}): ChildRecord => ({
  childId,
  lifetime,
  childSessionId,
  parentSessionId,
  stateView: undefined,
  workState: { kind: "unconfirmed" },
  dirs: { cwd: { kind: "unchanged" }, additionalDirectories: { kind: "unchanged" } },
  ...extra,
});

const node = (args: { childId: string; sessionId: string; lifetime?: number; title?: string; historical: boolean }): ChildNode =>
  ({
    childId: args.childId,
    childSessionId: args.sessionId,
    lifetime: args.lifetime ?? 1,
    snapshot: () => ({ historical: args.historical }) as unknown as ReturnType<ChildNode["snapshot"]>,
    displayTitle: () => args.title ?? args.childId,
    lastWorkState: () => undefined,
    viewState: () => ({}),
    cancelPending: () => false,
  }) as unknown as ChildNode;

function joinsOf(tree: TreeState, children: readonly ChildNode[]): ChildRowJoin[] {
  return buildChildRowJoins({
    tree,
    children: new Map(children.map((child) => [child.childId, child])),
    rootSessionId: "root-s",
    interactions: [],
    factsFor: () => undefined,
  });
}

describe("child row joins: historical nodes", () => {
  it("joins every historical node without a live record even after a new live child arrives", () => {
    const tree = createTreeState();
    tree.children = new Map([
      ["child-3", record("c3", 3, "child-3", "root-s")],
    ]);
    tree.retained = [
      { childId: "c1", lifetime: 1, chain: ["child-1", "root-s"], title: "One" },
      { childId: "c2", lifetime: 2, chain: ["child-2", "root-s"], title: "Two" },
    ];
    const children = [
      node({ childId: "c1", sessionId: "child-1", historical: true, title: "One" }),
      node({ childId: "c2", sessionId: "child-2", historical: true, title: "Two" }),
      node({ childId: "c3", sessionId: "child-3", lifetime: 3, historical: false, title: "Three" }),
    ];
    const view = projectSubagentTree("root-chat", joinsOf(tree, children));
    assert.deepEqual(flattenSubagentRows(view).map((row) => [row.childId, row.title]), [
      ["c3", "Three"],
      ["c2", "Two"],
      ["c1", "One"],
    ], "the live row stays main; historical rows keep newest-first idle order");
  });

  it("shows a child announced again during a restore once, as the live record", () => {
    const tree = createTreeState();
    tree.children = new Map([
      ["child-1", record("c1", 1, "child-1", "root-s", { restored: "pending" })],
    ]);
    tree.retained = [{ childId: "c1", lifetime: 1, chain: ["child-1", "other-root"], title: "Stale" }];
    const joins = joinsOf(tree, [node({ childId: "c1", sessionId: "child-1", historical: true, title: "Live" })]);
    assert.equal(joins.filter((join) => join.childId === "c1").length, 1, "no duplicate row");
    const c1 = joins.find((join) => join.childId === "c1")!;
    assert.equal(c1.parentSessionId, "root-s", "the live record decides the parent, not the retained chain");
    assert.equal(c1.announcementOrder, 1);
    const view = projectSubagentTree("root-chat", joins);
    assert.deepEqual(flattenSubagentRows(view).map((row) => row.childId), ["c1"]);
  });

  it("a retained child is listed under the new child that took its parent's session id", () => {
    const tree = createTreeState();
    tree.children = new Map([
      ["child-1", record("c3", 3, "child-1", "root-s")],
    ]);
    tree.retained = [
      { childId: "c1", lifetime: 1, chain: ["child-1", "root-s"], title: "Old parent" },
      { childId: "c2", lifetime: 2, chain: ["child-2", "child-1", "root-s"], title: "Old child" },
    ];
    const children = [
      node({ childId: "c1", sessionId: "child-1", historical: true, title: "Old parent" }),
      node({ childId: "c2", sessionId: "child-2", lifetime: 2, historical: true, title: "Old child" }),
      node({ childId: "c3", sessionId: "child-1", lifetime: 3, historical: false, title: "New parent" }),
    ];
    const joins = joinsOf(tree, children);
    const byId = new Map(joins.map((join) => [join.childId, join]));
    assert.equal(byId.has("c1"), false, "the live session replaces the retained same-session child");
    assert.equal(byId.get("c2")!.parentSessionId, "child-1");
    assert.deepEqual(byId.get("c2")!.ancestorIds, ["c3"], "the ancestor is the row it is listed under, so collapsing that row hides it");
    assert.deepEqual(byId.get("c2")!.ancestorTitles, ["New parent"]);
    assert.equal(byId.get("c3")!.parentSessionId, "root-s");
    assert.deepEqual(byId.get("c3")!.ancestorIds, []);
    const view = projectSubagentTree("root-chat", joins);
    assert.deepEqual(
      view.groups.map((group) => [group.parentSessionId, group.rows.map((row) => row.childId), (group.idleRows ?? []).map((row) => row.childId)]),
      [["child-1", [], ["c2"]], ["root-s", ["c3"], []]],
      "order and grouping follow announcement order",
    );
  });

  it("a retained child's chain resolves to its parent live again under the same session id", () => {
    const tree = createTreeState();
    tree.children = new Map([
      ["child-1", record("c1", 1, "child-1", "root-s")],
    ]);
    tree.retained = [
      { childId: "c2", lifetime: 2, chain: ["child-2", "child-1", "root-s"], title: "Child" },
    ];
    const joins = joinsOf(tree, [
      node({ childId: "c1", sessionId: "child-1", lifetime: 1, historical: false, title: "Parent" }),
      node({ childId: "c2", sessionId: "child-2", lifetime: 2, historical: true, title: "Child" }),
    ]);
    const c2 = joins.find((join) => join.childId === "c2")!;
    assert.deepEqual(c2.ancestorIds, ["c1"]);
    assert.equal(c2.depth, 2);
    const view = projectSubagentTree("root-chat", joins);
    assert.deepEqual(
      view.groups.map((group) => [group.parentSessionId, group.rows.map((row) => row.childId), (group.idleRows ?? []).map((row) => row.childId)]),
      [["root-s", ["c1"], []], ["child-1", [], ["c2"]]],
    );
    assert.deepEqual(flattenSubagentRows(view).map((row) => row.childId), ["c1", "c2"]);
  });

  it("a retained child's chain falls back to a live parent with a new child id", () => {
    const tree = createTreeState();
    tree.children = new Map([
      ["child-1", record("c3", 3, "child-1", "root-s")],
    ]);
    tree.retained = [
      { childId: "c2", lifetime: 2, chain: ["child-2", "child-1", "root-s"], title: "Child" },
    ];
    const joins = joinsOf(tree, [
      node({ childId: "c3", sessionId: "child-1", lifetime: 3, historical: false, title: "New parent" }),
      node({ childId: "c2", sessionId: "child-2", lifetime: 2, historical: true, title: "Child" }),
    ]);
    const c2 = joins.find((join) => join.childId === "c2")!;
    assert.deepEqual(c2.ancestorIds, ["c3"]);
    const view = projectSubagentTree("root-chat", joins);
    assert.deepEqual(
      view.groups.map((group) => [group.parentSessionId, group.rows.map((row) => row.childId), (group.idleRows ?? []).map((row) => row.childId)]),
      [["child-1", [], ["c2"]], ["root-s", ["c3"], []]],
      "the retained child's earlier announcement keeps its group first",
    );
  });
});
