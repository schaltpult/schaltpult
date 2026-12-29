// `message/action` dispatch (messages refactor 3A). Pure: no DOM, no vscode.
//
// A renderer reports "button X on message K was pressed". The host looks the
// message up in its own center, checks that the message really offers X, and
// runs the matching entry of the dispatch table. The renderer never names an
// intent: what an action does is decided here.

import type { MessageCenter } from "./messageCenter.js";
import type { UserMessage } from "./model.js";
import type { MessageActionFields, MessageDismissFields } from "./messageIntents.js";

/** The reserved id of the "Details" button (a message with a `diagnosticRef`). */
export const DETAILS_ACTION_ID = "details";

/** The reserved id of "bring me to the chat this message is about" (Jump to from another chat). */
export const OPEN_CHAT_ACTION_ID = "open-chat";

/** The chat a message belongs to, if its scope names one. */
export function chatOfMessage(message: UserMessage): string | undefined {
  const scope = message.scope;
  return scope.kind === "chat" || scope.kind === "field" ? scope.chatId : undefined;
}

export type MessageActionTable = {
  /**
   * "Details": open the diagnostics drawer (web app: the renderer does it, the
   * server only acknowledges) or reveal the client log channel (VS Code), where the
   * line carrying the entry's diagnosticRef is.
   */
  details(message: UserMessage): void;
  /** "Open chat": focus the chat that raised the message. Absent where the surface switches chats itself. */
  openChat?(message: UserMessage): void;
};

/** The two log lines of an unanswered message intent; hosts supply their prefix. */
export const messageDismissMissingLog = (logPrefix: string): string =>
  `${logPrefix}: message/dismiss for a message that is not live`;
export const messageActionMissingLog = (logPrefix: string): string =>
  `${logPrefix}: message/action without a live message or handler`;

/** Does `message` offer this action id? */
export function offersAction(message: UserMessage, actionId: string): boolean {
  if (actionId === DETAILS_ACTION_ID) return message.diagnosticRef !== undefined;
  if (actionId === OPEN_CHAT_ACTION_ID) return chatOfMessage(message) !== undefined;
  return (message.actions ?? []).some((action) => action.id === actionId);
}

/**
 * Run one action. Returns true when a handler ran; an unknown key, an action the
 * message does not offer, and an action without a handler yet all return false.
 */
export function dispatchMessageAction(
  center: Pick<MessageCenter, "get">,
  key: string,
  actionId: string,
  table: MessageActionTable,
): boolean {
  const message = center.get(key);
  if (message === undefined || !offersAction(message, actionId)) return false;
  if (actionId === DETAILS_ACTION_ID) {
    table.details(message);
    return true;
  }
  if (actionId === OPEN_CHAT_ACTION_ID && table.openChat !== undefined) {
    table.openChat(message);
    return true;
  }
  return false;
}

type MessageIntent =
  | ({ command: "message/dismiss" } & MessageDismissFields)
  | ({ command: "message/action" } & MessageActionFields);

/** One handler for the two message intents: the center is the only authority,
 * so a key or action it does not hold changes nothing. `logPrefix` keeps each
 * host's diagnostic wording. */
export function handleMessageIntent(
  center: Pick<MessageCenter, "get" | "dismiss">,
  table: MessageActionTable,
  intent: MessageIntent,
  log: { warn(line: string): void },
  logPrefix: string,
): void {
  switch (intent.command) {
    case "message/dismiss":
      if (!center.dismiss(intent.key, intent.episode)) {
        log.warn(messageDismissMissingLog(logPrefix));
      }
      return;
    case "message/action":
      if (!dispatchMessageAction(center, intent.key, intent.actionId, table)) {
        log.warn(messageActionMissingLog(logPrefix));
      }
      return;
  }
}
