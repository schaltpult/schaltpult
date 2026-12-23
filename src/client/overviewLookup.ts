// 8F1: the one chat-title lookup over the last host roots snapshot.
// Diagnostics, the stop successor and the socket tail read it.

import type { OverviewSnapshot } from "../agentOverview/contract.js";

/** Click-time membership revalidation against the CURRENT snapshot:
 * a result whose card has gone is inert. */
export function cardById<T extends { chatId: string }>(cards: readonly T[], chatId: string): T | undefined {
  return cards.find(card => card.chatId === chatId);
}

export function chatTitleOf(snapshot: OverviewSnapshot | undefined, chatId: string): string | undefined {
  return snapshot === undefined ? undefined : cardById(snapshot.cards, chatId)?.title;
}
