// A listing that began before a session was deleted at its agent can still
// deliver it. Both hosts number their listings and ask here which rows count.

export type DeletedSessions = {
  /** The agent deleted this session; `newest` is the newest listing so far. */
  add(agentName: string, sessionId: string, newest: number): void;
  /** The rows of listing `listing` without the sessions deleted since it began.
   * A listing started later has the agent's own answer. */
  prune<Row extends { sessionId: string }>(agentName: string, listing: number, rows: readonly Row[]): Row[];
};

export function createDeletedSessions(): DeletedSessions {
  const deletedAt = new Map<string, number>();
  const keyOf = (agentName: string, sessionId: string): string => `${agentName}\0${sessionId}`;
  return {
    add(agentName, sessionId, newest) {
      deletedAt.set(keyOf(agentName, sessionId), newest);
    },
    prune(agentName, listing, rows) {
      return rows.filter(({ sessionId }) => {
        const at = deletedAt.get(keyOf(agentName, sessionId));
        return at === undefined || listing > at;
      });
    },
  };
}
