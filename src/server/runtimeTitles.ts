// The runtime-owned per-chat title store: the returned view is the only write
// path and fans a changed chatId out to every runtime listener.

import { createChatDisplayStore, type ChatDisplayStore } from "../wire/panelState.js";
import { createEmitter } from "../util/emitter.js";

export type RuntimeTitles = {
  titles: Pick<ChatDisplayStore, "titleOf" | "setTitle">;
  /** Forget one retired chat's title. */
  retire(chatId: string): void;
  onChange(listener: (chatId: string) => void): () => void;
  clearListeners(): void;
};

export function createRuntimeTitles(): RuntimeTitles {
  const store = createChatDisplayStore();
  const listeners = createEmitter<[string]>();
  return {
    titles: {
      titleOf: chatId => store.titleOf(chatId),
      setTitle(chatId, title) {
        const before = store.titleOf(chatId);
        store.setTitle(chatId, title);
        if (before === title) return;
        listeners.emit(chatId);
      },
    },
    retire: chatId => store.retire(chatId),
    onChange: listener => listeners.on(listener),
    clearListeners: () => listeners.clear(),
  };
}
