// The chat registry — a plain `chatId → ChatAggregate` map.
// The (agentName, cwd, sessionId) in-flight
// reservation lives here — see reserveBySession.
// The registry is the chatId authority the panel consults; it never
// captures panel state. All chats apply updates host-side regardless of
// focus; focus only decides what the webview sees.

import { createChatAggregate } from "./chatAggregate.js";
import type { OutEnvelope, ChatAggregate, ChatAggregateArgs } from "./chatTypes.js";
import { createEmitter } from "../util/emitter.js";

export type ChatRegistryEntry = {
  chatId: string;
  agentName: string;
  cwd: string;
  chat: ChatAggregate;
};

export type ChatRegistryChange = {
  entries: ChatRegistryEntry[];
  focusedId: string | undefined;
};

/** Bounded numeric wait (stand-alone callers) or production await-retirement. */
export type ShutdownPolicy = number | { kind: "await-retirement" };

export type RegisterChatArgs = Omit<ChatAggregateArgs, "chatId"> & {
  /** Caller-supplied identity (consent flows pre-issue one); issued when omitted. */
  chatId?: string;
  /** Display name for open-chats rows. */
  agentName: string;
};

export type ChatRegistry = {
  /** Registers a provisional chat: issues the client chatId when
   * omitted, constructs the aggregate; no session/new until first prompt. */
  register(args: RegisterChatArgs): { chatId: string; chat: ChatAggregate };
  get(chatId: string): ChatRegistryEntry | undefined;
  /** Marks the chat focused; the panel replays its snapshot on switch. */
  focus(chatId: string): ChatRegistryEntry | undefined;
  focused(): ChatRegistryEntry | undefined;
  /** Cancels + tears the chat down, removes it, and emits a change event. */
  close(chatId: string): Promise<void>;
  /** Close every chat in parallel.
   *
   * - `{ kind: "await-retirement" }` — production extension shutdown: awaits
   *   every chat's real retirement and creates NO timer. The activation owns
   *   the single effective total deadline.
   * - `number` — stand-alone callers keep a bounded wait; the timer is
   *   referenced while pending and cleared the moment the sweep wins. */
  shutdownAll(policy: ShutdownPolicy): Promise<void>;
  all(): ChatRegistryEntry[];
  /** Did this chat close within the last few seconds? Its views may still send for it. */
  closedRecently(chatId: string): boolean;
  /** Live-entry lookup by session identity — undefined when
   * no open chat owns that (agentName, cwd, sessionId). */
  findBySession(agentName: string, cwd: string, sessionId: string): ChatRegistryEntry | undefined;
  /** Reserve the (agentName, cwd, sessionId) open.
   * Consults live entries AND the in-flight map: a live hit resolves
   * immediately (caller focuses the existing tab — running or crashed alike);
   * a concurrent open awaits the SAME promise, so two rapid clicks on one
   * row spawn exactly one process. The key is released on failure and on
   * settle — an agent-side session-id change re-keys for free (the entry is
   * live under its actual id) and no stale reservation traps a later open. */
  reserveBySession(
    agentName: string,
    cwd: string,
    sessionId: string,
    begin: () => Promise<ChatRegistryEntry>,
  ): Promise<ChatRegistryEntry>;
  /** Change-event seam for open-chats rows; returns an unsubscribe function. */
  onChatsChange(callback: (change: ChatRegistryChange) => void): () => void;
};

/** How long a late command of a closed chat counts as expected. */
const CLOSED_RECENTLY_MS = 10_000;

/** onRetire synchronously revokes per-chat authority before listener delivery. */
export function createChatRegistry(onRetire?: (chatId: string) => void): ChatRegistry {
  const chats = new Map<string, ChatRegistryEntry>();
  const closedAt = new Map<string, number>();
  const sessionInFlight = new Map<string, Promise<ChatRegistryEntry>>();
  const listeners = createEmitter<[ChatRegistryChange]>({ snapshot: false });
  let focusedId: string | undefined;
  let seq = 0;
  const sessionKey = (agentName: string, cwd: string, sessionId: string) =>
    `${agentName}\0${cwd}\0${sessionId}`;

  function notify(): void {
    const change: ChatRegistryChange = { entries: [...chats.values()], focusedId };
    listeners.emit(change);
  }

  return {
    register(args) {
      const chatId = args.chatId ?? `chat-${++seq}`;
      // Fail closed on a colliding caller-supplied chatId: a silent overwrite
      // would drop the registry's only reference to the displaced aggregate
      // and leak its agent process with no teardown path.
      if (args.chatId !== undefined && chats.has(args.chatId)) {
        throw new Error(`chatRegistry.register: chatId "${args.chatId}" already registered`);
      }
      const chat = createChatAggregate({ ...args, chatId });
      chats.set(chatId, { chatId, agentName: args.agentName, cwd: args.cwd, chat });
      notify();
      return { chatId, chat };
    },
    get(chatId) {
      return chats.get(chatId);
    },
    focus(chatId) {
      const entry = chats.get(chatId);
      if (!entry) return undefined;
      focusedId = chatId;
      notify();
      return entry;
    },
    focused() {
      return focusedId === undefined ? undefined : chats.get(focusedId);
    },
    async close(chatId) {
      const entry = chats.get(chatId);
      if (!entry) return;
      if (focusedId === chatId) focusedId = undefined;
      chats.delete(chatId);
      const now = Date.now();
      for (const [id, at] of closedAt) if (now - at > CLOSED_RECENTLY_MS) closedAt.delete(id);
      closedAt.set(chatId, now);
      onRetire?.(chatId);
      notify();
      // Teardown after removal so the change event races no closed-state
      // emission; close() is idempotent so a concurrent duplicate is a no-op.
      await entry.chat.close();
    },
    async shutdownAll(policy) {
      const entries = [...chats.values()];
      chats.clear();
      focusedId = undefined;
      for (const entry of entries) onRetire?.(entry.chatId);
      if (entries.length > 0) notify();
      // Best-effort sweep: an individual close failure must not reject
      // deactivate()'s Thenable as an unhandled rejection.
      // The sweep closes under the "shutdown" retirement reason —
      // kills start synchronously before the budget, tracked to completion.
      const sweep = Promise.allSettled(entries.map((e) => e.chat.close("shutdown")));
      if (typeof policy === "object") {
        // Production path — real retirement completion only; no
        // second timer may resolve the effective shutdown budget early.
        await sweep;
        return;
      }
      let timer: NodeJS.Timeout | undefined;
      const budget = new Promise<void>((resolve) => {
        // Referenced while pending; cleared when the sweep wins.
        timer = setTimeout(resolve, policy);
      });
      try {
        await Promise.race([sweep, budget]);
      } finally {
        if (timer !== undefined) clearTimeout(timer);
      }
    },
    all() {
      return [...chats.values()];
    },
    closedRecently(chatId) {
      const at = closedAt.get(chatId);
      return at !== undefined && Date.now() - at <= CLOSED_RECENTLY_MS;
    },
    findBySession(agentName, cwd, sessionId) {
      for (const entry of chats.values()) {
        if (entry.agentName !== agentName || entry.cwd !== cwd) continue;
        if (entry.chat.state().sessionId === sessionId) return entry;
      }
      return undefined;
    },
    reserveBySession(agentName, cwd, sessionId, begin) {
      const live = this.findBySession(agentName, cwd, sessionId);
      if (live !== undefined) return Promise.resolve(live);
      const key = sessionKey(agentName, cwd, sessionId);
      const pending = sessionInFlight.get(key);
      if (pending !== undefined) return pending;
      // Publish the reservation BEFORE begin() runs so
      // a reentrant open (register → notify → another click) joins this
      // flight instead of spawning a second process. Release is
      // identity-safe: only the published promise may delete its key.
      let settle!: {
        resolve(entry: ChatRegistryEntry): void;
        reject(error: unknown): void;
      };
      const reservation = new Promise<ChatRegistryEntry>(
        (resolve, reject) => {
          settle = { resolve, reject };
        },
      );
      // An unobserved rejection must not crash the host when every awaiter
      // raced away (callers attach their own catch through await).
      reservation.catch(() => { /* each awaiter handles its own rejection; this only marks it handled */ });
      sessionInFlight.set(key, reservation);
      begin().then(
        (entry) => {
          // Re-key on settle is implicit: the entry is live under its ACTUAL
          // session id (an agent-side id change is visible through state()),
          // and the reserved key never outlives the open.
          if (sessionInFlight.get(key) === reservation) {
            sessionInFlight.delete(key);
          }
          settle.resolve(entry);
        },
        (error: unknown) => {
          if (sessionInFlight.get(key) === reservation) {
            sessionInFlight.delete(key); // released — a retry may reserve again
          }
          settle.reject(error);
        },
      );
      return reservation;
    },
    onChatsChange(callback) {
      return listeners.on(callback);
    },
  };
}

// --- Delivery rule: focus + snapshot-replay switching -------------------

export type ChatOpRouter = {
  /** May this aggregate op be delivered to the webview? */
  deliver(env: OutEnvelope): boolean;
  /** Record the rev of the snapshot sent on a focus switch. */
  snapshotted(chatId: string, rev: number): void;
  /** May this child op be delivered to the webview? */
  deliverChild(env: { chatId: string; childId: string; rev: number }): boolean;
  /** Record a child snapshot rev sent on activation. */
  snapshottedChild(chatId: string, childId: string, rev: number): void;
  /** The router owns the single rev space — read a chat's last
   * posted snapshot rev (the R6 no-re-flag bound). */
  revOf(chatId: string): number;
  /** Retirement clears the chat's rev bound (no stale flag suppression). */
  forget(chatId: string): void;
};

/** Live ops reach the webview only for the focused chat AND only when newer
 * than the replayed snapshot (rev <= snapshotRev was already rendered — the
 * switch race never duplicates an op). Unfocused ops stay host-side only. */
export function createChatOpRouter(focusedChatId: () => string | undefined): ChatOpRouter {
  const CHILD_SEP = "\u0000";
  const childKey = (chatId: string, childId: string): string => `${chatId}${CHILD_SEP}${childId}`;
  const snapshotRevs = new Map<string, number>();
  // One rev space per (chatId, childId) owner — a single map with the
  // composite key, so sibling children never share a bound.
  const childSnapshotRevs = new Map<string, number>();
  return {
    deliver(env) {
      if (env.chatId !== focusedChatId()) return false;
      return env.rev > (snapshotRevs.get(env.chatId) ?? 0);
    },
    snapshotted(chatId, rev) {
      snapshotRevs.set(chatId, rev);
    },
    deliverChild(env) {
      if (env.chatId !== focusedChatId()) return false;
      return env.rev > (childSnapshotRevs.get(childKey(env.chatId, env.childId)) ?? 0);
    },
    snapshottedChild(chatId, childId, rev) {
      childSnapshotRevs.set(childKey(chatId, childId), rev);
    },
    revOf(chatId) {
      return snapshotRevs.get(chatId) ?? 0;
    },
    forget(chatId) {
      snapshotRevs.delete(chatId);
      // Map has no prefix delete — iterate the composite keys.
      const prefix = `${chatId}${CHILD_SEP}`;
      for (const key of childSnapshotRevs.keys()) {
        if (key.startsWith(prefix)) childSnapshotRevs.delete(key);
      }
    },
  };
}

// Switcher ordering was replaced by the §5.4 attention
// ranking in src/agentOverview/projection.ts (rankByAttention).
