// The single intent-surface declaration. One dependency-free
// module exports, per webview surface, the exact command strings consumed by
// that surface's validator and dispatch table. Command-name changes may only
// happen here; the per-validator CommandsMatch conditional types keep union
// drift a compile error in both directions, and the dispatch switches'
// assertUnhandled never-sinks make a missing case a compile error too.

export const PANEL_COMMANDS = [
  "welcome/click",
  "consent/accept",
  "consent/decline",
  "chat/send",
  "chat/cancel-turn",
  "chat/dismiss-health",
  "chat/queue-remove",
  "chat/queue-clear",
  "chat/queue-resume",
  "chat/queue-update",
  "chat/queue-send",
  "chat/limit-continue",
  "chat/limit-dismiss",
  "chat/limit-auto",
  "chat/queue-show",
  // The messages sent earlier in this project, to search in.
  "chat/prompts",
  "chat/list-files",
  "chat/saved-prompts",
  "chat/saved-prompt-set",
  "chat/saved-prompt-remove",
  "chat/cancel-load",
  "chat/stop",
  "chat/reconnect",
  // Fork the session into a new chat: the whole chat, or at one message row.
  "chat/fork",
  // Go back to before one prompt in the same session.
  "chat/rewind",
  "chat/close-stop",
  "chat/close-keep",
  "chat/draft",
  // Renderer callers were replaced by chat/attach-client-file;
  // retained for the host-owned native-dialog path (see panel.ts handler).
  "chat/save-markdown",
  "chat/new-chat",
  // Continue in a new chat with another agent; the text goes into its message box.
  "chat/continue-options",
  "chat/continue-with",
  "chat/edit-message",
  "chat/attach-paste-image",
  "chat/attach-paste-uri",
  "chat/attach-client-file",
  "chat/attach-remove",
  "chat/anchor",
  "chat/auth-pick",
  "chat/auth-cancel",
  "chat/auth-return",
  // The account menu: show the sign-in card, or end the agent's sign-in.
  "chat/auth-sign-in",
  "chat/auth-sign-out",
  "chat/permission-answer",
  "chat/elicitation-answer",
  "chat/partial-form",
  "chat/auto-approve-toggle",
  "tool/open-location",
  "tool/review-diff",
  "tool/copy-raw",
  // Plan V6: stop one advertised tool call or display terminal.
  "tool/cancel-item",
  "chat/url-open",
  "chat/option-select",
  // Per-model favorite toggle (host-authoritative store write).
  "chat/option-favorite",
  "recovery/retry",
  "recovery/new-session",
  "recovery/new-session-confirm",
  "recovery/new-session-cancel",
  "recovery/restart-request",
  "recovery/restart-confirm",
  "recovery/restart-cancel",
  "chat/popup-state",
  "chat/open-inactivity-settings",
  "agent-form/submit-argv",
  "agent-form/override-accept",
  "agent-form/override-cancel",
  "agent-form/back",
  "welcome/add-agent",
  "welcome/remove-confirm",
  "welcome/remove-cancel",
  "welcome/change-folder",
  "welcome/launcher-cancel",
  "ui/composer-height",
  "ui/display-mode",
  "webview/ready",
  // The child-permitted cancel surface.
  "child/cancel-work",
  // Counterpart navigation for a linked directed message.
  "directed/open",
  "child/select",
  // Host MessageCenter intents (messages refactor 3A): dismiss or press a
  // button on a host-owned message, addressed by its stable key.
  "message/dismiss",
  "message/action",
] as const;

export const AGENTS_COMMANDS = [
  "agents/ready",
  "agents/toggle-expand",
  "agents/refresh",
  "agents/choose-folder",
  "agents/edit",
  "agents/remove",
  "agents/copy-session-id",
  "agents/forget-session",
  "agents/delete-session",
  "agents/load-more",
  "agents/open-session",
  "agents/consent",
  "agents/authenticate",
  "agents/retry",
  "agents/choose-folder-hint",
  "agents/copy-result",
  "agents/add",
] as const;

export const OVERVIEW_COMMANDS = [
  "overview/ready",
  "overview/local-ui",
  "overview/activate",
  "overview/find",
  "overview/start",
  "overview/next-input",
  "overview/rename",
  "overview/pin",
  "overview/mark-unread",
  "overview/mark-all-read",
  "overview/cancel-turn",
  "overview/restart-request",
  "overview/close-request",
  "overview/close-confirm",
  "overview/close-cancel",
  "overview/select-child",
  "overview/toggle-expand",
  "overview/toggle-idle-group",
  "overview/child-cancel",
] as const;

/**
 * Exhaustiveness sink for dispatch switches: pass the narrowed intent after
 * all cases return. When a declared command's case is dropped, the argument
 * is no longer `never` and typecheck fails. The throw is reachable
 * only if the compiler was bypassed.
 */
export function assertUnhandled(intent: never): never {
  throw new Error(`intent surface: no dispatch for ${JSON.stringify(intent)}`);
}
