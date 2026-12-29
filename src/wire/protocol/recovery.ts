// Browser-safe wire contract: recovery, restart and turn-health frames.
// Type-only — no runtime imports.

/** The browser-safe "possibly stalled" projection. Silence is not
 * evidence of failure — the copy must communicate the uncertainty. */
export type TurnHealthView = {
  thresholdSeconds: number;
  secondsSinceProgress: number;
};

export type RecoveryKind = "open-failed" | "restore-failed" | "unsupported" | "gone" | "none";

/** The recovery projection the validator checks intents against. */
export type RecoveryGate = {
  chatId: string;
  /** A retryable failure (original establishment retained). */
  retryable: boolean;
  /** Starting a separate fresh conversation is offered for this state. */
  offersNewSession: boolean;
};

export type RecoveryFrames =
  /** Recovery card state for the named chat. Host-computed
   * from the chat's session binding; kind "none" dismisses. The renderer
   * composes the approved 06.2-UI-SPEC copy from these fields only. */
  | {
      t: "recovery";
      chatId: string;
      kind: "open-failed" | "restore-failed" | "unsupported" | "gone" | "none";
      agentName: string;
      agentDisplayName: string;
      cwd: string;
      /** The inline context-loss confirmation is armed (host-owned, consumed once). */
      confirmNewSession?: boolean;
    }
  /** The host-armed Restart confirmation lease for a named
   * chat's live turn (running or never-settling cancellation). Host-owned;
   * a message without `confirmRestart` withdraws it. The standing offer
   * lives on the stalled warning and the agent overview, not the timeline. */
  | {
      t: "restart";
      chatId: string;
      agentName: string;
      agentDisplayName: string;
      cwd: string;
      confirmRestart?: boolean;
    }
  /** Independent inactivity health for the named chat. Host-computed
   * by the observe-only watchdog; null/healthy dismisses the warning. Never
   * a turn/lifecycle state — the warning is detail, not truth. */
  | {
      t: "turn-health";
      chatId: string;
      health: TurnHealthView | null;
      /** The user dismissed this stall episode. */
      dismissed: boolean;
    };
