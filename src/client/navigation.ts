// The renderer-owned navigation epoch: one outstanding selection request per tab.

/** One outstanding selection request. The epoch is monotonic per tab. */
export type NavigationRequest = { readonly chatId: string; readonly epoch: number };

/**
 * The renderer owns the only navigation epoch. An explicit activation records
 * the chat the shell expects; a `show-chat` for any other chat is a stale
 * completion and the frame is dropped. A host-chosen presentation (initial
 * focus, stop successor, next input) is accepted when nothing is outstanding —
 * the server stays the authority for what is presented.
 */
export type ShellNavigation = {
  pending(): NavigationRequest | undefined;
  requestedChatId(): string | undefined;
  /** Record an explicit selection request and return the new epoch. */
  request(chatId: string): NavigationRequest;
  /** Forget the outstanding request: the host chooses the presented chat. */
  release(): void;
  /** May the host frame for `chatId` be applied at all? */
  accepts(chatId: string): boolean;
  /** Apply-and-clear: true exactly when the frame settles the request. */
  settle(chatId: string): boolean;
};

export function createNavigation(): ShellNavigation {
  let epoch = 0;
  let pending: NavigationRequest | undefined;
  return {
    pending: () => pending,
    requestedChatId: () => pending?.chatId,
    request(chatId) {
      pending = { chatId, epoch: ++epoch };
      return pending;
    },
    release() {
      pending = undefined;
    },
    accepts(chatId) {
      return pending === undefined || pending.chatId === chatId;
    },
    settle(chatId) {
      if (pending === undefined || pending.chatId !== chatId) return false;
      pending = undefined;
      return true;
    },
  };
}
