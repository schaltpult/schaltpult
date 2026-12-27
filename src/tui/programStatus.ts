// What this program tells the terminal about itself (OSC 7501), so that a tab
// or window list can show that an agent works or waits for the user.

import type { ProgramStatus } from "@earendil-works/pi-tui";
import type { AgentGroupsModel } from "../agentOverview/agentGroups.js";
import type { CardSummary } from "../agentOverview/contract.js";
import type { ProjectCard } from "../agentOverview/projectFeed.js";
import { chatAsks, type ChatEvent, type WatchedChat } from "../presentation/chatEvents.js";

const chats = (count: number): string => `${count} ${count === 1 ? "chat" : "chats"}`;

export type StatusCard = { readonly asks: boolean; readonly signIn: boolean; readonly working: boolean };

/** The chat on the screen, or the subagent. */
export type StatusView = {
  readonly chatId: string;
  readonly childId?: string;
  /** The user looks at it: its question needs no second sign. */
  readonly watched: boolean;
  /** No question is left on it, although the server has not said so yet. */
  readonly answered: boolean;
};

function statusOf(card: Pick<ProjectCard, "primary" | "pendingRequests">, children: readonly { readonly childId: string; readonly asks?: true; readonly historical?: true }[], view?: StatusView): StatusCard {
  const settled = view !== undefined && (view.watched || view.answered);
  const chatSettled = settled && view.childId === undefined;
  const asked = chatAsks(card);
  return {
    asks: !chatSettled && (asked || children.some(child => child.asks === true && child.historical !== true && !(settled && child.childId === view.childId))),
    signIn: card.primary === "sign-in-required" && !(view?.watched === true && view.childId === undefined),
    // An agent can say that it waits without asking anything: its turn goes on.
    working: card.primary === "working" || card.primary === "cancelling" || (card.primary === "needs-input" && (!asked || (chatSettled && !view.watched))),
  };
}

/** The chats of all projects. */
export function statusCards(model: AgentGroupsModel, view?: StatusView): StatusCard[] {
  return model.groups.flatMap(group => group.open
    ? group.cards.map((card: CardSummary) => statusOf(card, card.children ?? [], card.chatId === view?.chatId ? view : undefined))
    : group.rows.map(({ card }) => statusOf(card, card.activeChildren ?? [])));
}

/** The turns that ended since the user was last here. */
export type EndedTurns = { readonly finished: number; readonly failed: number };
const NONE_ENDED: EndedTurns = { finished: 0, failed: 0 };

export type FinishedTurns = {
  note(events: readonly ChatEvent[], chats: readonly WatchedChat[]): void;
  /** The user pressed a key or came back to the window. */
  seen(): void;
  count(): EndedTurns;
};

export function createFinishedTurns(): FinishedTurns {
  const keyOf = (projectId: string, chatId: string): string => JSON.stringify([projectId, chatId]);
  const ended = new Map<string, "finished" | "failed">();
  return {
    note(events, chats) {
      for (const { kind, projectId, chatId } of events) if (kind === "finished" || kind === "failed") ended.set(keyOf(projectId, chatId), kind);
      // A chat that works again, was repaired, or is gone, has no end to show.
      const states = new Map(chats.map(({ projectId, card }) => [keyOf(projectId, card.chatId), card.primary]));
      for (const [key, kind] of ended) {
        const state = states.get(key);
        if (kind === "finished" ? state !== "ready" : state !== "crashed" && state !== "error") ended.delete(key);
      }
    },
    seen() { ended.clear(); },
    count() {
      const failed = [...ended.values()].filter(kind => kind === "failed").length;
      return { finished: ended.size - failed, failed };
    },
  };
}

/** `blocked` only for an open question or permission request, or a sign-in: terminals call the
 * user for it. Counts only: titles and questions stay inside the window. */
export function programStatus(cards: readonly StatusCard[], { finished, failed }: EndedTurns = NONE_ENDED): ProgramStatus {
  const app = "schaltpult";
  const count = (of: keyof StatusCard): number => cards.filter(card => card[of]).length;
  const asking = count("asks");
  const signIn = count("signIn");
  const working = count("working");
  if (asking > 0) return { state: "blocked", app, message: `${chats(asking)} need${asking === 1 ? "s" : ""} your answer` };
  if (signIn > 0) return { state: "blocked", app, kind: "auth", message: `${chats(signIn)} need${signIn === 1 ? "s" : ""} a sign-in` };
  if (working > 0) return { state: "working", app, message: `${chats(working)} working` };
  if (failed > 0) return { state: "error", app, message: `${chats(failed)} failed` };
  if (finished > 0) return { state: "done", app, message: `${chats(finished)} finished` };
  return { state: "idle", app };
}
