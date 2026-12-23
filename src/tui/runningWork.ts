import type { CardSummary } from "../agentOverview/contract.js";

/** Would stopping the server interrupt something in this chat? */
export function hasWork(card: CardSummary): boolean {
  return card.primary === "working" || card.primary === "needs-input" || card.primary === "cancelling"
    || (card.background ?? 0) > 0 || (card.queued ?? 0) > 0;
}
