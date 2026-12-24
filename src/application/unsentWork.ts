// What each live chat has unsent (drafts of every view, queued and scheduled
// rows), kept in the host's unsent store, and what comes back when a session is
// opened again. Nothing here ever sends: rows come back paused or held.

import type { ChatRegistry } from "../chat/chatRegistry.js";
import type { UnsentRow } from "../chat/promptQueue.js";
import type { UnsentEntry, UnsentStore } from "../chat/unsentStore.js";
import type { ChatDisplayStore } from "../wire/panelState.js";

type LiveChat = {
  readonly agentName: string;
  readonly cwd: string;
  /** The session being opened, until the chat reports its own. */
  sessionId?: string;
  rows: readonly UnsentRow[];
  /** Per view (a tab, the panel), oldest change first. */
  readonly drafts: Map<string, string>;
  /** A draft that came back and that no view has shown yet. */
  restored?: string;
  /** The published entries, to publish only a change. */
  published: string;
};

export type UnsentWork = {
  /** A chat was registered; `sessionId` when it opens an existing session. */
  opened(chatId: string, sessionId?: string): void;
  /** The chat's queue changed. */
  rowsChanged(chatId: string): void;
  /** The chat may have got its session. */
  stateChanged(chatId: string): void;
  /** A view's draft for a chat; "" = none. */
  noteDraft(chatId: string, viewId: string, text: string): void;
  /** Put a restored draft into a view that is about to show the chat, never over its text. */
  claimDraft(chatId: string, display: Pick<ChatDisplayStore, "draftOf" | "setDraft">): void;
  /** `text` goes to the agent next: await the promise, if any, first. */
  beforeHandOver(chatId: string, text: string): Promise<void> | undefined;
  /** The session does not exist any more; its texts wait for a new chat. */
  sessionGone(chatId: string): void;
  /** The chat never came up: everything waits again. */
  failed(chatId: string): void;
};

export function createUnsentWork(deps: {
  store: UnsentStore;
  registry: Pick<ChatRegistry, "get">;
  /** Put rows back into the chat's queue. */
  restoreRows(chatId: string, rows: readonly UnsentRow[]): void;
}): UnsentWork & { chatsChanged(liveIds: ReadonlySet<string>): void } {
  const chats = new Map<string, LiveChat>();

  function entriesOf(chat: LiveChat): UnsentEntry[] {
    const base = {
      agentName: chat.agentName, cwd: chat.cwd,
      ...(chat.sessionId !== undefined ? { sessionId: chat.sessionId } : {}),
    };
    const draft = [...chat.drafts.values()].at(-1);
    return [
      ...(draft !== undefined || chat.rows.length > 0 ? [{ ...base, ...(draft !== undefined ? { draft } : {}), rows: chat.rows }] : []),
      // Last: the draft of a view is newer and wins when both wait for one session.
      ...(chat.restored !== undefined ? [{ ...base, draft: chat.restored, rows: [] }] : []),
    ];
  }
  function publish(chatId: string, chat: LiveChat): void {
    const entries = entriesOf(chat);
    const next = JSON.stringify(entries);
    if (next === chat.published) return;
    chat.published = next;
    deps.store.put(chatId, entries);
  }

  function rowsChanged(chatId: string): void {
    const chat = chats.get(chatId);
    const rows = deps.registry.get(chatId)?.chat.unsentRows();
    if (chat === undefined || rows === undefined) return;
    chat.rows = rows;
    publish(chatId, chat);
  }

  return {
    opened(chatId, sessionId) {
      const entry = deps.registry.get(chatId);
      if (entry === undefined) return;
      const { agentName, cwd } = entry;
      const back = deps.store.take(agentName, cwd, sessionId);
      const chat: LiveChat = {
        agentName, cwd, rows: back?.rows ?? [], drafts: new Map(), published: "[]",
        ...(sessionId !== undefined ? { sessionId } : {}),
        ...(back?.draft !== undefined ? { restored: back.draft } : {}),
      };
      chats.set(chatId, chat);
      publish(chatId, chat);
      if (chat.rows.length === 0) return;
      deps.restoreRows(chatId, chat.rows);
      rowsChanged(chatId); // a row without text does not come back
    },
    rowsChanged,
    stateChanged(chatId) {
      const chat = chats.get(chatId);
      const sessionId = deps.registry.get(chatId)?.chat.state().sessionId;
      if (chat === undefined || sessionId === undefined || sessionId === chat.sessionId) return;
      chat.sessionId = sessionId;
      publish(chatId, chat);
    },
    noteDraft(chatId, viewId, text) {
      const chat = chats.get(chatId);
      if (chat === undefined || (chat.drafts.get(viewId) ?? "") === text) return;
      chat.drafts.delete(viewId); // the newest change goes last
      if (text.trim() !== "") chat.drafts.set(viewId, text);
      publish(chatId, chat);
    },
    claimDraft(chatId, display) {
      const chat = chats.get(chatId);
      if (chat?.restored === undefined || display.draftOf(chatId) !== "") return;
      const text = chat.restored;
      chat.restored = undefined;
      display.setDraft(chatId, text); // noted as this view's draft
      publish(chatId, chat);
    },
    beforeHandOver(chatId, text) {
      const chat = chats.get(chatId);
      if (chat === undefined) return undefined;
      // The view clears its draft with the answer to the send; do not wait for it.
      for (const [viewId, draft] of chat.drafts) if (draft === text) chat.drafts.delete(viewId);
      publish(chatId, chat);
      return deps.store.settled();
    },
    sessionGone(chatId) {
      const chat = chats.get(chatId);
      if (chat === undefined) return;
      chat.sessionId = undefined;
      publish(chatId, chat);
    },
    failed(chatId) {
      const chat = chats.get(chatId);
      if (chat === undefined) return;
      chats.delete(chatId);
      deps.store.giveBack(chatId, entriesOf(chat));
    },
    chatsChanged(liveIds) {
      for (const [chatId, chat] of chats) {
        if (liveIds.has(chatId)) continue;
        // Closed: its queue and drafts are discarded, but nobody saw this one.
        chats.delete(chatId);
        chat.drafts.clear();
        chat.rows = [];
        deps.store.giveBack(chatId, entriesOf(chat));
      }
    },
  };
}
