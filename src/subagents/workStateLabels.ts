// The host-side work-state label
// vocabulary — a PURE mapping of a WorkStateWithCancel (obtained ONLY via
// childWorkStateView) onto the precomputed UI-SPEC Copywriting strings.
// Host-side only: never imported by the webview bundle, never stored — the
// label lands on the wire as a precomputed string (21-UI-SPEC Contract).

import type { WorkStateWithCancel } from "./workState.js";
import { COMMAND_COPY, SHARED_TERMS } from "../presentation/commandCopy.js";
import { getOwnValue } from "../storage/dictionary.js";

/** The precomputed label view a row carries: the literal label string, a
 * separate error flag the CSS keys on (never a string heuristic), and a
 * stable work-state tag. */
export type WorkStateLabelView = {
  label: string;
  error: boolean;
  tag: string;
};

/** Long-text: a raw unrecognized stop reason is kept verbatim but bounded. */
const RAW_OUTCOME_LIMIT = 60;

/** Host-computed outcome text for KNOWN_STOP_REASONS (singular, fixed). */
const KNOWN_OUTCOME_TEXT: Record<string, string> = {
  end_turn: "finished",
  error: "error",
  cancelled: "cancelled",
  refusal: "refused",
  max_tokens: "max tokens",
  max_turn_requests: "turn limit reached",
};

export function workStateLabel(view: WorkStateWithCancel): WorkStateLabelView {
  // Overlay first: cancel-pending is host state, not a loading guess.
  if (view.cancelPending === true) return { label: COMMAND_COPY["child.stop"].progress, error: false, tag: "cancelling" };
  switch (view.kind) {
    case "running":
      return { label: SHARED_TERMS.runningWork, error: false, tag: "running" };
    case "requires_action":
      return { label: SHARED_TERMS.needsInput, error: false, tag: "needs-input" };
    case "unconfirmed":
      return { label: "Unconfirmed", error: false, tag: "unconfirmed" };
    case "unknown":
      return { label: "Unknown", error: false, tag: "unknown" };
    case "unrecognized":
      // The raw discriminator NEVER renders — the literal label only.
      return { label: "Unrecognized", error: false, tag: "unrecognized" };
    case "idle": {
      const error = view.outcome === "error";
      return { label: `Idle · ${idleOutcomeText(view)}`, error, tag: "idle" };
    }
  }
}

/** Idle outcome text: KNOWN_STOP_REASONS map to fixed host copy; a null
 * reason is a confirmed ordinary finish; anything else stays raw (never inferred as success or failure) and bounded. */
function idleOutcomeText(view: Extract<WorkStateWithCancel, { kind: "idle" }>): string {
  const reason = view.stopReason;
  if (reason === null || reason === undefined) return KNOWN_OUTCOME_TEXT.end_turn;
  const known = getOwnValue(KNOWN_OUTCOME_TEXT, reason);
  if (known !== undefined) return known;
  return String(reason).slice(0, RAW_OUTCOME_LIMIT);
}
