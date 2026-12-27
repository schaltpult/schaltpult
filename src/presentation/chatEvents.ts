// What became of a chat since the last look, for "tell me when it is done" in
// every client. Cards carry states, not events, so the watcher compares two
// snapshots; how the user is told is each client's own.

import type { AgentGroupsModel } from "../agentOverview/agentGroups.js";
import type { CardPrimaryState, CardSummary } from "../agentOverview/contract.js";

export type ChatEventKind = "finished" | "failed" | "needs-answer" | "needs-sign-in";
export type ChatEvent = { readonly projectId: string; readonly projectName: string; readonly chatId: string; readonly title: string; readonly kind: ChatEventKind };

export const CHAT_EVENT_TEXT: Readonly<Record<ChatEventKind, string>> = {
  finished: "The agent finished",
  failed: "The agent stopped with an error",
  "needs-answer": "The agent needs your answer",
  "needs-sign-in": "The agent needs a sign-in",
};

type WatchedCard = Pick<CardSummary, "chatId" | "title" | "primary" | "queued" | "pendingRequests">;
/** Two projects may use the same chat id. */
export type WatchedChat = { readonly projectId: string; readonly projectName: string; readonly card: WatchedCard };

/** Every chat the client knows of, for one watcher. */
export function watchedChats(model: AgentGroupsModel): WatchedChat[] {
  return model.groups.flatMap(({ projectId, name: projectName, ...group }) =>
    (group.open ? group.cards : group.rows.map(row => row.card)).map(card => ({ projectId, projectName, card })));
}

/** A question or permission request is open. The state `needs-input` alone does
 * not say so: an agent can wait without asking anything. */
export const chatAsks = (card: Pick<CardSummary, "primary" | "pendingRequests">): boolean =>
  card.primary === "needs-input" && (card.pendingRequests ?? []).length > 0;

type Before = { readonly primary: CardPrimaryState; readonly asks: boolean };
const FAILED: ReadonlySet<CardPrimaryState> = new Set(["crashed", "error"]);

function eventOf({ primary: before, asks }: Before, card: WatchedCard): ChatEventKind | undefined {
  if (chatAsks(card)) return asks ? undefined : "needs-answer";
  if (card.primary === "sign-in-required") return before === card.primary ? undefined : "needs-sign-in";
  const wasBusy = before === "working" || before === "needs-input";
  if (FAILED.has(card.primary)) return wasBusy || before === "cancelling" ? "failed" : undefined;
  // After the user's own cancel the state before is "cancelling": no news.
  // With a message waiting in the queue the next turn starts at once.
  return card.primary === "ready" && wasBusy && (card.queued ?? 0) === 0 ? "finished" : undefined;
}

export type ChatEventWatcher = {
  /** The events since the previous call; a chat seen for the first time has none. */
  observe(chats: readonly WatchedChat[]): ChatEvent[];
};

export function createChatEventWatcher(): ChatEventWatcher {
  let known = new Map<string, Before>();
  return {
    observe(chats) {
      const keyOf = ({ projectId, card }: WatchedChat): string => JSON.stringify([projectId, card.chatId]);
      const events = chats.flatMap(chat => {
        const { card, projectId, projectName } = chat;
        const before = known.get(keyOf(chat));
        const kind = before === undefined ? undefined : eventOf(before, card);
        return kind === undefined ? [] : [{ projectId, projectName, chatId: card.chatId, title: card.title, kind }];
      });
      known = new Map(chats.map(chat => [keyOf(chat), { primary: chat.card.primary, asks: chatAsks(chat.card) }]));
      return events;
    },
  };
}
