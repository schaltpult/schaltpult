// Pure child-row join out of createSubagentTree (DOM-2). Formats the live
// tree + node map into the per-child join inputs `projectSubagentTree` turns
// into rows; no closure state, no mutation.

import type { ChildRowJoin } from "../agentOverview/treeProjection.js";
import { ownerInScope, type PendingInteraction } from "../wire/interactionTypes.js";
import { type TreeState, ancestorChain, chainsEqual } from "./associations.js";
import { childWorkStateView, type ChildNode } from "./childNode.js";
import { childCancelAuthorized, type CancelFacts } from "./cancellation.js";
import { UNCONFIRMED as UNCONFIRMED_VIEW, type WorkStateView } from "./workState.js";
import { workStateLabel } from "./workStateLabels.js";

/**
 * Work-state ownership invariant: the node's retained `lastWorkState()` is the
 * single owner of a child's grouping/label evidence; `ChildRecord.workState` is
 * the association snapshot used only while no node exists. Every write path
 * keeps the node in sync, and restoreSnapshot deliberately leaves the node's
 * retained value intact.
 */
export function retainedWorkStateOf(
  record: { readonly workState: WorkStateView } | undefined,
  node?: Pick<ChildNode, "lastWorkState">,
): WorkStateView {
  return node?.lastWorkState() ?? record?.workState ?? UNCONFIRMED_VIEW;
}

/** The one inactive-membership predicate: a confirmed idle outcome with no
 * pending cancel and no unresolved input, OR a historical/restored branch. */
export function inactiveConfirmedOf(input: {
  readonly evidence: WorkStateView;
  readonly cancelPending: boolean;
  readonly needsInput: boolean;
  readonly historical: boolean;
  readonly restored: boolean;
}): boolean {
  return (input.evidence.kind === "idle" && !input.cancelPending && !input.needsInput) ||
    input.historical ||
    input.restored;
}

type ChildRowJoinsInput = {
  tree: TreeState;
  children: ReadonlyMap<string, ChildNode>;
  rootSessionId: string;
  interactions: readonly PendingInteraction[];
  factsFor(childId: string): CancelFacts | undefined;
};

type AncestorFields = { depth: number; ancestorTitles: string[]; ancestorIds: string[] };
type AncestorResolution = { childId?: string; title?: string };

export function buildChildRowJoins({ tree, children, rootSessionId, interactions, factsFor }: ChildRowJoinsInput): ChildRowJoin[] {
  const titleBySessionId = new Map<string, string>();
  const titleByChildId = new Map<string, string>();
  for (const node of children.values()) {
    const title = node.displayTitle();
    titleBySessionId.set(node.childSessionId, title);
    titleByChildId.set(node.childId, title);
  }
  const liveChildIdBySessionId = new Map<string, string>();
  for (const [sessionId, record] of tree.children) liveChildIdBySessionId.set(sessionId, record.childId);

  /** depth + ancestor titles/ids computed once per ancestor in chain order. */
  const ancestorFields = (chain: string[], resolveOf: (sessionId: string) => AncestorResolution): AncestorFields => {
    const ancestors = chain.slice(1, -1);
    const ancestorTitles: string[] = [];
    const ancestorIds: string[] = [];
    for (const sid of ancestors) {
      const resolved = resolveOf(sid);
      ancestorTitles.push(resolved.title ?? "");
      ancestorIds.push(resolved.childId ?? "");
    }
    return { depth: chain.length - 1, ancestorTitles, ancestorIds };
  };
  const liveAncestorOf = (sessionId: string): AncestorResolution => ({
    childId: liveChildIdBySessionId.get(sessionId),
    title: titleBySessionId.get(sessionId),
  });

  const retainedByChildId = new Map(tree.retained.map((r) => [r.childId, r]));
  const retainedBySessionId = new Map<string, typeof tree.retained>();
  for (const entry of tree.retained) {
    const sessionId = entry.chain[0];
    if (sessionId === undefined) continue;
    const list = retainedBySessionId.get(sessionId);
    if (list === undefined) retainedBySessionId.set(sessionId, [entry]);
    else list.push(entry);
  }
  const retainedEntryFor = (chain: string[], sessionId: string): (typeof tree.retained)[number] | undefined => {
    const candidates = retainedBySessionId.get(sessionId);
    if (candidates === undefined) return undefined;
    const index = chain.indexOf(sessionId);
    if (index >= 0) {
      const suffix = chain.slice(index);
      const exact = candidates.find((r) => chainsEqual(r.chain, suffix));
      if (exact !== undefined) return exact;
    }
    return candidates[0];
  };
  /** Per-chain, per-session memoized resolution for historical ancestors. */
  const historicalAncestorResolver = (chain: string[]): (sessionId: string) => AncestorResolution => {
    const memo = new Map<string, AncestorResolution>();
    return (sessionId) => {
      const known = memo.get(sessionId);
      if (known !== undefined) return known;
      const entry = retainedEntryFor(chain, sessionId);
      const childId = liveChildIdBySessionId.get(sessionId) ?? entry?.childId;
      const title = (childId === undefined ? undefined : titleByChildId.get(childId)) ?? entry?.title;
      const resolved: AncestorResolution = { childId, title };
      memo.set(sessionId, resolved);
      return resolved;
    };
  };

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
      const evidence = retainedWorkStateOf(undefined, n);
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
        ...ancestorFields(chain, historicalAncestorResolver(chain)),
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
        ...ancestorFields(chain, liveAncestorOf),
        unread: false,
        needsInput: false,
        cancelPermitted: false,
        nodeAbsent: true,
      }];
    }
    const asks = interactions.some((c) => ownerInScope(c, record.childId));
    // The node's RETAINED last work state is the grouping and
    // label evidence — a state-less association replay never erases it.
    const evidence = retainedWorkStateOf(record, node);
    // needsInput reads the association snapshot, never the retained label evidence.
    const needsInput = record.workState.kind === "requires_action" || asks;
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
      ...ancestorFields(chain, liveAncestorOf),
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
      inactiveConfirmed: inactiveConfirmedOf({
        evidence,
        cancelPending: node.cancelPending(),
        needsInput,
        historical,
        restored: record.restored !== undefined,
      }),
      cancelPermitted: facts !== undefined && childCancelAuthorized(facts),
    }];
  });
  return [...joins, ...historicalJoins];
}
