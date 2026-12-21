// The composer's visible state line as a PURE projection of
// host-pushed facts. No DOM, no host imports, no clock/timer input: every
// string is a locked UI-SPEC constant and the first matching fact wins.

type ComposerReasonTone = "default" | "warn";

export interface ComposerReason {
  text: string;
  tone: ComposerReasonTone;
  /** The line is a control: "reveal-request" scrolls to the open request card. */
  action?: "reveal-request";
}

export const COMPOSER_REASON_NEEDS_ANSWER = "Needs your answer above";
export const COMPOSER_REASON_CANCELLING = "Cancelling…";
export const COMPOSER_REASON_RECOVERY = "Context unavailable; choose recovery above";
export const COMPOSER_REASON_WAITING_READY = "Waiting for the agent to become ready…";

/** Structural subset of ComposerState — the only facts the line may read. */
export interface ComposerReasonState {
  turnPhase: string;
  cancelling: boolean;
  recoveryBlocked: boolean;
  sessionReady: boolean;
  crashSeen: boolean;
  loadOverlayUp: boolean;
  owner: "active-chat" | "replacement-selection";
}

/** The becoming-ready gate, shared with the composer's disabled
 * rules so the state line and the disabled-Send title cannot disagree. */
export function isAwaitingReady(
  s: Pick<ComposerReasonState, "sessionReady" | "crashSeen" | "loadOverlayUp">,
): boolean {
  return !s.sessionReady && !s.crashSeen && !s.loadOverlayUp;
}

/** Pure state → line projection. Precedence: recovery, then cancelling,
 * then needs-answer, then becoming-ready; else null (hidden). A plain running
 * turn has no line — the chat head's state chip already names it. */
export function composerReason(s: ComposerReasonState): ComposerReason | null {
  if (s.owner !== "active-chat") return null;
  if (s.recoveryBlocked) return { text: COMPOSER_REASON_RECOVERY, tone: "warn" };
  if (s.cancelling || s.turnPhase === "cancelRequested") {
    return { text: COMPOSER_REASON_CANCELLING, tone: "default" };
  }
  if (s.turnPhase === "waiting") return { text: COMPOSER_REASON_NEEDS_ANSWER, tone: "default", action: "reveal-request" };
  if (isAwaitingReady(s)) return { text: COMPOSER_REASON_WAITING_READY, tone: "default" };
  return null;
}
