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
import type { DescendantAttention } from "../subagents/attention.js";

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

export type ChildRowsInput = {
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
  const childIdBySessionId = new Map(
    flattenSubagentRows(view).map((row) => [row.sessionId, row.childId]),
  );
  const rowsByChildId = new Map(flattenSubagentRows(view).map((row) => [row.childId, row]));
  const expandedGroups = new Set(
    view.groups
      .filter((g) => g.idleRows !== undefined && g.idleRows.length > 0)
      .map((g) => parentKeyOf(view, childIdBySessionId, g.parentSessionId))
      .filter((key) => input.isIdleGroupExpanded(key)),
  );
  const unreadOf = input.unreadOf;
  const rowsOf = (idleGroupId?: string) => (row: SubagentTreeRow): ChildRowSummary => ({
    childId: row.childId,
    title: row.title,
    ...(row.stateLabel !== undefined ? { stateLabel: row.stateLabel } : {}),
    workStateTag: row.workStateTag,
    errorTag: row.errorTag,
    unread: unreadOf === undefined ? row.unread : unreadOf(row.childId),
    needsInput: row.needsInput,
    cancelPermitted: row.cancelPermitted,
    depth: row.depth,
    ancestorTitles: [...row.ancestorTitles],
    ancestorIds: [...(row.ancestorIds ?? [])],
    hidden:
      (collapsed.has(row.childId) || (row.ancestorIds ?? []).some((id) => collapsed.has(id))) &&
      !onSelectionPath(row),
    ...(row.description !== undefined ? { description: row.description } : {}),
    ...(row.sessionId !== undefined ? { sessionId: row.sessionId } : {}),
    ...(idleGroupId !== undefined ? { idleGroupId } : {}),
    ...(row.historical === true ? { historical: true } : {}),
  });
  const out: ChildRowSummary[] = [];
  for (const group of view.groups) {
    for (const row of group.rows) out.push(rowsOf()(row));
    if (group.idleGroup !== undefined && group.idleRows !== undefined && group.idleRows.length > 0) {
      const parentKey = parentKeyOf(view, childIdBySessionId, group.parentSessionId);
      const groupId = `ig:${parentKey}`;
      const parentRow = parentKey === "root" ? undefined : rowsByChildId.get(parentKey);
      const ancestorIds =
        parentRow === undefined ? [] : [...(parentRow.ancestorIds ?? []), parentRow.childId];
      const ancestorTitles =
        parentRow === undefined ? [] : [...parentRow.ancestorTitles, parentRow.title];
      const key = parentKey;
      const expanded = expandedGroups.has(key);
      const groupOnPath = selectionOnPath?.idleGroupKeys.has(key) === true;
      const groupHidden =
        ancestorIds.some((id) => collapsed.has(id)) &&
        !(groupOnPath || (selectionOnPath !== undefined && ancestorIds.some((id) => selectionOnPath.chain.has(id))));
      const idleGroup: OverviewIdleGroupSummary = {
        groupId,
        label: `Inactive subagents (${group.idleGroup.count})`,
        count: group.idleGroup.count,
      };
      out.push({
        childId: groupId,
        title: idleGroup.label,
        workStateTag: "idle",
        errorTag: false,
        unread: false,
        needsInput: false,
        cancelPermitted: false,
        depth: parentRow === undefined ? 1 : parentRow.depth + 1,
        ancestorTitles,
        ancestorIds,
        hidden: groupHidden,
        idleGroupId: groupId,
        idleGroup,
      });
      for (const row of group.idleRows) out.push(rowsOf(groupId)(row));
      for (let i = out.length - group.idleRows.length; i < out.length; i += 1) {
        const r = out[i];
        const ancestorCollapsed =
          (r.ancestorIds ?? []).some((id) => collapsed.has(id)) &&
          !onSelectionPath(r);
        out[i] = { ...r, hidden: !(expanded || groupOnPath) || ancestorCollapsed };
      }
    }
  }
  return out;
}

/** REAL children only — the synthesized `ig:` group rows are never valid
 * selection or cancellation targets. */
export function realChildRows(rows: readonly ChildRowSummary[]): readonly ChildRowSummary[] {
  return rows.filter((r) => r.idleGroup === undefined);
}

/** Descendant rollup copy — present exactly when a descendant needs input or
 * has unread activity; never reports errors; partition-blind. */
export function descendantSummaryOf(children: readonly ChildRowSummary[]): string | undefined {
  return formatDescendantSummary({
    pendingRequests: children.filter((r) => r.needsInput).length,
    unreadChildren: children.filter((r) => r.unread).length,
    errorChildren: children.filter((r) => r.errorTag).length,
  });
}

type BuiltDescendant = {
  childId: string;
  pendingRequests: number;
  unread: boolean;
  children: BuiltDescendant[];
};

/** The descendant attention records the native
 * coordinator builds inline, projected from the same host rows so both hosts
 * feed `nextInputOwner` one shape. Nested by ancestry (immediate parent last
 * in `ancestorIds`); the synthesized `ig:` group rows are never owners. */
export function attentionDescendantsOf(
  rows: readonly ChildRowSummary[],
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
