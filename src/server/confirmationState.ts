// 8C: the per-connection confirmations as pure state. No I/O, timers or
// dependencies: every transition returns the next value (the same reference
// when the event does not apply).
//
// Recovery confirmations are TWO independent slots of one shared
// `PendingConfirmation` type, never one collapsed slot. Evidence from the old
// code: `pendingNewSessionChatId` was only cleared by its own confirm/cancel
// (and by a refused confirm), `resyncPendingChatId` only by a presentation or
// the next state fact; neither clear touched the other variable. They can both
// be pending at once:
//   - a new-session confirmation stays armed across a chat switch while the
//     newly focused chat enters restoration-required (different chats), and
//   - the same chat can hold both: arming needs a failed-open binding, and a
//     later reconnect moves that chat to restoration-required, arming the
//     resync without consuming the new-session arm.
//
// The removal machine is none | planned(pending) | removing(pending?). The old
// `removalInFlight` boolean was NOT tied to a present plan: a cancel (or a
// refused replan) cleared `pendingRemoval` while the write stayed in flight,
// and a successful plan could arm a new pending plan while the write stayed in
// flight. `removing` therefore keeps the plan optional; "in flight without a
// phase" is unrepresentable.

import type { AgentRemovalScope } from "./authority/types.js";
import type { ConsentLaunchTuple } from "../storage/consentIdentity.js";

/**
 * The removal plan a user confirms. Only the target entry's
 * revision and the current affected project/chat set are stated — never a
 * count computed from the agent name alone.
 */
export type AgentRemovalPlan = {
  name: string;
  scope: AgentRemovalScope;
  /** Present only for a project-scope (override) removal. */
  projectId?: string;
  entryRevision: string;
  /** Content revision of the resolving management snapshot. */
  revision: string;
  /** Sorted project ids, each with sorted live chat ids. */
  affected: Array<{ projectId: string; chatIds: string[] }>;
  /** The layer that becomes effective after the removal. */
  reveals: "global" | "none";
};

export type PendingRemoval = {
  plan: AgentRemovalPlan;
  /** The removed layer's exact tuple, env included. */
  tuple: ConsentLaunchTuple;
};

// ---------------------------------------------------------------------------
// Recovery confirmations.
// ---------------------------------------------------------------------------
export type PendingConfirmationKind = "new-session" | "resync";

export type PendingConfirmation<Kind extends PendingConfirmationKind> = {
  readonly kind: Kind;
  readonly chatId: string;
};

export type RecoveryConfirmations = {
  /** recovery/new-session armed a fresh-context decision for this chat. */
  readonly newSession: PendingConfirmation<"new-session"> | undefined;
  /** The focused chat entered restoration-required; the next settle re-presents it. */
  readonly resync: PendingConfirmation<"resync"> | undefined;
};

const NO_RECOVERY_CONFIRMATIONS: RecoveryConfirmations = { newSession: undefined, resync: undefined };

export function noRecoveryConfirmations(): RecoveryConfirmations {
  return NO_RECOVERY_CONFIRMATIONS;
}

export function newSessionChatIdOf(confirmations: RecoveryConfirmations): string | undefined {
  return confirmations.newSession?.chatId;
}

export function resyncChatIdOf(confirmations: RecoveryConfirmations): string | undefined {
  return confirmations.resync?.chatId;
}

/** recovery/new-session: arm (or re-arm) the fresh-context decision. */
export function armNewSession(confirmations: RecoveryConfirmations, chatId: string): RecoveryConfirmations {
  if (confirmations.newSession?.chatId === chatId) return confirmations;
  return { ...confirmations, newSession: { kind: "new-session", chatId } };
}

/** A confirm, a cancel or a refused confirm consumed the decision. */
export function clearNewSession(confirmations: RecoveryConfirmations): RecoveryConfirmations {
  return confirmations.newSession === undefined ? confirmations : { ...confirmations, newSession: undefined };
}

/** The focused chat entered restoration-required. */
export function armResync(confirmations: RecoveryConfirmations, chatId: string): RecoveryConfirmations {
  if (confirmations.resync?.chatId === chatId) return confirmations;
  return { ...confirmations, resync: { kind: "resync", chatId } };
}

/** A presentation or the settling state fact consumed the resync marker. */
export function clearResync(confirmations: RecoveryConfirmations): RecoveryConfirmations {
  return confirmations.resync === undefined ? confirmations : { ...confirmations, resync: undefined };
}

// ---------------------------------------------------------------------------
// Removal plan and in-flight write.
// ---------------------------------------------------------------------------
export type RemovalState =
  | { readonly phase: "none" }
  | { readonly phase: "planned"; readonly pending: PendingRemoval }
  /** The write is running. A cancel or a refused replan clears the plan; a
   * fresh plan may be armed while the write stays in flight. */
  | { readonly phase: "removing"; readonly pending: PendingRemoval | undefined };

const NO_REMOVAL: RemovalState = { phase: "none" };

export function noRemoval(): RemovalState {
  return NO_REMOVAL;
}

/** A computed plan (configuration/agent-remove-plan) replaces any pending one
 * without deciding the in-flight write. */
export function armRemovalPlan(state: RemovalState, pending: PendingRemoval): RemovalState {
  return state.phase === "removing"
    ? { phase: "removing", pending }
    : { phase: "planned", pending };
}

/** A refused/cancelled plan is consumed; an in-flight write keeps running. */
export function clearRemovalPlan(state: RemovalState): RemovalState {
  switch (state.phase) {
    case "none": return state;
    case "planned": return NO_REMOVAL;
    case "removing": return state.pending === undefined ? state : { phase: "removing", pending: undefined };
  }
}

/** The exact plan a remove-confirm may start: planned, same agent, idle. */
export function confirmableRemoval(state: RemovalState, name: string): PendingRemoval | undefined {
  return state.phase === "planned" && state.pending.plan.name === name ? state.pending : undefined;
}

/** The confirm passed its guard; the old `removalInFlight = true`. */
export function beginRemoval(state: RemovalState): RemovalState {
  return state.phase === "planned" ? { phase: "removing", pending: state.pending } : state;
}

/**
 * The confirm's `finally`. A renewed plan (keepPending) stays armed; every
 * other outcome is consumed. The other `keepPending` inputs are unreachable —
 * only the renewal branch sets it, and that branch leaves `removing` with the
 * fresh plan — but the transition stays total: `none` and `removing` without a
 * plan name the same absent state the old cleared variable did.
 */
export function finishRemoval(state: RemovalState, keepPending: boolean): RemovalState {
  if (!keepPending) return NO_REMOVAL;
  switch (state.phase) {
    case "none": return NO_REMOVAL;
    case "planned": return state;
    case "removing": return state.pending === undefined ? NO_REMOVAL : { phase: "planned", pending: state.pending };
  }
}
