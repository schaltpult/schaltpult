// What a user can do with a conversation from its row or card: the "…" menu of
// the web app and VS Code, and the context menu of the terminal client. The
// server decides again on every command.

import type { CardSummary, OverviewPermittedAction } from "./contract.js";

export type CardActionId = OverviewPermittedAction | "next-input";
/** The one action of the whole list; offered while `anyUnread`. */
export const MARK_ALL_READ_LABEL = "Mark all read";

export function anyUnread(cards: readonly Pick<CardSummary, "unread" | "children">[]): boolean {
  return cards.some(card => card.unread || (card.children ?? []).some(child => child.unread));
}

type CardAction = { readonly id: CardActionId; readonly label: string };

export function cardActions(card: Pick<CardSummary, "permittedActions" | "unread" | "pinned">): readonly CardAction[] {
  const permitted = (id: OverviewPermittedAction, label: string): CardAction[] => card.permittedActions.includes(id) ? [{ id, label }] : [];
  return [
    ...permitted("rename", "Rename conversation"),
    ...(card.unread ? [] : permitted("mark-unread", "Mark as unread")),
    ...permitted("pin", card.pinned === true ? "Unpin conversation" : "Pin conversation to the top"),
    ...permitted("cancel-turn", "Cancel turn"),
    ...permitted("restart-request", "Restart conversation…"),
    ...permitted("stop-and-close", "Stop and close conversation"),
    ...permitted("new-with-agent", "New conversation with this agent"),
    { id: "next-input", label: "Go to next conversation needing input" },
  ];
}
