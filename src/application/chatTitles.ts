// Chat title and pin policy: the local title, its history persistence and the
// agent-side session title (session/set_title) handshake.
//
// The local title applies at once and is persisted for the Agents tree; the
// agent is asked to store it too. Once it did, the session title carries the
// name and the local one is dropped, so a later rename on the agent's side shows.

import type { ChatServiceDeps, ChatTitles } from "./chatServiceTypes.js";

export type ChatTitleDeps = Pick<ChatServiceDeps, "registry" | "history">;

/** `chat/rename`: the one rename of both hosts. `titles` is the host's own title store. */
export function renameChat(chatId: string, title: string, titles: ChatTitles, deps: ChatTitleDeps): void {
    const trimmed = title.trim();
    titles.setTitle(chatId, trimmed);
    const entry = deps.registry.get(chatId);
    if (entry === undefined || trimmed.length === 0) return;
    const sessionId = entry.chat.state().sessionId;
    if (sessionId !== undefined) deps.history?.onTitle(entry.agentName, entry.cwd, sessionId, trimmed);
    const persistPreSessionLocal = sessionId !== undefined
      ? undefined
      : (localTitle: string): void => {
          const establishedSessionId = entry.chat.state().sessionId;
          if (establishedSessionId === undefined || titles.titleOf(chatId) !== localTitle) return;
          deps.history?.onTitle(entry.agentName, entry.cwd, establishedSessionId, localTitle);
        };
    entry.chat.setSessionTitle(trimmed, (result) => {
      if (result.kind === "stored") {
        // Keep the local title up until the session title is used, so no
        // projection in between falls back to the old name.
        const shown = titles.titleOf(chatId);
        if (shown !== trimmed && shown !== result.title) return;
        titles.setTitle(chatId, result.title);
        return () => {
          // A newer rename may already have replaced the local title.
          if (titles.titleOf(chatId) === result.title) titles.setTitle(chatId, undefined);
        };
      }
      persistPreSessionLocal?.(result.title);
    });
}

/** Keep a chat at the top; remembered for its session. False without one. */
export function pinChat(chatId: string, pinned: boolean, deps: ChatTitleDeps): boolean {
    const entry = deps.registry.get(chatId);
    const sessionId = entry?.chat.state().sessionId;
    if (entry === undefined || sessionId === undefined || deps.history?.onPin === undefined) return false;
    deps.history.onPin(entry.agentName, entry.cwd, sessionId, pinned);
    return true;
}
