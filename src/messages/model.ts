// The message value shared by both hosts and both surfaces. Pure: no DOM, no vscode.

export type Severity = "info" | "success" | "warning" | "error";
export type Lifetime = "record" | "sticky" | "transient";

/** A place in the current surface a message can point at. */
export type FieldRef =
  | "composer"
  | `option:${string}`
  | `attachment:${string}`
  | `setting:${string}`;

export type MessageScope =
  | { kind: "app" }
  | { kind: "project"; projectId: string }
  | { kind: "chat"; chatId: string; childId?: string }
  | { kind: "field"; chatId?: string; projectId?: string; field: FieldRef };

/** A bar button. Intent routing is added in a later task. */
export type MessageAction = { id: string; label: string };

/** Catalog code: one per message. The copy lives in `catalog.ts`. */
export type MessageCode =
  | "internal.unexpected"
  // child notices (browser-only host notices for subagent targets)
  | "child.stale-action"
  | "child.target-refused"
  | "child.cancel-send-failed"
  | "child.partial-invalidated"
  // recovery card copy
  | "recovery.consequence-retry"
  | "recovery.consequence-start-new"
  | "recovery.confirm-new-session"
  | "recovery.open-failed"
  | "recovery.restore-failed"
  | "recovery.unsupported"
  | "recovery.gone"
  // card headlines raised by the host (4D)
  | "restart.confirm"
  | "auth.card"
  | "auth.signed-out"
  | "auth.sign-out-failed"
  | "child.recovery"
  // another tab
  | "tab.created"
  | "tab.renamed"
  | "tab.answered"
  | "tab.stopped"
  | "tab.superseded"
  | "tab.evicted"
  | "tab.stale"
  | "tab.ended-while-away"
  | "tab.ended-with-title"
  // turn end and health
  | "stop.refusal"
  | "stop.max-tokens"
  | "stop.max-turn-requests"
  | "turn.stalled"
  | "turn.cancelled"
  // connection
  | "connection.connecting"
  | "connection.not-authorized"
  | "connection.disconnected"
  | "connection.reconnecting"
  | "connection.unreachable"
  // clone and duplicate
  | "clone.used"
  | "clone.expired"
  | "duplicate.opening"
  | "duplicate.blocked"
  | "duplicate.opened"
  | "duplicate.retry"
  | "duplicate.expired"
  | "duplicate.failed"
  // chat loading, delivery and receipts
  | "chat.loading"
  | "delivery.sending"
  | "delivery.accepted"
  | "delivery.not-accepted"
  | "delivery.unconfirmed-acceptance"
  | "delivery.uncertain"
  | "delivery.uncertain-not-restored"
  | "delivery.uncertain-ran"
  | "delivery.failed"
  | "restore.success"
  | "restore.refused-draft"
  | "restore.origin-gone"
  | "restore.origin-ended"
  // attachments
  | "send.whole-refusal"
  | "attachment.uri-only"
  | "attachment.restart-unavailable"
  | "send.restart-unavailable"
  | "attachment.snapshot-unavailable"
  | "attachment.bytes-unavailable"
  | "attachment.stop-bytes-unavailable"
  // stop outcomes
  | "stop.conversation-stopped"
  | "stop.successor"
  | "stop.successor-launcher"
  | "item.not-stoppable"
  | "item.stop-not-accepted"
  // agent / session notices (timeline records)
  | "prompt.failed"
  | "prompt.not-sent"
  | "prompt.uncertain"
  | "stop.unknown"
  | "agent.crashed"
  | "agent.notice"
  | "agent.v1-fallback"
  // classified agent errors (messages/errorClassification.ts classifyError)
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
  | "session.title-not-stored"
  | "session.fork-failed"
  | "session.rewind-failed"
  | "session.rewound-unplaced"
  | "session.restore-cancelled"
  | "session.restore-unsupported"
  | "session.reopen-unsupported-v1"
  | "session.reopen-unsupported-v2"
  | "session.resume-unsupported"
  | "session.list-only"
  // VS Code native messages
  | "agents.remove-hint"
  | "log.traffic-disabled"
  | "chat.stop-close-failed"
  | "options.none-session"
  | "options.none-model"
  | "options.hidden-session"
  | "options.hidden-model"
  | "chat.already-closed"
  // Agents-view history commands (4G, src/host/historyCommands.ts)
  | "history.forget-live"
  | "history.forget-needs-row"
  | "history.forget-stale"
  | "history.copy-needs-row"
  | "history.delete-refused"
  | "history.delete-failed"
  | "history.copy-failed"
  | "history.load-more-needs-row"
  | "history.load-more-stale"
  | "history.load-more-unavailable"
  // agent-management notices (4G, src/vscode/agentManagementController.ts)
  | "agents.edit-not-found"
  | "agents.edit-bad-args"
  | "agents.added"
  | "agents.saved"
  | "agents.remove-not-found"
  | "agents.save-failed"
  | "agents.remove-failed"
  | "agents.removed"
  // field-scoped option / favorite write failures
  | "option.rejected"
  | "favorite.not-saved"
  | "permission-rule.not-saved"
  | "chats.none-open"
  | "chat.message-full"
  // files drawer, captured bodies and attachment/paste/upload refusals (4F)
  | "files.refused"
  | "captured.copy-failed"
  | "attachment.not-added"
  | "attachment.upload-cap"
  | "attachment.unknown"
  // `notice` frames (src/messages/noticeFrames.ts): bar notices (info, transient)
  | "launch.failed"
  | "launch.already-starting"
  | "launch.connection-lost"
  | "consent.identity-changed"
  | "consent.not-saved"
  | "chat.previous-not-live"
  | "overview.none-need-input"
  | "overview.announcement"
  | "agents.session-stale"
  | "agents.open-unknown-agent"
  | "agents.open-gone"
  | "configuration.missing-agent-definition"
  | "configuration.file-problem"
  | "boundary.failure"
  | "restore.previous-unavailable"
  | "project.refused"
  // `notice` frames that become one timeline row (a tone and a chat)
  | "recovery.reconnect-failed"
  | "recovery.restart-failed"
  | "recovery.retry-failed"
  | "recovery.restart-refused"
  | "recovery.restart-stale"
  | "recovery.new-session-stale"
  | "recovery.new-session-failed"
  // timeline records and the web app's form-section pointers (src/webview/legacyMessages.ts)
  | "timeline.record"
  | "section.delivery"
  | "section.rejected-work"
  | "section.failed-work";

export type MessageAnchor =
  | { kind: "timeline"; rowId: string }
  | { kind: "card"; cardId: string }
  | { kind: "field"; field: FieldRef };

export type UserMessage = {
  /** Stable identity: replace, clear and dismiss use it, never the text. */
  key: string;
  code: MessageCode;
  scope: MessageScope;
  severity: Severity;
  lifetime: Lifetime;
  /** Catalog headline. */
  text: string;
  /** Redacted technical detail, collapsed by default. */
  detail?: string;
  actions?: MessageAction[];
  /** The user must act on this message; it may use the line outside its chat. */
  needsAction?: boolean;
  dismissible: boolean;
  /** Dismissal applies to one episode. */
  episode?: number;
  /** Diagnostics-ring sequence for "Details". */
  diagnosticRef?: number;
  /** Creation time in ms, used for ordering and transient expiry. */
  createdAt: number;
  /** Merged repeats. */
  count?: number;
  anchor?: MessageAnchor;
  /** Shown but never announced: another message already speaks for it. */
  silent?: boolean;
  /**
   * `"host"`: raised by the host `MessageCenter`, so dismissal is host-owned and
   * the renderer sends `message/dismiss`. Absent: raised by the client adapter.
   */
  owner?: "host";
};

/** Bounds shared by the `message/*` intent validators (panel and standalone authority). */
export const MAX_MESSAGE_KEY_LENGTH = 200;
export const MAX_MESSAGE_ACTION_ID_LENGTH = 64;

export const SEVERITY_RANK: Record<Severity, number> = {
  success: 0,
  info: 1,
  warning: 2,
  error: 3,
};

export type LineOrder = Pick<UserMessage, "severity" | "createdAt">;

/** Sort comparator: higher severity first, newer first within one severity. */
export function compareForLine(a: LineOrder, b: LineOrder): number {
  return SEVERITY_RANK[b.severity] - SEVERITY_RANK[a.severity] || b.createdAt - a.createdAt;
}
