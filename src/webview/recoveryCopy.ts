// The approved recovery-card sentences live once.
// The card renderer and the shell announcement both compose from this module,
// so a live kind change can never announce wording the card does not show.
// The sentences themselves live in the message catalog.
import { messageText } from "../messages/catalog.js";

export type RecoveryCardCopy = {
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

export type RestartCardCopy = { agentName: string; agentDisplayName: string; cwd: string };

/** The armed Restart confirmation's headline (the card and the message bar). */
export function restartCopy(c: RestartCardCopy): string {
  const agent = c.agentDisplayName || c.agentName;
  return messageText("restart.confirm", { agent, cwd: c.cwd });
}
