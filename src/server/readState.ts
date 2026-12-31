// The ONE per-(connection, root) read model. A monotonic
// acknowledged-revision watermark plus the earliest unseen append after it.
// Display is not an operation: unread clears only when an ack reaches the
// unseen revisions, so a late ack can never clear newer content.

export type FirstUnseenChange = {
  changed: boolean;
  firstUnseen: { itemId: string; revision: number } | undefined;
};

type UnseenAppend = { itemId: string; revision: number };

type ReadState = {
  ackedRevision: number;
  /** Retained unseen appends in revision order; bounded by maxUnseenPerChat. */
  unseen: UnseenAppend[];
  /** Newest unseen revision, retained or not, so unread survives overflow. */
  latestUnseenRevision: number;
  /** The user marked the chat unread; it stays so until they open it. */
  marked?: true;
};

/** -1 means "never acked"; revisions are non-negative integers. */
const NEVER_ACKED = -1;

function isRevision(revision: number): boolean {
  return Number.isInteger(revision) && revision >= 0;
}

export function createReadStates(options?: { maxUnseenPerChat?: number }) {
  const maxUnseenPerChat = options?.maxUnseenPerChat ?? 10000;
  const states = new Map<string, ReadState>();

  function ensure(chatId: string): ReadState {
    const existing = states.get(chatId);
    if (existing !== undefined) return existing;
    const created: ReadState = {
      ackedRevision: NEVER_ACKED,
      unseen: [],
      latestUnseenRevision: NEVER_ACKED,
    };
    states.set(chatId, created);
    return created;
  }

  function markerOf(state: ReadState | undefined): FirstUnseenChange["firstUnseen"] {
    const first = state?.unseen[0];
    return first === undefined ? undefined : { itemId: first.itemId, revision: first.revision };
  }

  function unreadOf(state: ReadState | undefined): boolean {
    return state !== undefined && (state.marked === true || state.latestUnseenRevision > state.ackedRevision);
  }

  function changeSince(state: ReadState, before: { marker: FirstUnseenChange["firstUnseen"]; unread: boolean }): FirstUnseenChange {
    const marker = markerOf(state);
    const changed = before.marker?.itemId !== marker?.itemId
      || before.marker?.revision !== marker?.revision
      || before.unread !== unreadOf(state);
    return { changed, firstUnseen: marker };
  }

  return {
    noteAppend(chatId: string, revision: number, itemId: string): FirstUnseenChange {
      const state = states.get(chatId);
      const before = { marker: markerOf(state), unread: unreadOf(state) };
      if (!isRevision(revision) || revision <= (state?.ackedRevision ?? NEVER_ACKED)) {
        return { changed: false, firstUnseen: before.marker };
      }
      const next = ensure(chatId);
      // Beyond the cap the append is summarized by latestUnseenRevision only;
      // the retained earliest unseen entry stays the marker.
      if (next.unseen.length < maxUnseenPerChat) next.unseen.push({ itemId, revision });
      next.latestUnseenRevision = Math.max(next.latestUnseenRevision, revision);
      return changeSince(next, before);
    },

    ack(chatId: string, revision: number): FirstUnseenChange {
      const state = states.get(chatId);
      const before = { marker: markerOf(state), unread: unreadOf(state) };
      if (!isRevision(revision)) return { changed: false, firstUnseen: before.marker };
      const next = ensure(chatId);
      if (revision > next.ackedRevision) {
        next.ackedRevision = revision;
        next.unseen = next.unseen.filter((entry) => entry.revision > revision);
      }
      return changeSince(next, before);
    },

    /** An ack does not undo this: the chat may be on the screen right now. */
    markUnread(chatId: string): void {
      ensure(chatId).marked = true;
    },

    /** The user opened the chat, or wrote in it. */
    opened(chatId: string): void {
      delete states.get(chatId)?.marked;
    },

    /** Everything that arrived so far is read, and no mark stays; what comes
     * later is unread again. Answers the chats that lost their first-unseen marker. */
    readAll(): string[] {
      const cleared: string[] = [];
      for (const [chatId, state] of states) {
        if (state.unseen.length > 0) cleared.push(chatId);
        state.ackedRevision = Math.max(state.ackedRevision, state.latestUnseenRevision);
        state.unseen = [];
        delete state.marked;
      }
      return cleared;
    },

    firstUnseen(chatId: string): FirstUnseenChange["firstUnseen"] {
      return markerOf(states.get(chatId));
    },

    unread(chatId: string): boolean {
      return unreadOf(states.get(chatId));
    },

    ackedRevision(chatId: string): number {
      return states.get(chatId)?.ackedRevision ?? NEVER_ACKED;
    },

    /** Every key with a state record. */
    keys(): readonly string[] {
      return [...states.keys()];
    },

    prune(liveChatIds: Iterable<string>): void {
      const live = new Set(liveChatIds);
      for (const chatId of [...states.keys()]) if (!live.has(chatId)) states.delete(chatId);
    },
  };
}

export type ReadStates = ReturnType<typeof createReadStates>;
