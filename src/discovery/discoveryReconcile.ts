// The ONLY local-metadata prune path. It is reachable from a
// discovery operation's complete event, so the three-flag predicate is fixed
// to true here and never caller-supplied. The sweep's union is the accumulated
// cwd-filtered rows plus the ids of currently open sessions (a live chat
// that opened during the sweep is never pruned).

import type { ReconcileInput } from "../chat/historyStore.js";

export type CompleteSweepInput<Result> = {
  history: { reconcile(input: ReconcileInput): Result };
  agentName: string;
  /** The listed folder — the same string upsert wrote. */
  cwd: string;
  /** The accumulated, cwd-filtered page union. */
  rows: ReadonlyArray<{ sessionId: string }>;
  /** Sessions currently open in a live chat for the same agent and cwd. */
  openSessionIds: Iterable<string>;
};

/** Returns the store's answer: the number of local entries pruned. */
export function reconcileCompleteSweep<Result>(input: CompleteSweepInput<Result>): Result {
  const sessions = new Map<string, { sessionId: string }>();
  for (const row of input.rows) sessions.set(row.sessionId, { sessionId: row.sessionId });
  for (const sessionId of input.openSessionIds) sessions.set(sessionId, { sessionId });
  return input.history.reconcile({
    agentName: input.agentName,
    cwd: input.cwd,
    sessions: [...sessions.values()],
    complete: true,
    cwdFiltered: true,
    errorFree: true,
  });
}
