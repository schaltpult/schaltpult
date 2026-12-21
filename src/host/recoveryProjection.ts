// One pure projector over the chat session binding. The
// native panel, the standalone authority and the agent overview read the same
// recovery truth from here — no second store, cache, timer or fallback kind.
// "none" is the explicit absent state; auth-required belongs to the shipped
// sign-in card and is never a recovery kind.

import type { SessionBinding } from "../connection/sessionBinding.js";
import type { RecoveryGate, RecoveryKind } from "../wire/protocol.js";

/** The chat's recovery truth from its current binding. Total over the binding
 * union — a new state or failed-open reason is a type error until mapped. */
export function recoveryKindOf(binding: SessionBinding | undefined): RecoveryKind {
  if (binding === undefined) return "none";
  switch (binding.state) {
    case "failed-open": {
      switch (binding.reason) {
        case "unsupported":
          return "unsupported";
        case "gone":
          return "gone";
        case "error":
        case "cancelled":
          // Retryable; the intent distinguishes a failed historical open from
          // a failed reconnect restoration.
          return binding.intent.kind === "reconnect-restore" ? "restore-failed" : "open-failed";
        default: {
          const unreachable: never = binding.reason;
          return unreachable;
        }
      }
    }
    case "provisional":
    case "established":
    case "opening-existing":
    case "restoration-required":
    case "auth-required":
      return "none";
    default: {
      const unreachable: never = binding;
      return unreachable;
    }
  }
}

/** The browser-safe gate for the named chat; undefined for the absent state.
 * The view/focus gate stays with the panel caller. */
export function recoveryGate(binding: SessionBinding | undefined, chatId: string): RecoveryGate | undefined {
  const kind = recoveryKindOf(binding);
  if (kind === "none") return undefined;
  return {
    chatId,
    retryable: kind === "open-failed" || kind === "restore-failed",
    offersNewSession: true,
  };
}
