// The words for deleting a session at its agent: two questions, one after the
// other, and what is said when it did not work. Every client asks the same.

import type { AgentsRowConfirm, AgentsRowDeletion } from "../agentsView/contract.js";
import type { SessionDeletionOutcome } from "../discovery/sessionDeletion.js";
import { COMMAND_COPY } from "./commandCopy.js";

export const SESSION_DELETION_COPY = {
  action: COMMAND_COPY["agents.deleteSession"].label,
  running: "Deleting…",
  done: "The agent deleted the session.",
  open: "Close this chat before you delete its session.",
  unavailable: "This session cannot be deleted here.",
} as const;

export function deletionQuestions(row: { label: string; agent: string; sessionId: string }): AgentsRowDeletion {
  const step = (words: Omit<AgentsRowConfirm, "kind" | "cancelLabel">): AgentsRowConfirm =>
    ({ kind: "delete", cancelLabel: "Keep session", ...words });
  return [
    step({
      prompt: `Delete '${row.label}' at ${row.agent}?`,
      facts: [],
      notes: [
        "The agent deletes its own saved session, not only the entry in this list.",
        "Files the agent changed in your project stay as they are.",
      ],
      confirmLabel: "Continue…",
    }),
    step({
      prompt: `Really delete '${row.label}'? This cannot be undone.`,
      facts: [{ label: "Session", value: row.sessionId, mono: true }],
      notes: ["If another program has this session open, it can lose it too."],
      confirmLabel: "Delete for good",
    }),
  ];
}

/** Undefined when the session is deleted. */
export function deletionProblem(outcome: SessionDeletionOutcome): string | undefined {
  switch (outcome.status) {
    case "deleted": return undefined;
    case "not-allowed": return "This agent may not be started. Nothing was deleted.";
    case "unsupported": return "The agent no longer offers to delete sessions. Nothing was deleted.";
    case "auth-required": return "Sign in to the agent first. Nothing was deleted.";
    case "failed": return `The session was not deleted. ${outcome.detail}`;
    case "unconfirmed": return `The agent did not confirm the deletion. Refresh to see if the session is still there. ${outcome.detail}`;
  }
}
