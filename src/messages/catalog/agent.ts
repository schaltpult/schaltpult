// Part of the message catalog: Agent and session notices (src/chat/chatAggregate.ts, src/chat/promptDelivery.ts).

import type { Catalog } from "../catalogShape.js";

export const AGENT_CATALOG: Pick<Catalog,
  | "prompt.failed"
  | "prompt.not-sent"
  | "prompt.uncertain"
  | "stop.unknown"
  | "agent.crashed"
  | "agent.notice"
  | "agent.v1-fallback"
  | "agent.auth-required"
  | "agent.session-gone"
  | "agent.cancelled"
  | "agent.rejected-request"
  | "agent.quota-exceeded"
  | "agent.quota-warning"
  | "agent.unsupported"
  | "agent.protocol-mismatch"
  | "agent.error"
  | "load.cancelled"
  | "queue.cleared-closed"
  | "queue.cleared-next"
  | "session.earlier-unavailable"
  | "session.earlier-unavailable-detail"
  | "session.gone-open"
  | "session.open-failed"
  | "session.gone-restore"
  | "session.restore-failed"
  | "session.fork-failed"
  | "session.rewind-failed"
  | "session.rewound-unplaced"
  | "session.title-not-stored"
  | "session.restore-cancelled"
  | "session.restore-unsupported"
  | "session.restore-unsupported-retry"
  | "session.reopen-unsupported-v1"
  | "session.reopen-unsupported-v2"
  | "session.resume-unsupported"
  | "session.list-only"
> = {
  // --- agent and session notices (src/chat/chatAggregate.ts, src/chat/promptDelivery.ts) ---
  "prompt.failed": {
    // The prefix stays parametrised for now; the headline/detail split comes later.
    severity: "error", lifetime: "record", dismissible: false,
    text: ({ detail }) => `prompt failed: ${detail}`,
  },
  // Delivery outcome of a failed prompt (proposal 4a rule 7): an error response to a v2
  // `session/prompt` means the message was not inserted; on v1 the outcome is unknown.
  // The agent's own text is the attributed detail under the headline.
  "prompt.not-sent": {
    severity: "error", lifetime: "record", dismissible: false,
    text: ({ agent }) => `${agent} reported an error. The message was not sent.`,
  },
  "prompt.uncertain": {
    severity: "error", lifetime: "record", dismissible: false,
    text: ({ agent }) => `${agent} reported an error. It is not known whether the message was sent.`,
  },
  // A stop reason this client does not know: the turn ended, say so (proposal 4a).
  "stop.unknown": {
    severity: "warning", lifetime: "record", dismissible: false,
    text: ({ reason }) => `Turn ended (reason: ${reason})`,
  },
  // The agent process died: the crash row stays in the timeline, this is the bar's
  // sticky message until the chat reconnects or closes (the stderr tail is its detail).
  "agent.crashed": {
    severity: "error", lifetime: "sticky", dismissible: false, needsAction: true,
    text: () => "Agent process exited unexpectedly",
  },
  // A live `notice` update from the agent (v2): an event for the bar only, no timeline
  // row. The severity comes from the agent (unknown -> info); it never needs action.
  "agent.notice": {
    severity: "info", lifetime: "transient", dismissible: true,
    text: ({ agent, title }) => `${agent}: ${title}`,
  },
  "agent.v1-fallback": {
    severity: "info", lifetime: "record", dismissible: false,
    text: () => "Agent speaks ACP v1; reconnected with v1",
  },
  // Classified agent errors (proposal 4a). The agent's own text is only ever the detail.
  "agent.auth-required": {
    severity: "warning", lifetime: "sticky", dismissible: false, needsAction: true,
    text: ({ agent }) => `${agent} needs you to log in.`,
  },
  "agent.session-gone": {
    severity: "warning", lifetime: "sticky", dismissible: false, needsAction: true,
    text: ({ agent }) => `${agent} no longer has this session.`,
  },
  "agent.cancelled": {
    severity: "info", lifetime: "record", dismissible: false,
    text: () => "Cancelled.",
  },
  "agent.rejected-request": {
    severity: "error", lifetime: "record", dismissible: false,
    text: ({ agent }) => `${agent} rejected the request.`,
  },
  "agent.quota-exceeded": {
    severity: "warning", lifetime: "record", dismissible: false,
    text: ({ agent }) => `${agent} has reached a usage limit.`,
  },
  "agent.quota-warning": {
    severity: "warning", lifetime: "record", dismissible: false,
    text: ({ agent, limit, reached, percent }) =>
      `${agent} ${reached ? "has reached" : "is close to"} a usage limit: ${limit}${reached || percent === undefined ? "" : `, ${percent}% used`}.`,
  },
  "agent.unsupported": {
    severity: "warning", lifetime: "record", dismissible: false,
    text: ({ agent, operation }) => `${agent} does not support ${operation}.`,
  },
  "agent.protocol-mismatch": {
    severity: "error", lifetime: "sticky", dismissible: false, needsAction: true,
    text: ({ agent }) => `${agent} uses an unsupported protocol version.`,
  },
  "agent.error": {
    severity: "error", lifetime: "record", dismissible: false,
    text: ({ agent }) => `${agent} reported an error.`,
  },
  "load.cancelled": {
    severity: "info", lifetime: "record", dismissible: false,
    text: () => "Load cancelled",
  },
  "queue.cleared-closed": {
    severity: "info", lifetime: "record", dismissible: false,
    text: () => "Queued messages cleared: this chat was closed.",
  },
  "queue.cleared-next": {
    severity: "info", lifetime: "record", dismissible: false,
    text: ({ count }) => `Cleared ${count} message${count === 1 ? "" : "s"} that ${count === 1 ? "was" : "were"} about to send.`,
  },
  "session.earlier-unavailable": {
    severity: "warning", lifetime: "record", dismissible: false,
    text: () => "⚠ Earlier messages unavailable",
  },
  "session.earlier-unavailable-detail": {
    severity: "warning", lifetime: "record", dismissible: false,
    text: () => "This session resumed without a transcript. The agent still has the context.",
  },
  "session.gone-open": {
    severity: "error", lifetime: "record", dismissible: false,
    text: () => "This session no longer exists on the agent side. It was removed from local history.",
  },
  "session.open-failed": {
    severity: "error", lifetime: "record", dismissible: false,
    text: ({ reason }) => `Couldn't load this session: ${reason}. Some observed updates may have been retained.`,
  },
  "session.gone-restore": {
    severity: "error", lifetime: "record", dismissible: false,
    text: () => "The previous session no longer exists on the agent side. It was removed from local history.",
  },
  "session.restore-failed": {
    severity: "error", lifetime: "record", dismissible: false,
    text: ({ reason }) => `Couldn't restore the previous session: ${reason}. The previous transcript is intact.`,
  },
  "session.fork-failed": {
    severity: "error", lifetime: "record", dismissible: true,
    text: ({ reason }) => `Could not fork this chat: ${reason}.`,
  },
  "session.rewind-failed": {
    severity: "error", lifetime: "record", dismissible: true,
    text: ({ reason }) => `Could not go back to this message: ${reason}.`,
  },
  "session.rewound-unplaced": {
    severity: "warning", lifetime: "record", dismissible: false,
    text: () => "The agent removed the end of this conversation, but which messages is not known here. Reopen the chat to see what is left.",
  },
  "session.title-not-stored": {
    severity: "warning", lifetime: "record", dismissible: false,
    text: ({ reason }) => `The agent didn't store the new title: ${reason}. It is only used here.`,
  },
  "session.restore-cancelled": {
    severity: "info", lifetime: "record", dismissible: false,
    text: () => "Session restoration cancelled — the previous transcript is intact",
  },
  "session.restore-unsupported": {
    severity: "warning", lifetime: "record", dismissible: false,
    text: () =>
      "session/load and session/resume are not advertised — the previous session cannot be restored; start a new chat to continue in a fresh session",
  },
  "session.restore-unsupported-retry": {
    severity: "error", lifetime: "record", dismissible: false,
    text: () => "session/load and session/resume are not advertised on this connection",
  },
  "session.reopen-unsupported-v1": {
    severity: "error", lifetime: "record", dismissible: false,
    text: () => "session/load is not advertised by this connection — the session cannot be reopened",
  },
  "session.reopen-unsupported-v2": {
    severity: "error", lifetime: "record", dismissible: false,
    text: () => "session/resume is not advertised by this connection — the session cannot be reopened",
  },
  "session.resume-unsupported": {
    severity: "error", lifetime: "record", dismissible: false,
    text: () => "session/resume is not advertised by this connection — the session cannot be resumed",
  },
  "session.list-only": {
    severity: "info", lifetime: "transient", dismissible: true,
    text: () => "This agent can list sessions but cannot reopen them.",
  },
};
