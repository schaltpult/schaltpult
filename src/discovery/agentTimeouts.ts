// How long a short-lived connection (a session listing, a deletion) waits for
// its agent. A silent agent would otherwise keep the user waiting forever.

export type AgentTimeouts = {
  /** Starting can include an `npx` download. */
  startTimeoutMs?: number;
  /** One request. The agent may stop a session's work before it deletes. */
  answerTimeoutMs?: number;
};

export const START_TIMEOUT_MS = 180_000;
export const ANSWER_TIMEOUT_MS = 60_000;
export const NOT_STARTED = "The agent did not start in time.";
export const NOT_ANSWERED = "The agent did not answer in time.";
