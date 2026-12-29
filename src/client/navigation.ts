// The renderer-owned navigation epoch: one outstanding selection request per tab.

/** One outstanding selection request. The epoch is monotonic per tab. */
type NavigationRequest = { readonly chatId: string; readonly epoch: number };

/** Every change of the outstanding request: a new request supersedes the old,
 * a release gives it up, and a settle confirms a presented chat. */
type NavigationChange =
  | { readonly kind: "requested"; readonly request: NavigationRequest }
  | { readonly kind: "settled"; readonly request: NavigationRequest }
  | { readonly kind: "released" };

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
  /** Observe request, release and settle changes in order. */
  subscribe(listener: (change: NavigationChange) => void): () => void;
};

export function createNavigation(): ShellNavigation {
  let epoch = 0;
  let pending: NavigationRequest | undefined;
  const listeners = new Set<(change: NavigationChange) => void>();
  const notify = (change: NavigationChange): void => {
    for (const listener of [...listeners]) listener(change);
  };
  return {
    pending: () => pending,
    requestedChatId: () => pending?.chatId,
    request(chatId) {
      pending = { chatId, epoch: ++epoch };
      notify({ kind: "requested", request: pending });
      return pending;
    },
    release() {
      const had = pending !== undefined;
      pending = undefined;
      if (had) notify({ kind: "released" });
    },
    accepts(chatId) {
      return pending === undefined || pending.chatId === chatId;
    },
    settle(chatId) {
      if (pending === undefined || pending.chatId !== chatId) return false;
      const request = pending;
      pending = undefined;
      notify({ kind: "settled", request });
      return true;
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
  };
}
