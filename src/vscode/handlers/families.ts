// The command tuple of each panel handler family. Kept free of `vscode` imports so a
// test can load it; each `create*Handlers` returns exactly its tuple's handlers and
// `test/panelHandlerFamilies.test.ts` proves the tuples do not overlap.

import type { IntentCommand } from "../../wire/intentValidator.js";

export const COMPOSER_COMMANDS = [
  "chat/send",
  "chat/draft",
  "chat/save-markdown",
  "chat/new-chat",
  "chat/edit-message",
  "chat/attach-remove",
  "chat/attach-client-file",
  "chat/attach-paste-image",
  "chat/attach-paste-uri",
] as const satisfies readonly IntentCommand[];

export const RECOVERY_COMMANDS = [
  "recovery/retry",
  "recovery/new-session",
  "recovery/new-session-confirm",
  "recovery/new-session-cancel",
  "recovery/restart-request",
  "recovery/restart-confirm",
  "recovery/restart-cancel",
] as const satisfies readonly IntentCommand[];

export const WELCOME_COMMANDS = [
  "welcome/click",
  "welcome/change-folder",
  "welcome/launcher-cancel",
  "consent/accept",
  "consent/decline",
  "welcome/add-agent",
  "welcome/remove-confirm",
  "welcome/remove-cancel",
] as const satisfies readonly IntentCommand[];

export const CHAT_COMMANDS = [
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
  "chat/prompts",
  "chat/list-files",
  "chat/saved-prompts",
  "chat/saved-prompt-set",
  "chat/saved-prompt-remove",
  "chat/continue-options",
  "chat/continue-with",
  "chat/cancel-load",
  "chat/stop",
  "chat/close-stop",
  "chat/close-keep",
  "chat/anchor",
  "chat/auth-pick",
  "chat/auth-cancel",
  "chat/auth-return",
  "chat/auth-sign-in",
  "chat/auth-sign-out",
  "chat/permission-answer",
  "chat/elicitation-answer",
  "chat/partial-form",
  "chat/auto-approve-toggle",
  "chat/url-open",
  "chat/option-select",
  "chat/option-favorite",
  "chat/popup-state",
  "chat/open-inactivity-settings",
  "chat/reconnect",
  "chat/fork",
  "chat/rewind",
] as const satisfies readonly IntentCommand[];

export const TOOL_COMMANDS = [
  "tool/open-location",
  "tool/review-diff",
  "tool/copy-raw",
  "tool/cancel-item",
] as const satisfies readonly IntentCommand[];

export const CHILD_COMMANDS = [
  "child/select",
  "directed/open",
  "child/cancel-work",
] as const satisfies readonly IntentCommand[];

export const UI_COMMANDS = [
  "ui/composer-height",
  "ui/display-mode",
  "agent-form/submit-argv",
  "agent-form/override-accept",
  "agent-form/override-cancel",
  "agent-form/back",
] as const satisfies readonly IntentCommand[];

export const MESSAGE_COMMANDS = [
  "message/dismiss",
  "message/action",
] as const satisfies readonly IntentCommand[];

export const WEBVIEW_COMMANDS = [
  "webview/ready",
] as const satisfies readonly IntentCommand[];
