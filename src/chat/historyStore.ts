// Versioned local session-metadata store over
// workspaceState — titles/first-prompt/activity metadata ONLY, never
// transcripts or message content (stores stay
// display-independent). 50 entries per agentName, trailing-edge debounced
// persistence. vscode-free: everything routes through WorkspaceStateLike.

import type { WorkspaceStateLike } from "../discovery/consent.js";
import { createVersionedWriter, type Latchable, type VersionedWriter } from "../storage/versionedWriter.js";
import { isObjectLike } from "../util/guards.js";
import { noopLog, type Log } from "../util/log.js";


export const HISTORY_STORAGE_KEY = "schaltpult.history";
const HISTORY_VERSION = 1;
/** FirstPrompt stored at ≤120 UTF-16 code units; title shares the cap. */
export const FIRST_PROMPT_CAP = 120;
/** §4.4 performance budget: 50 sessions per agent. */
export const MAX_ENTRIES_PER_AGENT = 50;

/** Metadata-only entry shape (no transcript field may ever land here). */
export type HistoryEntry = {
  agentName: string;
  cwd: string;
  sessionId: string;
  title?: string;
  firstPrompt?: string;
  createdAt: number;
  lastActiveAt: number;
  /** The user keeps this chat at the top of the list. */
  pinned?: true;
};

export type UpsertInput = {
  agentName: string;
  cwd: string;
  sessionId: string;
  title?: string;
  firstPrompt?: string;
};

/** Reconciliation input — pruning happens ONLY when all
 * three flags hold (last page returned without nextCursor, no page errored,
 * and the request carried the cwd filter). */
export type ReconcileInput = {
  agentName: string;
  cwd: string;
  /** Session ids from the page union (order-independent). */
  sessions: Array<{ sessionId: string }>;
  complete: boolean;
  cwdFiltered: boolean;
  errorFree: boolean;
};

/** Injectable timer seam — tests assert the unref; the host never blocks on us. */
export type HistoryTimer = {
  start(callback: () => void, ms: number): NodeJS.Timeout;
  clear(timer: NodeJS.Timeout): void;
};
const defaultTimer: HistoryTimer = {
  start: (cb, ms) => setTimeout(cb, ms),
  clear: (t) => clearTimeout(t),
};

export type HistoryStoreDeps = {
  flushMs: number;
  now?(): number;
  timerFactory?(): HistoryTimer;
  /** Caller-owned failure logging for durable writes. */
  log?: Log;
};

export type HistoryStore = {
  /** Idempotent by (agentName, cwd, sessionId): first write creates, later
   * writes update title/firstPrompt/lastActiveAt in place. */
  upsert(input: UpsertInput): void;
  /** Bump lastActiveAt only (debounced; no-op for an unknown session). */
  activity(agentName: string, cwd: string, sessionId: string): void;
  /** Pin or unpin one session; no activity of it. */
  pin(agentName: string, cwd: string, sessionId: string, pinned: boolean): void;
  /** Remove one row (local-only Forget Session). */
  forget(agentName: string, cwd: string, sessionId: string): void;
  /** Prune local entries absent from a clean sweep's page union.
   * Returns the number pruned; a no-op when any flag is false or nothing
   * local matches the (agentName, cwd) pair. */
  reconcile(input: ReconcileInput): number;
  /** Enforce the 50/agentName cap (also runs inside upsert); pinned ones stay. */
  prune(): void;
  entriesFor(agentName: string, cwd: string): HistoryEntry[];
  /** Rung 3: exact (agentName, cwd, sessionId) entry lookup. */
  entryFor(agentName: string, cwd: string, sessionId: string): HistoryEntry | undefined;
  snapshot(): HistoryEntry[];
  /** Flush any pending debounced write, stop the timer, and await the real
   * durable write (rejects with captured write failures). */
  dispose(): Promise<void>;
};

function capUnits(text: string, cap: number): string {
  return text.length <= cap ? text : text.slice(0, cap);
}

function isEntry(v: unknown): v is HistoryEntry {
  if (!isObjectLike(v)) return false;
  const e = v;
  return (
    typeof e.agentName === "string" &&
    typeof e.cwd === "string" &&
    typeof e.sessionId === "string" &&
    (e.title === undefined || typeof e.title === "string") &&
    (e.firstPrompt === undefined || typeof e.firstPrompt === "string") &&
    (e.pinned === undefined || e.pinned === true) &&
    typeof e.createdAt === "number" &&
    typeof e.lastActiveAt === "number"
  );
}

/** Defensive read: unknown version or garbage shape → []. */
function readEntries(state: WorkspaceStateLike): HistoryEntry[] {
  const raw = state.get(HISTORY_STORAGE_KEY);
  if (!isObjectLike(raw)) return [];
  const shape = raw;
  if (shape.version !== HISTORY_VERSION || !Array.isArray(shape.entries)) return [];
  // Belt-and-braces re-cap at the read boundary: upsert caps on the
  // write path, but a tampered or legacy blob can hold over-length strings —
  // bound every read surface (entryFor/entriesFor/snapshot) here.
  return shape.entries.filter(isEntry).map((e) => ({
    ...e,
    ...(e.title !== undefined ? { title: capUnits(e.title, FIRST_PROMPT_CAP) } : {}),
    ...(e.firstPrompt !== undefined ? { firstPrompt: capUnits(e.firstPrompt, FIRST_PROMPT_CAP) } : {}),
  }));
}

export function createHistoryStore(state: WorkspaceStateLike, deps: HistoryStoreDeps): HistoryStore & Latchable {
  const now = deps.now ?? (() => Date.now());
  const timer = deps.timerFactory ? deps.timerFactory() : defaultTimer;
  const writer: VersionedWriter = createVersionedWriter({
    update: (key, value) => state.update(key, value),
    log: deps.log ?? noopLog,
  });
  let entries: HistoryEntry[] = readEntries(state);
  let flushTimer: NodeJS.Timeout | undefined;
  let dirty = false;

  const indexOf = (agentName: string, cwd: string, sessionId: string): number =>
    entries.findIndex(
      (e) => e.agentName === agentName && e.cwd === cwd && e.sessionId === sessionId,
    );

  function persist(): void {
    dirty = false;
    writer.write(HISTORY_STORAGE_KEY, { version: HISTORY_VERSION, entries });
  }

  /** Trailing-edge debounce: one state.update per flushMs window, never one
   * per event. The timer is unref'd so it never holds the host open. */
  function schedule(): void {
    dirty = true;
    if (flushTimer !== undefined) return;
    flushTimer = timer.start(() => {
      flushTimer = undefined;
      if (dirty) persist();
    }, deps.flushMs);
    flushTimer.unref?.();
  }

  return {
    upsert(input) {
      const at = now();
      const i = indexOf(input.agentName, input.cwd, input.sessionId);
      if (i >= 0) {
        const existing = entries[i];
        entries[i] = {
          ...existing,
          ...(input.title !== undefined ? { title: capUnits(input.title, FIRST_PROMPT_CAP) } : {}),
          ...(input.firstPrompt !== undefined ? { firstPrompt: capUnits(input.firstPrompt, FIRST_PROMPT_CAP) } : {}),
          lastActiveAt: at,
        };
        schedule();
        return;
      }
      entries.push({
        agentName: input.agentName,
        cwd: input.cwd,
        sessionId: input.sessionId,
        ...(input.title !== undefined ? { title: capUnits(input.title, FIRST_PROMPT_CAP) } : {}),
        ...(input.firstPrompt !== undefined ? { firstPrompt: capUnits(input.firstPrompt, FIRST_PROMPT_CAP) } : {}),
        createdAt: at,
        lastActiveAt: at,
      });
      this.prune();
      schedule();
    },
    activity(agentName, cwd, sessionId) {
      const i = indexOf(agentName, cwd, sessionId);
      if (i < 0) return;
      entries[i] = { ...entries[i], lastActiveAt: now() };
      schedule();
    },
    pin(agentName, cwd, sessionId, pinned) {
      if (indexOf(agentName, cwd, sessionId) < 0) {
        if (!pinned) return;
        this.upsert({ agentName, cwd, sessionId });
      }
      const i = indexOf(agentName, cwd, sessionId);
      const { pinned: _, ...entry } = entries[i]!;
      entries[i] = pinned ? { ...entry, pinned: true } : entry;
      schedule();
    },
    forget(agentName, cwd, sessionId) {
      const i = indexOf(agentName, cwd, sessionId);
      if (i < 0) return;
      entries.splice(i, 1);
      schedule();
    },
    reconcile(input) {
      if (!input.complete || !input.cwdFiltered || !input.errorFree) return 0;
      const remote = new Set(input.sessions.map((s) => s.sessionId));
      const before = entries.length;
      entries = entries.filter(
        (e) => !(e.agentName === input.agentName && e.cwd === input.cwd) || remote.has(e.sessionId),
      );
      const pruned = before - entries.length;
      if (pruned > 0) schedule();
      return pruned;
    },
    prune() {
      const byAgent = new Map<string, HistoryEntry[]>();
      const keep = new Set<HistoryEntry>();
      for (const e of entries) {
        if (e.pinned === true) { keep.add(e); continue; }
        const list = byAgent.get(e.agentName) ?? [];
        list.push(e);
        byAgent.set(e.agentName, list);
      }
      for (const list of byAgent.values()) {
        list.sort((a, b) => a.createdAt - b.createdAt);
        for (const e of list.slice(-MAX_ENTRIES_PER_AGENT)) keep.add(e);
      }
      entries = entries.filter((e) => keep.has(e));
    },
    entriesFor(agentName, cwd) {
      return entries
        .filter((e) => e.agentName === agentName && e.cwd === cwd)
        .map((e) => ({ ...e }));
    },
    entryFor(agentName, cwd, sessionId) {
      const i = indexOf(agentName, cwd, sessionId);
      return i < 0 ? undefined : { ...entries[i] };
    },
    snapshot() {
      return entries.map((e) => ({ ...e }));
    },
    latch() {
      if (flushTimer !== undefined) {
        timer.clear(flushTimer);
        flushTimer = undefined;
      }
      dirty = false;
      writer.latch();
    },
    async dispose() {
      if (flushTimer !== undefined) {
        timer.clear(flushTimer);
        flushTimer = undefined;
      }
      if (dirty) persist();
      await writer.flush();
    },
  };
}

/** Narrow recorder seam handed to the panel (host paths: session/new,
 * first prompt, custom title, session-title, activity). The panel stays
 * ignorant of storage; the store stays ignorant of the panel. */
export type HistoryRecorder = {
  onSessionNew(agentName: string, cwd: string, sessionId: string, firstPrompt?: string): void;
  onTitle(agentName: string, cwd: string, sessionId: string, title: string): void;
  onActivity(agentName: string, cwd: string, sessionId: string): void;
  /** A session-gone load/resume prunes the local entry. */
  forget?(agentName: string, cwd: string, sessionId: string): void;
  onPin?(agentName: string, cwd: string, sessionId: string, pinned: boolean): void;
  isPinned?(agentName: string, cwd: string, sessionId: string): boolean;
  /** A prompt went out to the agent. */
  onPrompt?(agentName: string, cwd: string, sessionId: string, text: string): void;
  /** Rung 3: persisted-title read for the overview projection. */
  titleOf?(agentName: string, cwd: string, sessionId: string): string | undefined;
};

export function createHistoryRecorder(store: HistoryStore): HistoryRecorder {
  return {
    onSessionNew: (agentName, cwd, sessionId, firstPrompt) =>
      store.upsert({ agentName, cwd, sessionId, ...(firstPrompt !== undefined ? { firstPrompt } : {}) }),
    onTitle: (agentName, cwd, sessionId, title) => store.upsert({ agentName, cwd, sessionId, title }),
    onActivity: (agentName, cwd, sessionId) => store.activity(agentName, cwd, sessionId),
  };
}
