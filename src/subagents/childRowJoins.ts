// Pure child-row join out of createSubagentTree (DOM-2). Formats the live
// tree + node map into the per-child join inputs `projectSubagentTree` turns
// into rows; no closure state, no mutation.

import type { ChildRowJoin } from "../agentOverview/treeProjection.js";
import type { PendingInteraction } from "../wire/interactionTypes.js";
import { type TreeState, ancestorChain } from "./associations.js";
import { childWorkStateView, type ChildNode } from "./childNode.js";
import { childCancelAuthorized, type CancelFacts } from "./cancellation.js";
import { UNCONFIRMED as UNCONFIRMED_VIEW } from "./workState.js";
import { workStateLabel } from "./workStateLabels.js";

export type ChildRowJoinsInput = {
  tree: TreeState;
  children: ReadonlyMap<string, ChildNode>;
  rootSessionId: string;
  interactions: readonly PendingInteraction[];
  factsFor(childId: string): CancelFacts | undefined;
};

export function buildChildRowJoins({ tree, children, rootSessionId, interactions, factsFor }: ChildRowJoinsInput): ChildRowJoin[] {
  const sessionNode = new Map<string, ChildNode>();
  for (const node of children.values()) sessionNode.set(node.childSessionId, node);
  /** depth + ancestor titles/ids computed once for each join shape. */
  const ancestorFields = (chain: string[], childIdOf: (sessionId: string) => string | undefined) => {
    const ancestors = chain.slice(1, -1);
    return {
      depth: chain.length - 1,
      ancestorTitles: ancestors.map((sid) => sessionNode.get(sid)?.displayTitle() ?? ""),
      ancestorIds: ancestors.map((sid) => childIdOf(sid) ?? ""),
    };
  };
  const records = [...tree.children.values()].sort((a, b) => a.lifetime - b.lifetime);
  // EVERY historical node joins after the
  // sweep — the retained nodes (historical, never deleted) carry their own
  // retained work-state when the live record table was retired, and the
  // inactive group takes historical children regardless of their last
  // outcome (idle evidence keeps its label; the rest render unlabeled).
  // When the live table is empty, ancestor child ids resolve through
  // the retained entries (retireGeneration captured each chain).
  const childIdByRetainedSession = new Map<string, string>();
  for (const [sid, rec] of tree.children) childIdByRetainedSession.set(sid, rec.childId);
  if (tree.children.size === 0) {
    for (const r of tree.retained) {
      if (!childIdByRetainedSession.has(r.chain[0])) childIdByRetainedSession.set(r.chain[0], r.childId);
    }
  }
  const historicalJoins: ChildRowJoin[] = tree.children.size === 0
    ? [...children.values()]
        .filter((n) => n.snapshot().historical)
        .map((n) => {
          // After the sweep the live table is empty, so
          // ancestorChain on it collapses to [childSessionId]. The chain
          // was captured on the node's record at retireGeneration — join
          // from the retained entry so depth/ancestors survive.
          const chain = tree.retained.find((r) => r.childId === n.childId)?.chain
            ?? ancestorChain(tree, n.childSessionId, rootSessionId);
          const evidence = n.lastWorkState() ?? UNCONFIRMED_VIEW;
          // An inactive row without a confirmed idle outcome
          // renders NO state label — never "Unconfirmed", never stale.
          const suppress = evidence.kind !== "idle";
          const retainedState = workStateLabel(childWorkStateView(evidence, n));
          return {
            childId: n.childId,
            sessionId: n.childSessionId,
            parentSessionId: chain[1] ?? rootSessionId,
            announcementOrder: n.lifetime,
            title: n.displayTitle(),
            state: retainedState,
            ...(suppress ? { suppressStateLabel: true } : {}),
            ...ancestorFields(chain, (sid) => childIdByRetainedSession.get(sid)),
            unread: n.viewState().unreadMarker !== undefined,
            needsInput: false,
            ...(n.snapshot().historical ? { historical: true } : {}),
            // A retired child is an inactive member regardless
            // of its last outcome — and never carries a cancel grant.
            inactiveConfirmed: true,
            cancelPermitted: false,
          } satisfies ChildRowJoin;
        })
    : [];
  const joins: ChildRowJoin[] = records.flatMap((record): ChildRowJoin[] => {
    const node = children.get(record.childId);
    const facts = factsFor(record.childId);
    const chain = ancestorChain(tree, record.childSessionId, rootSessionId);
    if (node === undefined) {
      // A record without a node joins WITHOUT display
      // facts — it never becomes a row, but its existence disqualifies
      // ancestor branches from grouping (unconfirmed ≠ idle).
      return [{
        childId: record.childId,
        sessionId: record.childSessionId,
        parentSessionId: record.parentSessionId,
        announcementOrder: record.lifetime,
        title: "",
        ...ancestorFields(chain, (sid) => tree.children.get(sid)?.childId),
        unread: false,
        needsInput: false,
        cancelPermitted: false,
        nodeAbsent: true,
      }];
    }
    const needsInput =
      record.workState.kind === "requires_action" ||
      interactions.some((c) => c.child?.childId === record.childId);
    // The node's RETAINED last work state is the grouping and
    // label evidence — a state-less association replay never erases it.
    const evidence = node.lastWorkState() ?? record.workState;
    const historical = node.snapshot().historical === true;
    // Same suppression rule for live-table joins — only a
    // confirmed idle outcome keeps its label on an inactive row.
    const suppress = (historical || record.restored !== undefined) && evidence.kind !== "idle";
    return [{
      childId: record.childId,
      sessionId: record.childSessionId,
      parentSessionId: record.parentSessionId,
      announcementOrder: record.lifetime,
      title: node.displayTitle(),
      ...(record.description !== undefined ? { description: record.description } : {}),
      state: workStateLabel(childWorkStateView(evidence, node)),
      ...(suppress ? { suppressStateLabel: true } : {}),
      // chain = [child, …ancestors, root]; ancestorIds mirror ancestorTitles
      // (the overview's collapse math never sees raw session ids).
      ...ancestorFields(chain, (sid) => tree.children.get(sid)?.childId),
      // Presence = unread (null = flagged without an
      // anchor item, mirroring the root store's unread?: string | null).
      unread: node.viewState().unreadMarker !== undefined,
      needsInput,
      // The node's freshness flag joins the row — the
      // overview labels historical rows muted with no live controls.
      ...(historical ? { historical: true } : {}),
      // Inactive membership — a confirmed
      // idle outcome (stored kind "idle", no pending cancel, no unresolved
      // input — the same needsInput formula as above, never a forked
      // definition), OR a retired/historical node, OR a record replayed
      // inside a restore window (restore provenance).
      inactiveConfirmed:
        (evidence.kind === "idle" &&
        !node.cancelPending() &&
        !needsInput) ||
        historical ||
        record.restored !== undefined,
      cancelPermitted: facts !== undefined && childCancelAuthorized(facts),
    }];
  });
  return [...joins, ...historicalJoins];
}
