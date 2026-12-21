// Turn machine as a pure discriminated union (no state
// libraries). The turn settles through ONE path: the foreground `idle`
// state. v1 delivers it as the prompt response (`promptResponse` is sugar
// for `foregroundState idle`); v2 delivers it as a `state_update`
// notification. A Stop moves to `cancelRequested` and sends `session/cancel`
// at most once per turn; UI state is derived from the settle, never from the
// cancel send action. Foreground snapshots are aggregate states, so repeats
// are idempotent (no second notice, no extra work).

import type { TurnState } from "../domain/turn.js";

export type TurnEvent =
  | { type: "promptSent" }
  | { type: "requestPending" }
  | { type: "requestResolved" }
  | { type: "toolUpdate" }
  | { type: "stopRequested" }
  | { type: "processExited" }
  /** v2 `state_update`; `idle` is the settle path for both versions. */
  | { type: "foregroundState"; state: string; stopReason?: string; error?: unknown }
  | { type: "promptResponse"; stopReason?: string };

export type TurnEffects = {
  /** Send `session/cancel` — true at most once per turn. */
  sendCancel: boolean;
  /** Protocol SHOULD: mark unfinished tool calls `cancel requested` preemptively. */
  markToolsCancelRequested: boolean;
  /** The settling prompt response closed a cancellation. */
  turnCancelled: boolean;
  /** Whether the event was applied to this state. */
  accepted: boolean;
};

const noEffects: TurnEffects = {
  sendCancel: false,
  markToolsCancelRequested: false,
  turnCancelled: false,
  accepted: false,
};

function pendingOf(state: TurnState): number {
  return state.phase === "waiting" || state.phase === "cancelRequested" ? state.pending : 0;
}

/** Pure transition: returns the next state plus the effects the host must apply. */
export function turnEvent(state: TurnState, event: TurnEvent): { state: TurnState; effects: TurnEffects } {
  switch (event.type) {
    case "processExited":
      return { state: { phase: "idle" }, effects: { ...noEffects, accepted: true } };

    case "promptSent":
      return state.phase === "idle"
        ? { state: { phase: "running" }, effects: { ...noEffects, accepted: true } }
        : { state, effects: noEffects };

    case "requestPending": {
      if (state.phase !== "running" && state.phase !== "waiting" && state.phase !== "cancelRequested") {
        return { state, effects: noEffects };
      }
      // Recorded but never treated as end-of-turn, even after cancel.
      return {
        state: state.phase === "running" ? { phase: "waiting", pending: 1 } : { ...state, pending: pendingOf(state) + 1 },
        effects: { ...noEffects, accepted: true },
      };
    }

    case "requestResolved": {
      if (state.phase !== "waiting" && state.phase !== "cancelRequested") {
        return { state, effects: noEffects };
      }
      const pending = pendingOf(state) - 1;
      if (state.phase === "cancelRequested" || pending > 0) {
        return { state: { phase: state.phase, pending: Math.max(pending, 0) }, effects: { ...noEffects, accepted: true } };
      }
      return { state: { phase: "running" }, effects: { ...noEffects, accepted: true } };
    }

    case "toolUpdate":
      // Protocol allows tool updates after session/cancel; record them.
      return state.phase === "running" || state.phase === "waiting" || state.phase === "cancelRequested"
        ? { state, effects: { ...noEffects, accepted: true } }
        : { state, effects: noEffects };

    case "stopRequested": {
      if (state.phase === "running" || state.phase === "waiting") {
        return {
          state: { phase: "cancelRequested", pending: pendingOf(state) },
          effects: { sendCancel: true, markToolsCancelRequested: true, turnCancelled: false, accepted: true },
        };
      }
      // Duplicate Stop: transition nowhere, no second cancel.
      return { state, effects: noEffects };
    }

    // v1: the prompt response is the settle signal and maps onto the same
    // foreground transition (one settle path, not two).
    case "promptResponse":
      return turnEvent(state, {
        type: "foregroundState",
        state: "idle",
        ...(event.stopReason !== undefined ? { stopReason: event.stopReason } : {}),
      });

    case "foregroundState": {
      if (event.state === "idle") {
        // Repeat snapshot: no second settle, no second notice.
        if (state.phase === "idle") return { state, effects: noEffects };
        const turnCancelled = event.stopReason === "cancelled";
        return { state: { phase: "idle" }, effects: { ...noEffects, turnCancelled, accepted: true } };
      }
      if (event.state === "requires_action") {
        // Blocked on user action. The aggregate's request tracker keeps the
        // real pending count; this only names the phase.
        if (state.phase === "waiting" || state.phase === "cancelRequested") {
          return { state, effects: noEffects };
        }
        return { state: { phase: "waiting", pending: 0 }, effects: { ...noEffects, accepted: true } };
      }
      if (event.state === "running") {
        if (state.phase === "running") return { state, effects: noEffects };
        // A user-requested cancel is never undone by a progress snapshot.
        if (state.phase === "cancelRequested") return { state, effects: noEffects };
        return { state: { phase: "running" }, effects: { ...noEffects, accepted: true } };
      }
      // Open enum (v2): an unknown state is not a transition.
      return { state, effects: noEffects };
    }
  }
}
