// The conversation actions of the displayed chat: the same permissions and
// action list a conversation card uses (`cardActions`), with the terminal's
// "this chat" wording as an explicit label override.

import { cardActions } from "../agentOverview/cardActions.js";
import type { CardSummary } from "../agentOverview/contract.js";

export type ActionCard = Pick<CardSummary, "permittedActions" | "unread" | "pinned">;

/** Displayed-chat menu labels. The card menu keeps the general row wording. */
export const DISPLAYED_CHAT_ACTION_LABELS = {
  rename: "Rename this chat…",
  markUnread: "Mark this chat as unread",
  pin: "Pin this chat to the top",
  unpin: "Unpin this chat",
  stopAndClose: "Stop and close this chat…",
} as const;

export type DisplayedChatActionId = "rename" | "mark-unread" | "pin" | "stop-and-close";

/** The displayed chat's actions: the card's permission-filtered set, limited to
 * the actions the chat menu offers, in the shared order with its own labels. */
export function displayedChatActions(
  card: ActionCard | undefined,
): readonly { id: DisplayedChatActionId; label: string }[] {
  if (card === undefined) return [];
  const labels = DISPLAYED_CHAT_ACTION_LABELS;
  const actions: { id: DisplayedChatActionId; label: string }[] = [];
  for (const { id } of cardActions(card)) {
    switch (id) {
      case "rename": actions.push({ id, label: labels.rename }); break;
      case "mark-unread": actions.push({ id, label: labels.markUnread }); break;
      case "pin": actions.push({ id, label: card.pinned === true ? labels.unpin : labels.pin }); break;
      case "stop-and-close": actions.push({ id, label: labels.stopAndClose }); break;
      default: break;
    }
  }
  return actions;
}
