// What a user can do with a chat from its row or card: the "…" menu of
// the web app and VS Code, and the context menu of the terminal client. The
// server decides again on every command.

import type { CardSummary, OverviewPermittedAction } from "./contract.js";
import { COMMAND_COPY, withEllipsis } from "../presentation/commandCopy.js";

export type CardActionId = OverviewPermittedAction | "next-input";

export function anyUnread(cards: readonly Pick<CardSummary, "unread" | "children">[]): boolean {
  return cards.some(card => card.unread || (card.children ?? []).some(child => child.unread));
}

type CardAction = { readonly id: CardActionId; readonly label: string };

export function cardActions(card: Pick<CardSummary, "permittedActions" | "unread" | "pinned">): readonly CardAction[] {
  const permitted = (id: OverviewPermittedAction, label: string): CardAction[] => card.permittedActions.includes(id) ? [{ id, label }] : [];
  return [
    ...permitted("rename", withEllipsis(COMMAND_COPY["chat.rename"].label)),
    ...(card.unread ? [] : permitted("mark-unread", COMMAND_COPY["chat.markUnread"].label)),
    ...permitted("pin", card.pinned === true ? COMMAND_COPY["chat.unpin"].label : COMMAND_COPY["chat.pin"].label),
    ...permitted("cancel-turn", COMMAND_COPY["turn.stop"].label),
    ...permitted("restart-request", withEllipsis(COMMAND_COPY["chat.restart"].label)),
    ...permitted("stop-and-close", COMMAND_COPY["chat.stopAndClose"].label),
    ...permitted("new-with-agent", COMMAND_COPY["chat.newWithAgent"].label),
    { id: "next-input", label: COMMAND_COPY["chat.nextNeedingInput"].label },
  ];
}
