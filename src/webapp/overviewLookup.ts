// 8F1: the one chat-title lookup over the last host roots snapshot.
// Diagnostics, the stop successor and the socket tail read it.

import type { OverviewSnapshot } from "../agentOverview/contract.js";
import { cardById } from "./shell.js";

export function chatTitleOf(snapshot: OverviewSnapshot | undefined, chatId: string): string | undefined {
  return snapshot === undefined ? undefined : cardById(snapshot.cards, chatId)?.title;
}
