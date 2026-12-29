// Pure per-root subagent tree projection — formats childFactsFor-style join
// inputs (collected read-only by the aggregate) into ordered per-parent child
// rows. associations.ts pure-module style: no UI imports, no mutation, no
// Map/Set in the OUTPUT (deterministic key-stable plain JSON so the publish
// equality dedup neither phantom-publishes nor misses). The main partition
// keeps announcement order (the per-root lifetime counter); the per-parent
// inactive-grouping seam is REAL: whole-subtree
// inactive direct-child branches (confirmed idle, historical, or restored)
// move into a per-parent inactive group — removed from the main rows, never
// duplicated. The inactive group is newest-announced-first
// (descending announcement order); the main partition stays ascending.
// Wire field names keep the historical `idle*` spelling.

import type { WorkStateLabelView } from "../subagents/workStateLabels.js";

export type SubagentTreeRow = {
  childId: string;
  sessionId: string;
  title: string;
  description?: string;
  /** Absent on inactive rows with no confirmed idle outcome —
   * spread-conditional, never an undefined key in the plain-JSON output. */
  stateLabel?: string;
  errorTag: boolean;
  workStateTag: string;
  depth: number;
  /** Outermost first (between root and this child). */
  ancestorTitles: readonly string[];
  /** Host-minted ancestor childIds mirroring ancestorTitles (outermost first). */
  ancestorIds?: readonly string[];
  unread: boolean;
  needsInput: boolean;
  /** A question or permission request of it is open; `needsInput` can also be
   * the agent's word for its state alone. */
  asks?: true;
  cancelPermitted: boolean;
  /** The node belongs to a retired/historical generation —
   * rows keep the muted styling (the banner lives on the child
   * transcript view ONLY; no banner/chip field exists here). */
  historical?: boolean;
};

/** One immediate parent's children in tree order. */
export type SubagentTreeParentGroup = {
  parentSessionId: string;
  rows: readonly SubagentTreeRow[];
  /** Direct-child branches whose entire known subtree is
   * inactive (confirmed idle, historical, or restored) — childIds in
   * descending announcement order (newest first); absent when none group. */
  idleGroup?: { childIds: string[]; count: number };
  /** The grouped branches' own rows — their single
   * appearance in row form (main `rows` excludes them; never a copy). Host
   * consumers that must see every branch (child presentation, membership)
   * read rows+idleRows; the renderer-facing wire projection is built separately. */
  idleRows?: readonly SubagentTreeRow[];
};

export type SubagentTreeView = {
  rootChatId: string;
  groups: readonly SubagentTreeParentGroup[];
};

/** The read-only join inputs the aggregate collects per child
 * (chatAggregate childFactsFor precedent: node + ChildRecord by childId). */
export type ChildRowJoin = {
  childId: string;
  sessionId: string;
  parentSessionId: string;
  /** Announcement order — the per-root lifetime counter. */
  announcementOrder: number;
  title: string;
  description?: string;
  /** Present iff the record has a display node — nodeAbsent joins carry no
   * row facts (they exist for the idle rule only, never a row). */
  state?: WorkStateLabelView;
  /** 1 for a direct root child; ancestorTitles excludes the child and the root. */
  depth: number;
  /** Inner first (immediate parent first) — the aggregate build chain order. */
  ancestorTitles: readonly string[];
  /** Host-minted ancestor childIds mirroring ancestorTitles (inner first). */
  ancestorIds?: readonly string[];
  unread: boolean;
  needsInput: boolean;
  /** A question or permission request of it is open; `needsInput` can also be
   * the agent's word for its state alone. */
  asks?: true;
  cancelPermitted: boolean;
  /** Join-computed inactive-membership
   * fact — a confirmed idle outcome AND !cancelPending AND !needsInput, OR
   * a historical node, OR a record with restore provenance. Computed at the
   * chatAggregate join, never a label/tag string match. Absent/false never
   * groups. */
  inactiveConfirmed?: boolean;
  /** Omit the row's state label — an inactive row with no
   * confirmed idle outcome renders no state slot at all. */
  suppressStateLabel?: boolean;
  /** A record without a node (unannounced to the display layer)
   * disqualifies its ancestor branch from grouping — unconfirmed ≠ idle. */
  nodeAbsent?: boolean;
  /** The node's historical flag (ChildSnapshot.historical) —
   * the row joins it so the UI labels historical rows; it is also inactive
   * membership evidence (a retired child stays in the inactive group). */
  historical?: boolean;
};

export function projectSubagentTree(rootChatId: string, joins: readonly ChildRowJoin[]): SubagentTreeView {
  const ordered = [...joins].sort((a, b) => a.announcementOrder - b.announcementOrder);
  // Index joins by parent once; the subtree predicate below walks this index
  // instead of rescanning every join per node.
  const childrenByParent = new Map<string, ChildRowJoin[]>();
  for (const join of ordered) {
    const siblings = childrenByParent.get(join.parentSessionId);
    if (siblings === undefined) childrenByParent.set(join.parentSessionId, [join]);
    else siblings.push(join);
  }
  const inactiveMemo = new Map<string, boolean>();
  const subtreeInactive = (parentSessionId: string): boolean => {
    const known = inactiveMemo.get(parentSessionId);
    if (known !== undefined) return known;
    const siblings = childrenByParent.get(parentSessionId);
    let inactive = true;
    if (siblings !== undefined) {
      for (const join of siblings) {
        // Direct children link through parentSessionId — never ancestor-list order.
        if (join.inactiveConfirmed !== true || join.nodeAbsent === true) {
          inactive = false;
          break;
        }
        if (!subtreeInactive(join.sessionId)) {
          inactive = false;
          break;
        }
      }
    }
    inactiveMemo.set(parentSessionId, inactive);
    return inactive;
  };
  const groups: { parentSessionId: string; rows: SubagentTreeRow[]; idleRows?: SubagentTreeRow[] }[] = [];
  const groupsByParent = new Map<string, (typeof groups)[number]>();
  for (const join of ordered) {
    // A record without a node joins for the idle rule only — it
    // never becomes a row and never opens a parent group.
    if (join.nodeAbsent === true || join.state === undefined) continue;
    // First-seen group order follows announcement order of each parent's first child.
    let group = groupsByParent.get(join.parentSessionId);
    if (group === undefined) {
      group = { parentSessionId: join.parentSessionId, rows: [] };
      groupsByParent.set(join.parentSessionId, group);
      groups.push(group);
    }
    const row: SubagentTreeRow = {
      childId: join.childId,
      sessionId: join.sessionId,
      title: join.title,
      ...(join.description !== undefined ? { description: join.description } : {}),
      ...(join.suppressStateLabel === true ? {} : { stateLabel: join.state.label }),
      errorTag: join.state.error,
      workStateTag: join.state.tag,
      depth: join.depth,
      // The contract says outermost first ("between root and this
      // child"); the aggregate build chain is inner-first, so the ROW carries
      // the documented order via reversal (grouping links through
      // parentSessionId, never the ancestor lists).
      ancestorTitles: [...join.ancestorTitles].reverse(),
      ...(join.ancestorIds !== undefined ? { ancestorIds: [...join.ancestorIds].reverse() } : {}),
      unread: join.unread,
      needsInput: join.needsInput,
      ...(join.asks === true ? { asks: true as const } : {}),
      cancelPermitted: join.cancelPermitted,
      ...(join.historical === true ? { historical: true } : {}),
    };
    // A direct child groups only when its own join fact is true AND
    // its entire known subtree passes the same inactive test; grouped
    // rows leave the main partition (each branch exactly once).
    if (join.inactiveConfirmed === true && subtreeInactive(join.sessionId)) {
      (group.idleRows ??= []).push(row);
    } else {
      group.rows.push(row);
    }
  }
  // Spread-conditional optional field — plain JSON, never an undefined key.
  // Newest-announced-first inactive order is decided here, once —
  // idleGroup.childIds derives from the same reversed copy as idleRows, so the
  // count-only group row and the rendered children can never disagree.
  return {
    rootChatId,
    groups: groups.map((group) => {
      const idleRows = [...(group.idleRows ?? [])].reverse();
      return {
        parentSessionId: group.parentSessionId,
        rows: group.rows,
        ...(idleRows.length > 0
          ? {
              idleGroup: { childIds: idleRows.map((r) => r.childId), count: idleRows.length },
              idleRows,
            }
          : {}),
      };
    }),
  };
}

/** Every branch's row — main rows in announcement order,
 * then idle-grouped rows newest-first. For host consumers that must see all
 * branches (child presentation/membership); lookups are by id, so this order
 * is not load-bearing. */
export function flattenSubagentRows(view: SubagentTreeView): readonly SubagentTreeRow[] {
  return view.groups.flatMap((group) => [...group.rows, ...(group.idleRows ?? [])]);
}

/** One announced child row by its host-minted childId. */
export function childRowOf(tree: SubagentTreeView | undefined, childId: string): SubagentTreeRow | undefined {
  return tree === undefined ? undefined : flattenSubagentRows(tree).find((row) => row.childId === childId);
}
