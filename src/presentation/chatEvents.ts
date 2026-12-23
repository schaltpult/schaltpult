// What became of a chat since the last look, for "tell me when it is done" in
// every client. Cards carry states, not events, so the watcher compares two
// snapshots; how the user is told is each client's own.

import type { CardPrimaryState, CardSummary } from "../agentOverview/contract.js";

export type ChatEventKind = "finished" | "failed" | "needs-answer";
export type ChatEvent = { readonly chatId: string; readonly title: string; readonly kind: ChatEventKind };

export const CHAT_EVENT_TEXT: Readonly<Record<ChatEventKind, string>> = {
  finished: "The agent finished",
  failed: "The agent stopped with an error",
  "needs-answer": "The agent needs your answer",
};

type WatchedCard = Pick<CardSummary, "chatId" | "title" | "primary" | "queued">;

const ASKING: ReadonlySet<CardPrimaryState> = new Set(["needs-input", "sign-in-required"]);
const FAILED: ReadonlySet<CardPrimaryState> = new Set(["crashed", "error"]);

function eventOf(before: CardPrimaryState, card: WatchedCard): ChatEventKind | undefined {
  if (ASKING.has(card.primary)) return ASKING.has(before) ? undefined : "needs-answer";
  const wasBusy = before === "working" || before === "needs-input";
  if (FAILED.has(card.primary)) return wasBusy || before === "cancelling" ? "failed" : undefined;
  // After the user's own cancel the state before is "cancelling": no news.
  // With a message waiting in the queue the next turn starts at once.
  return card.primary === "ready" && wasBusy && (card.queued ?? 0) === 0 ? "finished" : undefined;
}

export type ChatEventWatcher = {
  /** The events since the previous call; a chat seen for the first time has none. */
  observe(cards: readonly WatchedCard[]): ChatEvent[];
};

export function createChatEventWatcher(): ChatEventWatcher {
  let known = new Map<string, CardPrimaryState>();
  return {
    observe(cards) {
      const events = cards.flatMap(card => {
        const before = known.get(card.chatId);
        const kind = before === undefined ? undefined : eventOf(before, card);
        return kind === undefined ? [] : [{ chatId: card.chatId, title: card.title, kind }];
      });
      known = new Map(cards.map(card => [card.chatId, card.primary]));
      return events;
    },
  };
}
