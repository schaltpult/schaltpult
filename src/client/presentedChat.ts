// The one place "which chat and child are presented" is written. The tab's
// view session and the chat model's session facts both carry that selection;
// deriving and clearing it here keeps the two records in one rule.

import type { ChatModel } from "./chatModel.js";
import type { ViewSessionState } from "./viewSessionState.js";

/** The selection a view frame presents; `undefined` is no chat. */
export type PresentedChat = { chatId: string; childId: string | undefined } | undefined;

export function showChatSelection(chatId: unknown): PresentedChat {
  return typeof chatId === "string" ? { chatId, childId: undefined } : undefined;
}

export function showChildSelection(chatId: unknown, childId: unknown): PresentedChat {
  return typeof chatId === "string"
    ? { chatId, childId: typeof childId === "string" ? childId : undefined }
    : undefined;
}

/** Write the selection to the per-tab view session (undefined = no chat). */
export function setViewPresentedChat(
  session: Pick<ViewSessionState, "currentChatId" | "currentChildId">,
  presented: PresentedChat,
): void {
  session.currentChatId = presented?.chatId;
  session.currentChildId = presented?.childId;
}

/** Write the selection to the chat model's session facts ("" = no chat). */
export function setModelPresentedChat(
  session: ChatModel["session"],
  presented: PresentedChat,
): void {
  session.currentChatId = presented?.chatId ?? "";
  session.childSelection = presented !== undefined && presented.childId !== undefined
    ? { chatId: presented.chatId, childId: presented.childId }
    : null;
}

/** Set the same selection on every record a host owns. */
export function setPresentedChat(
  target: {
    view?: Pick<ViewSessionState, "currentChatId" | "currentChildId">;
    model?: Pick<ChatModel, "session">;
  },
  presented: PresentedChat,
): void {
  if (target.view !== undefined) setViewPresentedChat(target.view, presented);
  if (target.model !== undefined) setModelPresentedChat(target.model.session, presented);
}
