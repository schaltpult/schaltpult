// Fresh-grant individual child
// cancellation — the host action entry point the cancel button (and
// any command) calls. One authorization function revalidates the full spec
// order before any send, one exactly-one send path, truthful node-local
// pending-flag semantics, and the shared settle-once routine (settle.ts) for
// the cancelled child's outstanding requests.
//
// Hiding buttons is not authorization: the authorized-status predicate
// consults the SAME revalidation chain, and the restrictedActions allowlist
// is the single source of truth for the operation itself.

import type { WorkStateView } from "./workState.js";

/** Every authorization refusal carries a reason (audit/diagnostics only —
 * never surfaced as an invented protocol outcome). */
type CancelRefusal =
  | "not-a-member" // Node membership
  | "stale-generation" // connection generation (owns-guard shape)
  | "restore-pending" // restore success (a pending restore never qualifies)
  | "capability-withdrawn" // fresh effective cancel grant
  | "confirmed-idle"; // work state: idle work has nothing to cancel

type CancelAuthorization =
  | { authorized: true }
  | { authorized: false; reason: CancelRefusal };

/** The host-side facts the authorization function revalidates, in spec
 * order. Collected by the wiring site (chatAggregate); this module stays a
 * pure decision layer — no wire, no node mutation. */
export type CancelFacts = {
  /** Node membership: the childId names a live child of this root's tree. */
  member: boolean;
  /** Generation ownership: the target generation still owns this connection. */
  ownsGeneration: boolean;
  /** Restore success: false while the node's identity restore is pending. */
  restoreCommitted: boolean;
  /** Fresh effective cancel grant read from the MATERIALIZED child state
   * at activation time — never a cached snapshot. */
  cancelCapability: boolean;
  /** Current work-state interpretation. */
  workState: WorkStateView;
  /** The child's wire session id — the session/cancel target. */
  childSessionId: string;
};

/** Work states that qualify for cancellation: potentially active
 * (running/requires_action), unconfirmed, unknown, or unrecognized — a
 * confirmed idle does not (the child may be cancelled again under a fresh
 * grant once later work is observed). */
export function isCancellableWorkState(workState: WorkStateView): boolean {
  switch (workState.kind) {
    case "running":
    case "requires_action":
    case "unconfirmed":
    case "unknown":
    case "unrecognized":
      return true;
    case "idle":
      return false;
  }
}

/** The single authorization revalidation, in
 * spec order — membership → generation → restore success → fresh effective
 * cancel capability → work state. Also the authorized-status predicate the
 * Button visibility consults (same chain, no separate logic). */
export function authorizeChildCancel(facts: CancelFacts): CancelAuthorization {
  if (!facts.member) return { authorized: false, reason: "not-a-member" };
  if (!facts.ownsGeneration) return { authorized: false, reason: "stale-generation" };
  if (!facts.restoreCommitted) return { authorized: false, reason: "restore-pending" };
  if (!facts.cancelCapability) return { authorized: false, reason: "capability-withdrawn" };
  if (!isCancellableWorkState(facts.workState)) return { authorized: false, reason: "confirmed-idle" };
  return { authorized: true };
}

/** Authorized-status predicate for the view — pure revalidation of
 * the SAME chain (hiding buttons is not authorization; this is the
 * visibility twin of the entry-point guard, never a second authority). */
export function childCancelAuthorized(facts: CancelFacts): boolean {
  return authorizeChildCancel(facts).authorized;
}

/** The outcome of one activation of the cancel entry point. */
export type CancelActivation =
  | { kind: "sent"; childSessionId: string }
  | { kind: "already-pending"; childSessionId: string }
  | { kind: "refused"; reason: CancelRefusal }
  | { kind: "send-failed"; childSessionId: string };

/** The send-path ports the wiring site provides (chatAggregate exposes only
 * this minimal seam — root-connection send + diagnostic record + flag
 * storage on the child node). */
type CancelPorts = {
  /** Exactly-one send of session/cancel for the child on the ROOT
   * connection. Returns false when the notify threw (send failure). */
  sendCancel(childSessionId: string): boolean;
  /** Node-local pending-flag storage on the child's work-state record. */
  setPending(pending: boolean): void;
  isPending(): boolean;
  /** Per-root diagnostic record (phase 19) — send failure appends a
   * host-written entry; no invented outcome, no timeline row. */
  diagnostic(message: string): void;
  /** Rejected authorization facts are re-collected at activation time —
   * `refresh()` re-reads them once more before the send decision. */
  refresh(): CancelFacts;
  /** The child's wire session id (send target). */
  childSessionId(): string;
};

/** One activation of the host cancel entry
 * point — revalidates fresh, short-circuits on the pending flag (duplicate
 * activations return the SAME pending state and send nothing — no queue, no
 * resend loop), sets the flag BEFORE the send, and clears it again on send
 * failure with a diagnostic record entry. */
export function activateChildCancel(ports: CancelPorts): CancelActivation {
  const facts = ports.refresh();
  const verdict = authorizeChildCancel(facts);
  if (!verdict.authorized) return { kind: "refused", reason: verdict.reason };
  // A stale activation on an already-pending episode is inert: same pending
  // state, zero sends (withdrawn grants make stale activations
  // inert; no resend loop can be manufactured from wire traffic).
  if (ports.isPending()) return { kind: "already-pending", childSessionId: ports.childSessionId() };
  ports.setPending(true);
  const childSessionId = ports.childSessionId();
  const sent = ports.sendCancel(childSessionId);
  if (!sent) {
    // Send failure clears the flag and appends to the per-root
    // diagnostic record — the outcome is invented nowhere.
    ports.setPending(false);
    ports.diagnostic("session/cancel for a child could not be sent — the cancel did not reach the agent");
    return { kind: "send-failed", childSessionId };
  }
  return { kind: "sent", childSessionId };
}

/** Requested ≠ confirmed — only reported idle
 * with stopReason "cancelled" confirms the outcome. A racing ordinary
 * completion keeps its actual stop reason. */
export function isConfirmedCancelled(workState: WorkStateView): boolean {
  return workState.kind === "idle" && workState.stopReason === "cancelled";
}

// --- Ancestor cancellation & tree teardown -----

/** The enumerated, EXHAUSTIVE set of paths that may mutate a child
 * interaction store (settle/dismiss/mark). An ancestor cancel is NOT a
 * member: cancelling a root or ancestor is a pure no-op beyond the ancestor
 * itself — no speculative session/cancel to any descendant, no descendant
 * state marks, no request dismissal. Every mutation call site names its path
 * via this type, so a new path is a deliberate, reviewable decision. */
export const CHILD_INTERACTION_MUTATION_PATHS = [
  "own-lifecycle", // the child's own request/complete lifecycle
  "direct-cancel-settle", // Host-sent session/cancel for this child
  "cancelled-idle-settle", // This child reported idle stopReason cancelled
  "abandoned-idle-settle", // This child was blocked on the request and went idle
  "rewind-settle", // The history that started this child was rewound
  "tree-retirement", // Generation retire/loss tears the tree down wholesale
] as const;

export type ChildInteractionMutationPath = (typeof CHILD_INTERACTION_MUTATION_PATHS)[number];
