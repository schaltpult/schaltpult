// The VS Code panel's operator log lines (Output channel text). The panel and
// its tests import these builders, so a test names the event once and a
// wording edit never turns an unrelated behaviour test red.

/** Stable prefixes of the panel log events (for "was any such line emitted?"). */
export const PANEL_LOG_PREFIX = {
  rejectedIntent: "panel: rejected webview intent",
  error: "panel: error #",
  directedOpenIgnored: "panel: directed/open ignored",
  consentNotSaved: "panel: consent could not be saved",
  permissionAnswerIgnored: "panel: permission answer ignored",
} as const;

/** One line per event; arguments are the identity facts the event recorded. */
export const panelLogLine = {
  rejectedIntent: PANEL_LOG_PREFIX.rejectedIntent,
  errorRef: (ref: number, command: string): string => `panel: error #${ref} (${command})`,
  error: (ref: number, command: string, what: string, text: string): string =>
    `panel: error #${ref} (${command}) ${what}: ${text}`,
  directedOpenIgnored: (messageId: string): string =>
    `panel: directed/open ignored — message ${messageId} is not linkable`,
  newSessionConfirmRefused: (chatId: string, reason: string): string =>
    `panel: new-session confirm for ${chatId} refused (${reason})`,
  restartRequestRefused: (source: string, reason: string): string => `panel: ${source} refused (${reason})`,
  consentIdentityChanged: (): string => "panel: consent identity changed since display — grant withdrawn",
  consentNotSaved: (summary: string): string => `panel: consent could not be saved — launch refused: ${summary}`,
  queueRemoveUnknown: (): string => "panel: chat/queue-remove for an unknown queued id",
  permissionAnswerIgnored: (interactionId: string, reason: string): string =>
    `panel: permission answer ignored — interaction ${interactionId} (${reason})`,
  elicitationRejected: (fields: readonly string[]): string =>
    `panel: elicitation answer rejected by re-validation (${fields.join(", ")})`,
} as const;
