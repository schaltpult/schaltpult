// Part of the message catalog: Recovery card sentences (src/presentation/recoveryCopy.ts).

import type { Catalog } from "../catalogShape.js";


const START_NEW_CONSEQUENCE = "Start new uses a fresh agent context; it does not restore this conversation.";
const RETRY_CONSEQUENCE = "Retry keeps the original session target.";
export const RECOVERY_CATALOG: Pick<Catalog,
  | "recovery.consequence-retry"
  | "recovery.consequence-start-new"
  | "recovery.confirm-new-session"
  | "recovery.open-failed"
  | "recovery.restore-failed"
  | "recovery.unsupported"
  | "recovery.gone"
> = {
  // --- recovery card sentences (src/presentation/recoveryCopy.ts) ---
  "recovery.consequence-retry": {
    severity: "info", lifetime: "sticky", dismissible: false,
    text: () => RETRY_CONSEQUENCE,
  },
  "recovery.consequence-start-new": {
    severity: "info", lifetime: "sticky", dismissible: false,
    text: () => START_NEW_CONSEQUENCE,
  },
  "recovery.confirm-new-session": {
    severity: "warning", lifetime: "sticky", dismissible: false, needsAction: true,
    text: ({ agent, cwd }) =>
      `Start a new session with ${agent} in ${cwd}? The previous agent context will not carry over. Your unsent message will be kept.`,
  },
  "recovery.open-failed": {
    severity: "error", lifetime: "sticky", dismissible: false, needsAction: true,
    text: ({ agent, cwd }) =>
      `Could not open this session with ${agent} in ${cwd}. Retry opening it or start a new session.`,
  },
  "recovery.restore-failed": {
    severity: "error", lifetime: "sticky", dismissible: false, needsAction: true,
    text: ({ agent, cwd }) =>
      `Could not restore this session with ${agent} in ${cwd}. Your displayed conversation has been kept, but the agent context is not restored.`,
  },
  "recovery.unsupported": {
    severity: "warning", lifetime: "sticky", dismissible: false, needsAction: true,
    text: () => "This agent cannot restore the previous session. Start a new session to continue with new agent context.",
  },
  "recovery.gone": {
    severity: "warning", lifetime: "sticky", dismissible: false, needsAction: true,
    text: () => "This session is no longer available. Start a new session to continue.",
  },
};
