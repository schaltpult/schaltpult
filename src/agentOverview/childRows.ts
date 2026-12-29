// Pure extraction of the native coordinator's child-row math.
// Bodies are copied verbatim from coordinator.ts (parentKeyOf, childRowsOf,
// realChildRowsOf, selectionPathOf, descendantSummaryOf), parameterized by the
// tree view and this connection's expansion/selection instead of coordinator
// closures. No vscode, node, DOM or network imports.

import {
  flattenSubagentRows,
  type SubagentTreeRow,
  type SubagentTreeView,
} from "./treeProjection.js";
import { formatDescendantSummary } from "./projection.js";
import type { ChildRowSummary, OverviewIdleGroupSummary } from "./contract.js";
import { summarizeDescendants, type DescendantAttention } from "../subagents/attention.js";

/** The ONE parent-key scheme: the idle group's parent identity as the
 * parent branch's childId, or "root" for root-level groups. */
export function parentKeyOf(
  view: SubagentTreeView,
  childIdBySessionId: ReadonlyMap<string, string>,
  parentSessionId: string,
): string {
  if ((view.rootChatId !== "" && parentSessionId === view.rootChatId) || parentSessionId === "") {
    return "root";
  }
  return childIdBySessionId.get(parentSessionId) ?? "root";
}

/** The idle-group row id for one parent key ("root" or a childId). */
export function idleGroupIdOf(parentKey: string): string {
  return `ig:${parentKey}`;
}

/** The parent key carried by an idle-group row id; undefined for any other id. */
export function idleGroupParentKeyOf(id: string): string | undefined {
  return id.startsWith("ig:") ? id.slice("ig:".length) : undefined;
}

/** Every live idle-group row id of a view, in group order. */
export function idleGroupIdsOf(view: SubagentTreeView): readonly string[] {
  const childIdBySessionId = new Map(
    flattenSubagentRows(view).map((row) => [row.sessionId, row.childId]),
  );
  return view.groups
    .filter((group) => group.idleRows !== undefined && group.idleRows.length > 0)
    .map((group) => idleGroupIdOf(parentKeyOf(view, childIdBySessionId, group.parentSessionId)));
}

/** The host-minted read-only path set for the selected child — its own chain
 * (childId + every ancestorId) and the parent key of its containing idle group.
 * Pure derivation from the live view; no store is consulted or written. */
export function selectionPathOf(
  view: SubagentTreeView,
  childId: string,
): { chain: Set<string>; idleGroupKeys: Set<string> } {
  const rows = flattenSubagentRows(view);
  const childRow = rows.find((r) => r.childId === childId);
  const chain = new Set<string>();
  const idleGroupKeys = new Set<string>();
  if (childRow === undefined) return { chain, idleGroupKeys };
  chain.add(childRow.childId);
  for (const id of childRow.ancestorIds ?? []) chain.add(id);
  const childIdBySessionId = new Map(rows.map((row) => [row.sessionId, row.childId]));
  for (const group of view.groups) {
    if ((group.idleRows ?? []).some((r) => r.childId === childId)) {
      idleGroupKeys.add(parentKeyOf(view, childIdBySessionId, group.parentSessionId));
    }
  }
  return { chain, idleGroupKeys };
}

type ChildRowsInput = {
  view: SubagentTreeView | undefined;
  /** Explicit user collapses (absent = expanded). */
  collapsed: ReadonlySet<string>;
  /** Inverted idle-group store: absent = collapsed. */
  isIdleGroupExpanded(parentKey: string): boolean;
  /** The child this connection displays; its path is never hidden. */
  selectedChildId?: string;
  /** This connection's own unread predicate. When supplied it
   * replaces the row's tree-provided unread, so the rollup counts exactly the
   * children this connection has not acknowledged. */
  unreadOf?(childId: string): boolean;
};

/** Flat announcement-order child rows with host-computed hidden facts. */
export function projectChildRows(input: ChildRowsInput): readonly ChildRowSummary[] {
  const { view } = input;
  if (view === undefined) return [];
  const collapsed = input.collapsed;
  const selectionOnPath =
    input.selectedChildId !== undefined
      ? selectionPathOf(view, input.selectedChildId)
      : undefined;
  const onSelectionPath = (row: { childId: string; ancestorIds?: readonly string[] }): boolean =>
    selectionOnPath !== undefined &&
    (selectionOnPath.chain.has(row.childId) ||
      (row.ancestorIds ?? []).some((id) => selectionOnPath.chain.has(id)));
  const allRows = flattenSubagentRows(view);
  const childIdBySessionId = new Map(allRows.map((row) => [row.sessionId, row.childId]));
  const rowsByChildId = new Map(allRows.map((row) => [row.childId, row]));

  type IdleGroupInfo = {
    groupId: string;
    parentKey: string;
    ancestorIds: readonly string[];
    ancestorTitles: readonly string[];
    depth: number;
    expanded: boolean;
    groupOnPath: boolean;
  };
  const idleGroupForGroup = new Map<object, IdleGroupInfo>();
  const idleGroupOfRow = new Map<string, IdleGroupInfo>();
  for (const group of view.groups) {
    if (group.idleGroup === undefined || group.idleRows === undefined || group.idleRows.length === 0) continue;
    const parentKey = parentKeyOf(view, childIdBySessionId, group.parentSessionId);
    const parentRow = parentKey === "root" ? undefined : rowsByChildId.get(parentKey);
    const info: IdleGroupInfo = {
      groupId: idleGroupIdOf(parentKey),
      parentKey,
      ancestorIds: parentRow === undefined ? [] : [...(parentRow.ancestorIds ?? []), parentRow.childId],
      ancestorTitles: parentRow === undefined ? [] : [...parentRow.ancestorTitles, parentRow.title],
      depth: parentRow === undefined ? 1 : parentRow.depth + 1,
      expanded: input.isIdleGroupExpanded(parentKey),
      groupOnPath: selectionOnPath?.idleGroupKeys.has(parentKey) === true,
    };
    idleGroupForGroup.set(group, info);
    for (const row of group.idleRows) idleGroupOfRow.set(row.childId, info);
  }

  const hiddenByChildId = new Map<string, boolean>();
  const hiddenOfChild = (childId: string): boolean => {
    const known = hiddenByChildId.get(childId);
    if (known !== undefined) return known;
    const row = rowsByChildId.get(childId);
    if (row === undefined) return false;
    // Mark in progress as visible: the tree is acyclic, but a malformed
    // ancestor list must never recurse forever.
    hiddenByChildId.set(childId, false);
    const idle = idleGroupOfRow.get(childId);
    const ancestors = row.ancestorIds ?? [];
    const parentId = ancestors.length === 0 ? undefined : ancestors[ancestors.length - 1];
    const ancestorCollapsed = ancestors.some((id) => collapsed.has(id));
    const selfCollapsed = idle === undefined && collapsed.has(row.childId);
    const hidden = onSelectionPath(row)
      ? false
      : (selfCollapsed || ancestorCollapsed) ||
        (idle !== undefined && !(idle.expanded || idle.groupOnPath)) ||
        (parentId !== undefined && hiddenOfChild(parentId));
    hiddenByChildId.set(childId, hidden);
    return hidden;
  };
  const hiddenOfGroup = (info: IdleGroupInfo): boolean => {
    if (info.groupOnPath) return false;
    if (selectionOnPath !== undefined && info.ancestorIds.some((id) => selectionOnPath.chain.has(id))) return false;
    return info.ancestorIds.some((id) => collapsed.has(id)) ||
      (info.parentKey !== "root" && hiddenOfChild(info.parentKey));
  };

  const unreadOf = input.unreadOf;
  const rowsOf = (idleGroupId?: string) => (row: SubagentTreeRow): ChildRowSummary => ({
    childId: row.childId,
    title: row.title,
    ...(row.stateLabel !== undefined ? { stateLabel: row.stateLabel } : {}),
    workStateTag: row.workStateTag,
    errorTag: row.errorTag,
    unread: unreadOf === undefined ? row.unread : unreadOf(row.childId),
    needsInput: row.needsInput,
    ...(row.asks === true ? { asks: true as const } : {}),
    cancelPermitted: row.cancelPermitted,
    depth: row.depth,
    ancestorTitles: [...row.ancestorTitles],
    ancestorIds: [...(row.ancestorIds ?? [])],
    hidden: hiddenOfChild(row.childId),
    ...(row.description !== undefined ? { description: row.description } : {}),
    ...(row.sessionId !== undefined ? { sessionId: row.sessionId } : {}),
    ...(idleGroupId !== undefined ? { idleGroupId } : {}),
    ...(row.historical === true ? { historical: true } : {}),
  });
  const out: ChildRowSummary[] = [];
  for (const group of view.groups) {
    for (const row of group.rows) out.push(rowsOf()(row));
    const info = idleGroupForGroup.get(group);
    if (group.idleGroup !== undefined && group.idleRows !== undefined && group.idleRows.length > 0 && info !== undefined) {
      const idleGroup: OverviewIdleGroupSummary = {
        groupId: info.groupId,
        label: `Inactive subagents (${group.idleGroup.count})`,
        count: group.idleGroup.count,
      };
      out.push({
        childId: info.groupId,
        title: idleGroup.label,
        workStateTag: "idle",
        errorTag: false,
        unread: false,
        needsInput: false,
        cancelPermitted: false,
        depth: info.depth,
        ancestorTitles: [...info.ancestorTitles],
        ancestorIds: [...info.ancestorIds],
        hidden: hiddenOfGroup(info),
        idleGroupId: info.groupId,
        idleGroup,
      });
      for (const row of group.idleRows) out.push(rowsOf(info.groupId)(row));
    }
  }
  return out;
}

/** REAL children only — the synthesized `ig:` group rows are never valid
 * selection or cancellation targets. */
export function realChildRows(rows: readonly ChildRowSummary[]): readonly ChildRowSummary[] {
  return rows.filter((r) => r.idleGroup === undefined);
}

/** True when childId is a REAL announced child row of the view — the
 * synthesized `ig:` group rows and unknown ids are never members. */
export function hasRealChildRow(view: SubagentTreeView | undefined, childId: string): boolean {
  return view !== undefined && flattenSubagentRows(view).some((row) => row.childId === childId);
}

/** Descendant rollup copy — present exactly when a descendant needs input or
 * has unread activity; never reports errors; partition-blind. */
export function descendantSummaryOf(children: readonly ChildRowSummary[]): string | undefined {
  const rollups = descendantAttentionFromRows(children).map(summarizeDescendants);
  return formatDescendantSummary({
    pendingRequests: rollups.reduce((sum, r) => sum + r.pendingRequests, 0),
    unreadChildren: rollups.reduce((sum, r) => sum + r.unreadChildren, 0),
    errorChildren: children.filter((r) => r.errorTag).length,
  });
}

type BuiltDescendant = {
  childId: string;
  pendingRequests: number;
  unread: boolean;
  children: BuiltDescendant[];
};

/** The minimal row facts the descendant attention builder reads — satisfied
 * by both wire `ChildRowSummary` rows and raw `SubagentTreeRow` rows. */
export type DescendantAttentionRow = {
  childId: string;
  needsInput: boolean;
  unread: boolean;
  ancestorIds?: readonly string[];
  idleGroup?: unknown;
};

/** The descendant attention records both hosts feed `nextInputOwner` —
 * nested by ancestry (immediate parent last in `ancestorIds`) in pre-order;
 * the synthesized `ig:` group rows are never owners. */
export function descendantAttentionFromRows(
  rows: readonly DescendantAttentionRow[],
): readonly DescendantAttention[] {
  const real = rows.filter((r) => r.idleGroup === undefined);
  const built = new Map<string, BuiltDescendant>();
  for (const row of real) {
    built.set(row.childId, {
      childId: row.childId,
      pendingRequests: row.needsInput ? 1 : 0,
      unread: row.unread,
      children: [],
    });
  }
  const top: BuiltDescendant[] = [];
  for (const row of real) {
    const node = built.get(row.childId);
    if (node === undefined) continue;
    const ancestors = row.ancestorIds ?? [];
    const parent = ancestors.length === 0 ? undefined : built.get(ancestors[ancestors.length - 1]);
    if (parent === undefined) top.push(node);
    else parent.children.push(node);
  }
  const finish = (node: BuiltDescendant): DescendantAttention => ({
    childId: node.childId,
    pendingRequests: node.pendingRequests,
    unread: node.unread,
    ...(node.children.length > 0 ? { children: node.children.map(finish) } : {}),
  });
  return top.map(finish);
}
