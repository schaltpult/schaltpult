// Truthful child work-state interpretation — a PURE
// function of the validated patch stream only. No environment-derived
// transitions: silence, tool results, sibling endings and root completion can
// never produce a child transition because the only input is the patch.
// Unrecognized discriminators/stop reasons are stored verbatim, never
// normalized, inferred, or dropped.

import type { StateView } from "../protocol/subagentWire.js";
import type { Patch } from "../protocol/normalized.js";

/** Stop reasons this client can label; anything else is an unrecognized
 * outcome — idle stays confirmed, the raw reason is preserved verbatim. */
const KNOWN_STOP_REASONS = new Set([
  "end_turn",
  "error",
  "cancelled",
  "refusal",
  "max_tokens",
  "max_turn_requests",
]);

export type IdleOutcome = "normal" | "error" | "unrecognized";

export type WorkStateView =
  | { kind: "unconfirmed" }
  | { kind: "running" }
  | { kind: "requires_action" }
  | {
      kind: "idle";
      stopReason: string | null | undefined;
      outcome: IdleOutcome;
      /** An unrecognized stop reason preserved verbatim. */
      rawStopReason?: unknown;
      usage?: unknown;
    }
  | { kind: "unknown"; lastKnown?: WorkStateView }
  | { kind: "unrecognized"; raw: { kind: "state"; tag: string; payload: Record<string, unknown> } };

export const UNCONFIRMED: WorkStateView = { kind: "unconfirmed" };

/** Host-side cancel-pending overlay projection — pure read;
 * the stored WorkStateView (the agent snapshot) is never mutated. */
export type WorkStateWithCancel = WorkStateView & { cancelPending?: boolean };

/** Overlay a host cancel-pending flag onto a stored interpretation without
 * touching the stored snapshot (an overlay MAY accompany the
 * displayed state without changing the stored agent snapshot). */
export function withCancelPending(
  view: WorkStateView,
  cancelPending: boolean | undefined,
): WorkStateWithCancel {
  return cancelPending === true ? { ...view, cancelPending: true } : view;
}

export function interpretWorkState(
  current: WorkStateView | undefined,
  patch: Patch<StateView>,
): WorkStateView {
  if (patch.kind === "keep") {
    // Announcement without state never manufactures running.
    return current ?? UNCONFIRMED;
  }
  if (patch.kind === "clear") {
    // Clearing state means current work is unconfirmed — not idle/cancelled.
    return UNCONFIRMED;
  }
  const view = patch.value;
  switch (view.kind) {
    case "running":
      return { kind: "running" };
    case "requires_action":
      return { kind: "requires_action" };
    case "unknown":
      // Preserve last-known context without showing it as confirmed live.
      return { kind: "unknown", ...(lastKnownOf(current) !== undefined ? { lastKnown: lastKnownOf(current) } : {}) };
    case "unknown-discriminator":
      // Stored verbatim — never success, never failure.
      return { kind: "unrecognized", raw: { kind: "state", tag: view.tag, payload: view.payload } };
    case "idle": {
      const stopReason = view.stopReason ?? null;
      // Reported usage is retained on every confirmed-idle result,
      // not only when a known stop reason is present.
      const usage = view.usage !== undefined ? { usage: view.usage } : {};
      if (stopReason === null || stopReason === undefined) {
        return { kind: "idle", stopReason, outcome: "normal", ...usage };
      }
      if (KNOWN_STOP_REASONS.has(stopReason)) {
        return {
          kind: "idle",
          stopReason,
          outcome: stopReason === "error" ? "error" : "normal",
          ...usage,
        };
      }
      // Idle confirmed; unrecognized outcome with the reason preserved raw.
      return { kind: "idle", stopReason, outcome: "unrecognized", rawStopReason: stopReason, ...usage };
    }
  }
}

function lastKnownOf(current: WorkStateView | undefined): WorkStateView | undefined {
  if (current === undefined) return undefined;
  if (current.kind === "unknown") return current.lastKnown; // flatten — one step of context
  if (current.kind === "unconfirmed") return undefined;
  return current;
}
