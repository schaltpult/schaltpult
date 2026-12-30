// The approved recovery-card sentences live once.
// The card renderer and the shell announcement both compose from this module,
// so a live kind change can never announce wording the card does not show.
// The sentences themselves live in the message catalog.
import { messageText } from "../messages/catalog.js";
import { COMMAND_COPY } from "./commandCopy.js";
import type { PromptChoice } from "./promptChoice.js";

type RecoveryCardCopy = {
  kind: "open-failed" | "restore-failed" | "unsupported" | "gone" | "none";
  agentName: string;
  agentDisplayName: string;
  cwd: string;
  confirmNewSession?: boolean;
};

const START_NEW_CONSEQUENCE = messageText("recovery.consequence-start-new");
const RETRY_CONSEQUENCE = messageText("recovery.consequence-retry");

/** Which continuity consequences the card states, per kind. */
export function recoveryConsequences(c: RecoveryCardCopy): string[] {
  if (c.confirmNewSession === true) return [];
  switch (c.kind) {
    case "open-failed":
      return [RETRY_CONSEQUENCE, START_NEW_CONSEQUENCE];
    case "restore-failed":
      return [RETRY_CONSEQUENCE];
    case "unsupported":
    case "gone":
      return [START_NEW_CONSEQUENCE];
    default:
      return [];
  }
}

export function recoveryCopy(c: RecoveryCardCopy): string {
  const agent = c.agentDisplayName || c.agentName;
  if (c.confirmNewSession === true) {
    return messageText("recovery.confirm-new-session", { agent, cwd: c.cwd });
  }
  switch (c.kind) {
    case "open-failed":
      return messageText("recovery.open-failed", { agent, cwd: c.cwd });
    case "restore-failed":
      return messageText("recovery.restore-failed", { agent, cwd: c.cwd });
    case "unsupported":
      return messageText("recovery.unsupported");
    case "gone":
      return messageText("recovery.gone");
    default:
      return "";
  }
}

type RestartCardCopy = { agentName: string; agentDisplayName: string; cwd: string };

/** The armed Restart confirmation's headline (the card and the message bar). */
export function restartCopy(c: RestartCardCopy): string {
  const agent = c.agentDisplayName || c.agentName;
  return messageText("restart.confirm", { agent, cwd: c.cwd });
}

/** Retry is offered only where the original establishment is retained:
 * unsupported and proven-gone states offer no misleading retry. */
export function recoveryChoices(c: Pick<RecoveryCardCopy, "kind" | "confirmNewSession">): PromptChoice[] {
  if (c.confirmNewSession === true) {
    return [
      { label: COMMAND_COPY["recovery.startNewSession"].label, command: "recovery/new-session-confirm", primary: true },
      { label: COMMAND_COPY["recovery.keepChat"].label, command: "recovery/new-session-cancel" },
    ];
  }
  const retry = c.kind === "open-failed"
    ? COMMAND_COPY["recovery.retryOpen"].label
    : c.kind === "restore-failed" ? COMMAND_COPY["recovery.reconnectRestore"].label : undefined;
  const startNew: PromptChoice = { label: COMMAND_COPY["recovery.startNewSession"].label, command: "recovery/new-session" };
  return retry === undefined ? [startNew] : [{ label: retry, command: "recovery/retry" }, startNew];
}

/** The accessible name of the child shell's recovery banner. */
export const CHILD_RECOVERY_BANNER_LABEL = "Subagent recovery";

export const RESTART_DETAIL = "Transcript and unsent message are kept; the session is restored when the agent supports it.";

export function stalledCopy(health: { secondsSinceProgress: number; thresholdSeconds: number }): string {
  return `No agent activity for ${Math.round(health.secondsSinceProgress)}s `
    + `(inactivity warning after ${health.thresholdSeconds}s). `
    + "The agent may still be working — this is not proof of a problem.";
}

export const STALLED_DETAIL = "Time waiting for your input or sign-in is not counted. You can keep waiting, stop the turn, or restart the agent.";
export const STALLED_RESTART_DETAIL = "Restart stops this turn and starts a fresh agent process for the same chat. "
  + "It restores the saved session when the agent supports it and never resends your prompt.";
