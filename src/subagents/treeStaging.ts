// Child replay/staging for the subagent tree: the per-child snapshots a
// load/resume captures, the rollback on owned failure and the commit on owned
// success, plus the request-only context pinning shared by both paths.

import type { GenerationOwner } from "../chat/chatTypes.js";
import type { ReplayLog } from "../timeline/replayLog.js";
import type { Log } from "../util/log.js";
import {
  ancestorChain,
  chainsEqual,
  commitRestoration as commitRestorationState,
  rollbackTreeState,
  type TreeState,
} from "./associations.js";
import type { ChildNode, ChildSnapshot } from "./childNode.js";
import { matchesRequestOnlyOwner } from "./requestOnlyIdentity.js";
import { ownerInScope } from "../wire/interactionTypes.js";

export type ChildStaging = {
  tree: TreeState;
  /** load-mode: a replayed announcement replaces the child's region. */
  replace: boolean;
  snapshots: Map<string, ChildSnapshot>;
  created: Map<string, ChildSnapshot>;
  /** The announcement positions before the request. */
  announcedAfter: ReadonlyMap<string, string | null>;
};

export type TreeStagingPorts = {
  readonly chatId: string;
  readonly deps: { readonly log: Log };
  readonly children: Map<string, ChildNode>;
  readonly replayLogs: Map<string, ReplayLog<ChildNode>>;
  /** The root row each child was first announced after, by child id. */
  readonly announcedAfter: Map<string, string | null>;
  forgetNode(node: ChildNode): void;
  replayLogOf(childId: string): ReplayLog<ChildNode>;
  tree(): TreeState;
  setTree(next: TreeState): void;
  staging(): ChildStaging | undefined;
  setStaging(next: ChildStaging | undefined): void;
  scheduleChildChange(childId: string, opts?: { bulk?: true }): void;
  current(): GenerationOwner | undefined;
};

export type TreeStaging = {
  beginStaging(replace: boolean): void;
  endStaging(): void;
  rollbackStaging(discardReplay: boolean): void;
  pinRequestOnlyContexts(owner: GenerationOwner): void;
  commitRestoration(owner: GenerationOwner): void;
};

export function createTreeStaging(ports: TreeStagingPorts): TreeStaging {
  const { chatId, deps, children, replayLogs, announcedAfter, forgetNode, replayLogOf, scheduleChildChange } = ports;

  /** Captures every child before the load/resume request, as the restoration
   * does for the root. */
  function beginStaging(replace: boolean): void {
    ports.setStaging({ tree: ports.tree(), replace, snapshots: new Map([...children.values()].map((node) => [node.childId, node.snapshot()])), created: new Map(), announcedAfter: new Map(announcedAfter) });
    for (const childId of children.keys()) replayLogOf(childId).begin();
  }
  function endStaging(): void {
    ports.setStaging(undefined);
    for (const log of replayLogs.values()) log.end();
  }
  /** Owned-failure rollback — each staged child returns to
   * its pre-RPC snapshot; window frames with fresh messageIds (live content)
   * re-apply, replayed historical chunks never re-append onto retained
   * content. The pinned request-only context survives. */
  function rollbackStaging(discardReplay: boolean): void {
    const staging = ports.staging();
    ports.setStaging(undefined);
    if (staging === undefined) return;
    // The old rows come back, and the positions name rows.
    if (staging.replace) for (const [childId, rowId] of staging.announcedAfter) announcedAfter.set(childId, rowId);
    /** Children that got messages the restore did not replay. */
    const continued: string[] = [];
    for (const [childId, pre] of [...staging.snapshots, ...staging.created]) {
      const node = children.get(childId);
      if (node === undefined) continue;
      if (!staging.replace) {
        node.markHistorical();
        continue;
      }
      const pinned = node.requestOnly();
      node.restoreSnapshot(pre);
      if (pinned !== undefined) node.setRequestOnly(pinned);
      const fresh = replayLogOf(childId).rollback(discardReplay);
      for (const frame of fresh) frame.apply(node);
      if (fresh.length > 0) continued.push(node.childSessionId);
    }
    const stagedTree = ports.tree();
    const { tree: rolledBackTree, historicalChildIds } = rollbackTreeState({
      stagingTree: staging.tree,
      stagedTree,
      replace: staging.replace,
      continued,
      requestOnlyChains: [...children.values()].flatMap((node) => {
        const requestOnly = node.requestOnly();
        return requestOnly === undefined ? [] : [requestOnly.ancestorChain];
      }),
    });
    for (const childId of historicalChildIds) children.get(childId)?.markHistorical();
    ports.setTree(rolledBackTree);
    const owner = ports.current();
    if (owner !== undefined) {
      for (const [sid, node] of owner.router.announced()) {
        if (!ports.tree().children.has(sid)) {
          owner.router.unregisterAnnouncement(sid);
          if (!staging.snapshots.has(node.childId)) forgetNode(node);
        }
      }
    }
    // H-01: the rollback mutated node state — schedule every staged child so
    // the webview re-posts the rolled-back view instead of stale frames.
    // A rollback is a structural re-present (view + snapshot).
    for (const childId of [...staging.snapshots.keys(), ...staging.created.keys()]) {
      scheduleChildChange(childId, { bulk: true });
    }
  }
  /** A live child-scoped request on a failed/
   * cancelled restore's still-usable transport pins a request-only context —
   * unconfirmed activity, no mutation grants; settles exactly once through
   * the retirement path; reconciled only by original generation + chain. */
  function pinRequestOnlyContexts(owner: GenerationOwner): void {
    if (owner.sessionId === undefined) return;
    for (const card of owner.interactions) {
      if (card.child === undefined) continue;
      const node = children.get(card.child.childId);
      if (node === undefined || card.child.rootSessionId !== owner.sessionId) continue;
      const existing = node.requestOnly();
      if (existing !== undefined && (existing.generation !== owner.identity.generation || existing.rootSessionId !== owner.sessionId)) continue;
      node.setRequestOnly({
        generation: owner.identity.generation,
        rootSessionId: owner.sessionId,
        ancestorChain: existing?.ancestorChain ?? ancestorChain(ports.tree(), node.childSessionId, owner.sessionId),
        requestIds: owner.interactions.filter((pending) => ownerInScope(pending, card.child!.childId) && pending.child?.rootSessionId === owner.sessionId).map((pending) => pending.wireRequestId ?? pending.requestId),
      });
    }
  }
  /** Commit the staged restoration on owned success —
   * every pending candidate's identity commits and its node goes current. */
  function commitRestoration(owner: GenerationOwner): void {
    // Reconcile pinned request-only contexts ONLY by
    // original generation + retained-chain equality (chainsEqual) — never
    // childId coincidence or focus.
    if (owner.sessionId !== undefined) {
      for (const node of children.values()) {
        const requestOnly = node.requestOnly();
        if (requestOnly === undefined) continue;
        if (!matchesRequestOnlyOwner(requestOnly, owner.identity.generation, owner.sessionId)) continue;
        if (chainsEqual(ancestorChain(ports.tree(), node.childSessionId, owner.sessionId), requestOnly.ancestorChain)) {
          node.clearRequestOnly();
        }
      }
    }
    endStaging(); // owned success: the staging never rolls back
    // No early return for an empty record table: committing an empty set is
    // a no-op, and an early return here would couple the pin reconcile above
    // to an unrelated condition (a pinned request-only context can coexist
    // with an empty table after a failed restore).
    const committedIds: string[] = [];
    ports.setTree(commitRestorationState(ports.tree()));
    for (const record of ports.tree().children.values()) {
      // A current state report outside the restore window clears `restored`;
      // its node is current too, not a skipped replay-only candidate.
      if (record.restored !== "committed" && record.restored !== undefined) continue;
      const node = children.get(record.childId);
      if (node !== undefined && node.historical()) {
        node.markCurrent();
        committedIds.push(record.childId);
      }
    }
    if (committedIds.length > 0) {
      deps.log.debug(`[chat=${chatId}] chatAggregate: committed ${committedIds.length} restored child candidate(s)`);
      // The staging commit is a structural re-present.
      for (const id of committedIds) scheduleChildChange(id, { bulk: true });
    }
  }

  return { beginStaging, endStaging, rollbackStaging, pinRequestOnlyContexts, commitRestoration };
}
