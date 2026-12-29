// Child cancellation and settlement for the subagent tree: facts join, the
// settle-once card path, the authorized cancel activation and the pending-flag
// clearing at the authoritative idle/retire points.

import type { GenerationOwner } from "../chat/chatTypes.js";
import type { PendingInteraction } from "../wire/interactionTypes.js";
import { ownerInScope } from "../wire/interactionTypes.js";
import {
  activateChildCancel,
  type ChildInteractionMutationPath,
  type CancelActivation,
  type CancelFacts,
} from "./cancellation.js";
import { settleChildRequests, type SettleCard } from "./settle.js";
import { isChildPermittedOperation } from "./restrictedActions.js";
import { UNCONFIRMED as UNCONFIRMED_VIEW } from "./workState.js";
import type { ChildNode } from "./childNode.js";
import { bumpDiagnostic, type TreeState } from "./associations.js";
import type { Log } from "../util/log.js";

export type TreeCancellationPorts = {
  readonly children: Map<string, ChildNode>;
  tree(): TreeState;
  setTree(next: TreeState): void;
  readonly deps: { readonly log: Log };
  current(): GenerationOwner | undefined;
  isOwned(owner: GenerationOwner): boolean;
  cancelCard(owner: GenerationOwner, card: PendingInteraction): void;
  scheduleChildChange(childId: string, opts?: { bulk?: true }): void;
};

export type TreeCancellation = {
  childCancelCapability(childSessionId: string): boolean;
  childFactsFor(childId: string): { facts?: CancelFacts; node?: ChildNode };
  settleChildCard(owner: GenerationOwner, card: SettleCard, via: ChildInteractionMutationPath, authoritative?: boolean): void;
  cancelChildWork(childId: string): CancelActivation;
  settleCancelledChild(owner: GenerationOwner, childId: string, via: ChildInteractionMutationPath, authoritative?: boolean): void;
  clearChildPendingFlags(sessionIds: Iterable<string>): void;
};

export function createTreeCancellation(ports: TreeCancellationPorts): TreeCancellation {
  const { children, deps, isOwned, scheduleChildChange } = ports;

  /** Fresh cancel-capability read from the MATERIALIZED child state
   * — the live association record, never
   * a cached snapshot. POLICY: a plain object is the grant;
   * an omitted or null `cancel` is a non-grant, never a grant. */
  function childCancelCapability(childSessionId: string): boolean {
    const record = ports.tree().children.get(childSessionId);
    if (record === undefined) return false;
    const cancel = record.capabilities?.cancel;
    return typeof cancel === "object" && cancel !== null;
  }
  function childFactsFor(childId: string): { facts?: CancelFacts; node?: ChildNode } {
    const node = children.get(childId);
    if (node === undefined) return {};
    const record = ports.tree().children.get(node.childSessionId);
    return {
      node,
      facts: {
        member: node !== undefined,
        ownsGeneration: isOwned(ports.current()!) && ports.current()!.router.isAnnounced(node.childSessionId),
        restoreCommitted: record?.restored !== "pending",
        cancelCapability: childCancelCapability(node.childSessionId),
        workState: record?.workState ?? UNCONFIRMED_VIEW,
        childSessionId: node.childSessionId,
      },
    };
  }
  /** Settle one
   * projected child card through the owning generation's tracker + freeze
   * machinery — the ONE shared settle path; inert for an already-settled
   * card. `via` names the enumerated mutation path (cancellation.ts) — an
   * ancestor cancel never appears here. */
  function settleChildCard(
    owner: GenerationOwner,
    card: SettleCard,
    via: ChildInteractionMutationPath,
    authoritative = false,
  ): void {
    // `authoritative` marks the retirement path: retire() itself is the
    // authority even when `disposed` already flipped (teardown sets it before
    // retiring) — the settle still runs while the tracker is alive.
    if (!authoritative && !isOwned(owner)) return;
    deps.log.debug(`[chat=${owner.identity.chatId}] settle child card ${card.interactionId} via ${via}`);
    const pending = owner.interactions.find(
      (c) => c.interactionId === card.interactionId && ownerInScope(c, card.childId),
    );
    if (pending === undefined) return; // already settled — inert (exactly once)
    ports.cancelCard(owner, pending);
  }
  function cancelChildWork(childId: string): CancelActivation {
    const owner = ports.current();
    if (!owner || !isOwned(owner)) return { kind: "refused", reason: "stale-generation" };
    const { node, facts } = childFactsFor(childId);
    if (node === undefined || facts === undefined) return { kind: "refused", reason: "not-a-member" };
    // Single-source-of-truth operation check (restrictedActions) — the entry
    // point shares the allowlist the intent validator enforces.
    if (!isChildPermittedOperation("child/cancel-work")) return { kind: "refused", reason: "capability-withdrawn" };
    const activation = activateChildCancel({
      refresh: () => childFactsFor(childId).facts ?? facts,
      childSessionId: () => node.childSessionId,
      isPending: () => node.cancelPending(),
      setPending: (pending) => node.setCancelPending(pending),
      diagnostic: (message) => bumpDiagnostic(ports.tree(), "protocol-error", message),
      // Exactly-one session/cancel on the ROOT connection (child sessionId).
      sendCancel: (childSessionId) => {
        if (!owner.connection) return false;
        try {
          const sent = owner.connection.peer.cancel(childSessionId);
          // Review fix: notify() is async on the SDK transport — an
          // async rejection must mirror the sync-failure recovery:
          // clear the pending flag and record a diagnostic, never leave the
          // flag permanently armed on a dead connection.
          sent.catch(() => {
            if (!isOwned(owner)) return;
            node.setCancelPending(false);
            // The failure clear is a strip fact — patch it.
            scheduleChildChange(childId);
            bumpDiagnostic(
              ports.tree(),
              "protocol-error",
              "session/cancel for a child could not be sent — the cancel did not reach the agent",
            );
          });
          return true;
        } catch {
          return false;
        }
      },
    });
    if (activation.kind === "sent") {
      // The armed pending flag is a strip fact (the
      // Cancelling… overlay) — patch it instead of re-presenting the view.
      scheduleChildChange(childId);
      // Direct cancellation settles the child's outstanding
      // requests through the shared settle-once routine (exactly once,
      // scoped to this child).
      settleCancelledChild(owner, childId, "direct-cancel-settle");
    }
    return activation;
  }
  /** Direct child cancellation settles the child's outstanding
   * requests through the shared settle-once routine. */
  function settleCancelledChild(owner: GenerationOwner, childId: string, via: ChildInteractionMutationPath, authoritative = false): void {
    if (!owner || (!authoritative && !isOwned(owner))) return;
    settleChildRequests({
      childCards: (targetChildId) => owner.interactions
        .filter((c): c is Extract<PendingInteraction, { kind: "permission" | "elicitation" }> => ownerInScope(c, targetChildId))
        .map((c) => ({ interactionId: c.interactionId, kind: c.kind, childId: targetChildId })),
      settleCard: (card) => settleChildCard(owner, card, via, authoritative),
    }, { childId, childSessionId: children.get(childId)?.childSessionId ?? "" });
  }
  /** Pending-flag clearing at the authoritative points —
   * idle snapshot (any stop reason, via handleSubagentAnnouncement) and
   * generation retire/loss (retire()). */
  function clearChildPendingFlags(sessionIds: Iterable<string>): void {
    for (const sid of sessionIds) {
      const node = children.get(ports.tree().children.get(sid)?.childId ?? "");
      if (node === undefined || !node.cancelPending()) continue;
      node.setCancelPending(false);
      // The authoritative idle clears a displayed strip fact.
      scheduleChildChange(node.childId);
    }
  }

  return {
    childCancelCapability,
    childFactsFor,
    settleChildCard,
    cancelChildWork,
    settleCancelledChild,
    clearChildPendingFlags,
  };
}
