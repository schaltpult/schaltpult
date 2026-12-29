// "Next needing input" over several projects. After a switch the open project
// is another one and comes first in the list, so the round remembers what it
// visited; otherwise it would jump between two projects forever.

import type { AgentGroupsModel } from "../agentOverview/agentGroups.js";
import { isWaitingState } from "../agentOverview/projection.js";
import type { KeyValueStore } from "./ports.js";

export type WaitingEntry = { readonly projectId: string; readonly chatId: string; readonly childId?: string };

/** Of this tab, across a page load. */
export const INPUT_ROUND_KEY = "schaltpult.inputRound";

const keyOf = ({ projectId, chatId, childId }: WaitingEntry): string => JSON.stringify(childId === undefined ? [projectId, chatId] : [projectId, chatId, childId]);

/** The open project first, then the others in the order of the pane. */
export function waitingEntries(model: AgentGroupsModel): WaitingEntry[] {
  const own: WaitingEntry[] = [];
  const others: WaitingEntry[] = [];
  for (const group of model.groups) {
    const { projectId } = group;
    const chats = group.open
      ? group.cards.map(card => ({ card, children: (card.children ?? []).filter(child => child.idleGroup === undefined) }))
      : group.rows.map(({ card }) => ({ card, children: card.activeChildren ?? [] }));
    for (const { card: { chatId, primary }, children } of chats) {
      const into = group.open ? own : others;
      if (isWaitingState(primary)) into.push({ projectId, chatId });
      for (const child of children) if (child.needsInput) into.push({ projectId, chatId, childId: child.childId });
    }
  }
  return [...own, ...others];
}

type InputRound = {
  /** The entry to open now; undefined: nothing waits but what is displayed. */
  next(entries: readonly WaitingEntry[], displayed: WaitingEntry | undefined): WaitingEntry | undefined;
};

export function createInputRound(storage: KeyValueStore): InputRound {
  function read(): string[] {
    try {
      const stored: unknown = JSON.parse(storage.getItem(INPUT_ROUND_KEY) ?? "[]");
      return Array.isArray(stored) ? stored.filter((key): key is string => typeof key === "string") : [];
    } catch {
      return [];
    }
  }
  return {
    next(entries, displayed) {
      const shown = displayed === undefined ? undefined : keyOf(displayed);
      const waiting = new Set(entries.map(keyOf));
      // An answered entry is forgotten: when it waits again it is new.
      const visited = new Set(read().filter(key => waiting.has(key)));
      if (shown !== undefined && waiting.has(shown)) visited.add(shown);
      let open = entries.filter(entry => !visited.has(keyOf(entry)));
      if (open.length === 0) {
        visited.clear();
        if (shown !== undefined && waiting.has(shown)) visited.add(shown);
        open = entries.filter(entry => keyOf(entry) !== shown);
      }
      const at = entries.findIndex(entry => keyOf(entry) === shown);
      const found = open.find(entry => entries.indexOf(entry) > at) ?? open[0];
      if (found !== undefined) visited.add(keyOf(found));
      try {
        storage.setItem(INPUT_ROUND_KEY, JSON.stringify([...visited]));
      } catch { /* the round starts over after a switch */ }
      return found;
    },
  };
}
