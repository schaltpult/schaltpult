// Pure child-row join out of createSubagentTree (DOM-2). Formats the live
// tree + node map into the per-child join inputs `projectSubagentTree` turns
// into rows; no closure state, no mutation.

import type { ChildRowJoin } from "../agentOverview/treeProjection.js";
import type { PendingInteraction } from "../wire/interactionTypes.js";
import { type TreeState, ancestorChain, chainsEqual } from "./associations.js";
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
  const ancestorFields = (
    chain: string[],
    childIdOf: (sessionId: string) => string | undefined,
    titleOf: (sessionId: string) => string | undefined = (sessionId) => sessionNode.get(sessionId)?.displayTitle(),
  ) => {
    const ancestors = chain.slice(1, -1);
    return {
      depth: chain.length - 1,
      ancestorTitles: ancestors.map((sid) => titleOf(sid) ?? ""),
      ancestorIds: ancestors.map((sid) => childIdOf(sid) ?? ""),
    };
  };
  const retainedByChildId = new Map(tree.retained.map((r) => [r.childId, r]));
  const retainedEntryFor = (chain: string[], sessionId: string) => {
    const index = chain.indexOf(sessionId);
    if (index >= 0) {
      const suffix = chain.slice(index);
      const exact = tree.retained.find((r) => r.chain[0] === sessionId && chainsEqual(r.chain, suffix));
      if (exact !== undefined) return exact;
    }
    return tree.retained.find((r) => r.chain[0] === sessionId);
  };
  // The live record first: it is the row this session id has in the list.
  const retainedChildIdFor = (chain: string[], sessionId: string): string | undefined =>
    tree.children.get(sessionId)?.childId ?? retainedEntryFor(chain, sessionId)?.childId;
  const retainedTitleFor = (chain: string[], sessionId: string): string | undefined =>
    children.get(retainedChildIdFor(chain, sessionId) ?? "")?.displayTitle() ?? retainedEntryFor(chain, sessionId)?.title;

  const records = [...tree.children.values()].sort((a, b) => a.lifetime - b.lifetime);
  const liveChildIds = new Set(records.map((record) => record.childId));
  const liveSessionIds = new Set(tree.children.keys());
  // EVERY historical node without a live record joins, always — the retained
  // nodes (historical, never deleted) carry their own retained work-state when
  // the live record table was retired, and the inactive group takes historical
  // children regardless of their last outcome (idle evidence keeps its label;
  // the rest render unlabeled). Chains and ancestor ids resolve through the
  // retained entries unless the ancestor's session is live again.
  const historicalJoins: ChildRowJoin[] = [...children.values()]
    .filter((n) => n.historical() && !liveChildIds.has(n.childId) && !liveSessionIds.has(n.childSessionId))
    .map((n) => {
      const retained = retainedByChildId.get(n.childId);
      const chain = retained?.chain ?? ancestorChain(tree, n.childSessionId, rootSessionId);
      const evidence = n.lastWorkState() ?? UNCONFIRMED_VIEW;
      // An inactive row without a confirmed idle outcome
      // renders NO state label — never "Unconfirmed", never stale.
      const suppress = evidence.kind !== "idle";
      const retainedState = workStateLabel(childWorkStateView(evidence, n));
      return {
        childId: n.childId,
        sessionId: n.childSessionId,
        parentSessionId: chain[1] ?? rootSessionId,
        announcementOrder: retained?.lifetime ?? n.lifetime,
        title: n.displayTitle(),
        state: retainedState,
        ...(suppress ? { suppressStateLabel: true } : {}),
        ...ancestorFields(chain, (sid) => retainedChildIdFor(chain, sid), (sid) => retainedTitleFor(chain, sid)),
        unread: n.viewState().unreadMarker !== undefined,
        needsInput: false,
        ...(n.historical() ? { historical: true } : {}),
        // A retired child is an inactive member regardless
        // of its last outcome — and never carries a cancel grant.
        inactiveConfirmed: true,
        cancelPermitted: false,
      } satisfies ChildRowJoin;
    });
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
    const asks = interactions.some((c) => c.child?.childId === record.childId);
    const needsInput = record.workState.kind === "requires_action" || asks;
    // The node's RETAINED last work state is the grouping and
    // label evidence — a state-less association replay never erases it.
    const evidence = node.lastWorkState() ?? record.workState;
    const historical = node.historical();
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
      ...(asks ? { asks: true as const } : {}),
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
