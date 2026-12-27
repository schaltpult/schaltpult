// What both hosts do around deleting a session at its agent: check the current
// row, mark the running deletion, forget what is kept here, word the outcome.

import type { AgentsRowView } from "../agentsView/contract.js";
import type { SessionDeletionOutcome } from "../discovery/sessionDeletion.js";
import { deletionProblem, SESSION_DELETION_COPY } from "../presentation/sessionDeletionCopy.js";
import type { OpenSessionRef } from "../sessionTree/model.js";

type KeptSessions = { forget(agentName: string, cwd: string, sessionId: string): void };

export type SessionDeletionFlow = {
  ref: OpenSessionRef;
  /** The session's current row; undefined when it is no longer listed. */
  row: AgentsRowView | undefined;
  isOpen(): boolean;
  /** The running deletions the host projects its rows from. */
  deleting: Set<OpenSessionRef>;
  run(): Promise<SessionDeletionOutcome>;
  /** Everything kept here about a session. Only a deletion takes the sent
   * prompts too: "Forget" leaves them. */
  kept: { historyAndUnsent: KeptSessions; prompts: KeptSessions };
  /** The deletion began or ended. */
  changed(): void;
};

export type SessionDeletionResult =
  | { status: "deleted" }
  /** Nothing was sent. */
  | { status: "refused"; reason: string }
  | { status: "failed"; reason: string };

export async function runSessionDeletion(flow: SessionDeletionFlow): Promise<SessionDeletionResult> {
  const { ref, deleting, kept } = flow;
  if (flow.row?.deletion === undefined) {
    return { status: "refused", reason: flow.isOpen() ? SESSION_DELETION_COPY.open : SESSION_DELETION_COPY.unavailable };
  }
  let reason: string | undefined;
  deleting.add(ref);
  try {
    flow.changed();
    reason = deletionProblem(await flow.run());
  } finally {
    deleting.delete(ref);
  }
  if (reason === undefined) {
    kept.historyAndUnsent.forget(ref.agentName, ref.cwd, ref.sessionId);
    kept.prompts.forget(ref.agentName, ref.cwd, ref.sessionId);
  }
  flow.changed();
  return reason === undefined ? { status: "deleted" } : { status: "failed", reason };
}
