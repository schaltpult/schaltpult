// The chat actions of the displayed chat: the same permissions and
// action list a chat card uses (`cardActions`), with the "this chat" wording
// as an explicit label override.

import { cardActions } from "../agentOverview/cardActions.js";
import type { CardSummary } from "../agentOverview/contract.js";
import { COMMAND_COPY, withEllipsis } from "./commandCopy.js";

export type ActionCard = Pick<CardSummary, "permittedActions" | "unread" | "pinned">;

export type DisplayedChatActionId = "rename" | "mark-unread" | "pin" | "stop-and-close";

const labels = {
  rename: withEllipsis(COMMAND_COPY["chat.rename"].thisChat),
  markUnread: COMMAND_COPY["chat.markUnread"].thisChat,
  pin: COMMAND_COPY["chat.pin"].thisChat,
  unpin: COMMAND_COPY["chat.unpin"].thisChat,
  stopAndClose: COMMAND_COPY["chat.stopAndClose"].thisChat,
} as const;

/** The displayed chat's actions: the card's permission-filtered set, limited to
 * the actions the chat menu offers, in the shared order with its own labels. */
export function displayedChatActions(
  card: ActionCard | undefined,
): readonly { id: DisplayedChatActionId; label: string }[] {
  if (card === undefined) return [];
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
