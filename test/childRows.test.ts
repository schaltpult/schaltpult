// 56-02 (SUB-02): pure per-root child-row projection — the extracted native
// enrolment/collapse/idle-group/rollup math, proven without a server.
import assert from "node:assert/strict";
import {
  descendantSummaryOf,
  parentKeyOf,
  projectChildRows,
  realChildRows,
  selectionPathOf,
} from "../src/agentOverview/childRows.js";
import { projectSubagentTree, type ChildRowJoin, type SubagentTreeRow, type SubagentTreeView } from "../src/agentOverview/treeProjection.js";

function row(childId: string, sessionId: string, title: string, depth: number, ancestorTitles: string[], ancestorIds: string[] = [], extra: Partial<SubagentTreeRow> = {}): SubagentTreeRow {
  return {
    childId,
    sessionId,
    title,
    workStateTag: "running",
    errorTag: false,
    depth,
    ancestorTitles,
    ancestorIds,
    unread: false,
    needsInput: false,
    cancelPermitted: true,
    stateLabel: "Running",
    ...extra,
  };
}

const root: SubagentTreeRow = row("k-root", "s-root", "Researcher", 1, []);
const nested: SubagentTreeRow = row("k-nested", "s-nested", "Reader", 2, ["Researcher"], ["k-root"]);

function view(groups: SubagentTreeView["groups"] = [{ parentSessionId: "root-chat", rows: [root, nested] }]): SubagentTreeView {
  return { rootChatId: "root-chat", groups };
}

const expanded = { isIdleGroupExpanded: () => true };
const collapsed = { isIdleGroupExpanded: () => false };

describe("child rows: nesting, ordering and collapse", () => {
  it("keeps announcement order with depth and ancestor identity", () => {
    const rows = projectChildRows({ view: view(), collapsed: new Set(), ...collapsed });
    assert.deepEqual(rows.map(r => [r.childId, r.depth]), [["k-root", 1], ["k-nested", 2]]);
    assert.deepEqual(rows[1]!.ancestorTitles, ["Researcher"]);
    assert.deepEqual(rows[1]!.ancestorIds, ["k-root"]);
  });

  it("hides every descendant of a collapsed branch", () => {
    const rows = projectChildRows({ view: view(), collapsed: new Set(["k-root"]), ...collapsed });
    assert.deepEqual(rows.map(r => [r.childId, r.hidden]), [["k-root", true], ["k-nested", true]]);
  });

  it("never hides the selected descendant's whole path and writes nothing", () => {
    const collapsedIds = new Set(["k-root"]);
    const rows = projectChildRows({ view: view(), collapsed: collapsedIds, ...collapsed, selectedChildId: "k-nested" });
    assert.equal(rows.find(r => r.childId === "k-nested")!.hidden, false);
    assert.deepEqual([...collapsedIds], ["k-root"], "projection must not write the collapse record");
  });

  it("reports exactly the announced ancestor chain as the selection path", () => {
    const path = selectionPathOf(view(), "k-nested");
    assert.deepEqual([...path.chain], ["k-nested", "k-root"]);
    assert.equal(path.idleGroupKeys.size, 0);
  });
});

describe("child rows: idle groups and historical rows", () => {
  const idleRoot = row("k-idle", "s-idle", "Researcher", 1, [], [], { stateLabel: "Idle · finished", workStateTag: "idle" });
  const groupedView = view([{ parentSessionId: "root-chat", rows: [], idleGroup: { childIds: ["k-idle"], count: 1 }, idleRows: [idleRoot] }]);

  it("emits one count-only group row with an ig: id per parent", () => {
    const rows = projectChildRows({ view: groupedView, collapsed: new Set(), ...expanded });
    const group = rows[0]!;
    assert.equal(group.childId, "ig:root");
    assert.equal(group.title, "Inactive subagents (1)");
    assert.equal(group.idleGroup?.count, 1);
    assert.equal(rows[1]!.idleGroupId, "ig:root");
  });

  it("hides grouped rows while the group is collapsed, and shows them expanded", () => {
    const closed = projectChildRows({ view: groupedView, collapsed: new Set(), ...collapsed });
    assert.equal(closed.find(r => r.childId === "k-idle")!.hidden, true);
    const open = projectChildRows({ view: groupedView, collapsed: new Set(), ...expanded });
    assert.equal(open.find(r => r.childId === "k-idle")!.hidden, false);
  });

  it("reveals a grouped selection's group without writing the record", () => {
    const rows = projectChildRows({ view: groupedView, collapsed: new Set(), ...collapsed, selectedChildId: "k-idle" });
    assert.equal(rows.find(r => r.childId === "k-idle")!.hidden, false);
  });

  it("drops group rows from the real selection set", () => {
    const rows = projectChildRows({ view: groupedView, collapsed: new Set(), ...expanded });
    assert.deepEqual(realChildRows(rows).map(r => r.childId), ["k-idle"]);
  });

  it("carries historical rows and never a cancel grant", () => {
    const historic = row("k-old", "s-old", "Old", 1, [], [], { historical: true, cancelPermitted: false, stateLabel: undefined });
    const rows = projectChildRows({ view: view([{ parentSessionId: "root-chat", rows: [historic] }]), collapsed: new Set(), ...collapsed });
    assert.equal(rows[0]!.historical, true);
    assert.equal(rows[0]!.cancelPermitted, false);
    assert.equal(rows[0]!.stateLabel, undefined);
  });

  it("computes the group parent key from the parent branch identity", () => {
    const map = new Map([["s-root", "k-root"]]);
    assert.equal(parentKeyOf({ rootChatId: "root-chat", groups: [] }, map, "root-chat"), "root");
    assert.equal(parentKeyOf({ rootChatId: "root-chat", groups: [] }, map, "s-root"), "k-root");
    assert.equal(parentKeyOf({ rootChatId: "root-chat", groups: [] }, map, "s-unknown"), "root");
  });
});

describe("child rows: descendant rollup", () => {
  it("counts each child once across partitions", () => {
    const children = projectChildRows({
      view: view([
        { parentSessionId: "root-chat", rows: [root], idleGroup: { childIds: ["k-idle"], count: 1 }, idleRows: [row("k-idle", "s-idle", "Idle one", 1, [], [], { unread: true })] },
      ]),
      collapsed: new Set(),
      ...expanded,
    });
    const summary = descendantSummaryOf(children);
    assert.ok(summary !== undefined);
    assert.match(summary, /1/);
  });

  it("is absent when nothing needs attention", () => {
    assert.equal(descendantSummaryOf(projectChildRows({ view: view(), collapsed: new Set(), ...collapsed })), undefined);
  });
});

describe("child rows: hidden parents hide nested groups and children", () => {
  const idleState = { label: "Idle · finished", error: false, tag: "idle" };
  const join = (childId: string, parentSessionId: string, order: number, depth: number, ancestorTitles: string[], ancestorIds: string[]): ChildRowJoin => ({
    childId,
    sessionId: `s-${childId}`,
    parentSessionId,
    announcementOrder: order,
    title: childId.toUpperCase(),
    state: idleState,
    depth,
    ancestorTitles,
    ancestorIds,
    unread: false,
    needsInput: false,
    cancelPermitted: false,
    inactiveConfirmed: true,
  });
  const nestedIdle = (): SubagentTreeView => projectSubagentTree("root-chat", [
    join("a", "root-chat", 1, 1, [], []),
    join("b", "s-a", 2, 2, ["a"], ["a"]),
    join("c", "s-b", 3, 3, ["b", "a"], ["b", "a"]),
  ]);
  const hiddenMap = (view: SubagentTreeView, open: string[], options: { collapsed?: string[]; selected?: string } = {}) =>
    new Map(projectChildRows({
      view,
      collapsed: new Set(options.collapsed ?? []),
      isIdleGroupExpanded: (key) => open.includes(key),
      ...(options.selected === undefined ? {} : { selectedChildId: options.selected }),
    }).map((row) => [row.childId, row.hidden]));

  it("nothing expanded: parents hidden by their collapsed idle groups hide their nested groups and children", () => {
    const hidden = hiddenMap(nestedIdle(), []);
    assert.deepEqual([...hidden], [
      ["ig:root", false],
      ["a", true],
      ["ig:a", true],
      ["b", true],
      ["ig:b", true],
      ["c", true],
    ]);
  });

  it("only the first expanded: its child shows, everything below remains hidden", () => {
    const hidden = hiddenMap(nestedIdle(), ["root"]);
    assert.deepEqual([...hidden], [
      ["ig:root", false],
      ["a", false],
      ["ig:a", false],
      ["b", true],
      ["ig:b", true],
      ["c", true],
    ]);
  });

  it("all expanded: every group and child is visible", () => {
    const hidden = hiddenMap(nestedIdle(), ["root", "a", "b"]);
    assert.equal([...hidden.values()].every((value) => value === false), true);
  });

  it("a selected child at depth 3 keeps itself, its ancestors and the groups on its path visible", () => {
    const hidden = hiddenMap(nestedIdle(), [], { collapsed: ["a", "b"], selected: "c" });
    assert.equal([...hidden.values()].every((value) => value === false), true);
    assert.equal(hidden.get("c"), false);
    assert.equal(hidden.get("b"), false);
    assert.equal(hidden.get("a"), false);
    assert.equal(hidden.get("ig:b"), false);
  });
});
