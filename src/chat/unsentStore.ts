// The unsent messages of one project: the drafts and queues of its chats, so
// that they survive a restart of the server or of VS Code. Only text, only in
// the host's own storage, never in a log. The live chats' entries are what a
// crash would lose; the rest waits for its session, or for a new chat.

import type { WorkspaceStateLike } from "../discovery/consent.js";
import { createVersionedWriter, type Latchable } from "../storage/versionedWriter.js";
import { fieldsOf, isPlainObject } from "../util/guards.js";
import { noopLog, type Log } from "../util/log.js";
import type { UnsentRow } from "./promptQueue.js";

export const UNSENT_STORAGE_KEY = "schaltpult.unsent";
const VERSION = 1;
const FLUSH_MS = 1_000;
/** The oldest entries go first when there is more. */
export const MAX_UNSENT_ENTRIES = 100;
export const MAX_UNSENT_CHARS = 1_000_000;

export type UnsentEntry = {
  readonly agentName: string;
  readonly cwd: string;
  /** Absent for a chat that never got a session. */
  readonly sessionId?: string;
  readonly draft?: string;
  readonly rows: readonly UnsentRow[];
};
type StoredEntry = UnsentEntry & { readonly at: number };

export type UnsentStore = Latchable & {
  /** What live chat `chatId` has unsent now; none removes it. */
  put(chatId: string, entries: readonly UnsentEntry[]): void;
  /** Remove and return what waits for this session, or for a new chat. */
  take(agentName: string, cwd: string, sessionId?: string): { draft?: string; rows: UnsentRow[] } | undefined;
  /** The chat ended without having shown these: they wait again. */
  giveBack(chatId: string, entries: readonly UnsentEntry[]): void;
  forget(agentName: string, cwd: string, sessionId: string): void;
  /** The setting may have changed: off removes what is saved. */
  settingChanged(): void;
  /** Resolves once the saved copy matches; undefined when it already does. */
  settled(): Promise<void> | undefined;
  /** An orderly end: save what there is now and ignore everything after, since
   * the chats that close next empty their queues. */
  close(): Promise<void>;
  flush(): Promise<void>;
};

function rowOf(value: unknown): UnsentRow | undefined {
  if (!isPlainObject(value) || typeof value.text !== "string") return undefined;
  const { text, missing, sendAt } = value;
  return {
    text,
    ...(Number.isSafeInteger(missing) && (missing as number) > 0 ? { missing: missing as number } : {}),
    ...(Number.isSafeInteger(sendAt) && (sendAt as number) > 0 ? { sendAt: sendAt as number } : {}),
  };
}
function entryOf(value: unknown): StoredEntry | undefined {
  if (!isPlainObject(value) || typeof value.agentName !== "string" || typeof value.cwd !== "string" || typeof value.at !== "number") return undefined;
  const rows = Array.isArray(value.rows) ? value.rows.map(rowOf).filter(row => row !== undefined) : [];
  const draft = typeof value.draft === "string" && value.draft !== "" ? value.draft : undefined;
  if (rows.length === 0 && draft === undefined) return undefined;
  return {
    agentName: value.agentName, cwd: value.cwd, at: value.at, rows,
    ...(typeof value.sessionId === "string" ? { sessionId: value.sessionId } : {}),
    ...(draft !== undefined ? { draft } : {}),
  };
}
function sizeOf(entry: UnsentEntry): number {
  return entry.rows.reduce((sum, row) => sum + row.text.length, entry.draft?.length ?? 0);
}
/** Newest first, within the limits. One that does not fit leaves its room to the older ones. */
function bounded(entries: readonly StoredEntry[], leftOut: (entry: StoredEntry) => void): StoredEntry[] {
  let chars = 0;
  let count = 0;
  return [...entries].sort((a, b) => b.at - a.at).filter(entry => {
    const size = sizeOf(entry);
    if (count >= MAX_UNSENT_ENTRIES || chars + size > MAX_UNSENT_CHARS) {
      leftOut(entry);
      return false;
    }
    count += 1;
    chars += size;
    return true;
  });
}

export function createUnsentStore(state: WorkspaceStateLike, deps: {
  enabled(): boolean;
  log?: Log;
  now?(): number;
  flushMs?: number;
}): UnsentStore {
  const now = deps.now ?? Date.now;
  const log = deps.log ?? noopLog;
  const writer = createVersionedWriter({ update: (key, value) => state.update(key, value), log });
  const reported = new Set<string>();
  /** Said once per session: a live chat is saved again with every change. Never its text. */
  function leftOut(entry: StoredEntry): void {
    const key = JSON.stringify([entry.agentName, entry.cwd, entry.sessionId]);
    if (reported.has(key)) return;
    reported.add(key);
    log.warn(`unsent messages: ${sizeOf(entry)} characters of ${entry.agentName}, session ${entry.sessionId ?? "(none yet)"}, are not saved: the limit is ${MAX_UNSENT_ENTRIES} chats and ${MAX_UNSENT_CHARS} characters`);
  }
  const stored = fieldsOf(state.get(UNSENT_STORAGE_KEY));
  let waiting: StoredEntry[] = stored.version === VERSION && Array.isArray(stored.entries)
    ? bounded(stored.entries.map(entryOf).filter(entry => entry !== undefined), leftOut) : [];
  const live = new Map<string, readonly StoredEntry[]>();
  /** The content of the last write handed to the writer. */
  let written = JSON.stringify(waiting);
  let writing: Promise<unknown> | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let dirty = false;
  let closed = false;

  function save(): void {
    if (timer !== undefined) clearTimeout(timer);
    timer = undefined;
    if (!dirty) return;
    dirty = false;
    const entries = deps.enabled() ? bounded([...waiting, ...[...live.values()].flat()], leftOut) : [];
    const content = JSON.stringify(entries);
    if (content === written) return;
    written = content;
    const write = writer.write(UNSENT_STORAGE_KEY, { version: VERSION, entries }).then(result => {
      // The saved copy is unknown now: the next change writes in any case.
      if (!result.ok && written === content) written = "";
      if (writing === write) writing = undefined;
    });
    writing = write;
  }
  function changed(): void {
    if (closed) return;
    dirty = true;
    if (timer !== undefined) return;
    timer = setTimeout(save, deps.flushMs ?? FLUSH_MS);
    timer.unref?.();
  }
  const stamp = (entries: readonly UnsentEntry[]): StoredEntry[] => entries.map(entry => ({ ...entry, at: now() }));
  function settingChanged(): void {
    if (deps.enabled()) return changed();
    waiting = [];
    changed();
    save();
  }

  return {
    put(chatId, entries) {
      if (entries.length === 0) {
        if (!live.delete(chatId)) return;
      } else {
        live.set(chatId, stamp(entries));
      }
      changed();
    },
    take(agentName, cwd, sessionId) {
      const matches = waiting.filter(entry => entry.agentName === agentName && entry.cwd === cwd && entry.sessionId === sessionId)
        .sort((a, b) => b.at - a.at);
      // A new chat takes over one earlier chat; a session gets all of its own.
      const taken = sessionId === undefined ? matches.slice(0, 1) : matches;
      if (taken.length === 0) return undefined;
      const draft = taken.find(entry => entry.draft !== undefined);
      const rows = [...taken].reverse().flatMap(entry => entry.rows);
      const left = taken.filter(entry => entry !== draft && entry.draft !== undefined).map(entry => ({ ...entry, rows: [] }));
      waiting = [...waiting.filter(entry => !taken.includes(entry)), ...left];
      changed();
      return { rows, ...(draft?.draft !== undefined ? { draft: draft.draft } : {}) };
    },
    giveBack(chatId, entries) {
      live.delete(chatId);
      if (deps.enabled()) waiting = bounded([...waiting, ...stamp(entries)], leftOut);
      changed();
    },
    forget(agentName, cwd, sessionId) {
      const kept = waiting.filter(entry => entry.agentName !== agentName || entry.cwd !== cwd || entry.sessionId !== sessionId);
      if (kept.length === waiting.length) return;
      waiting = kept;
      changed();
    },
    settingChanged,
    settled() {
      if (closed) return undefined;
      save();
      return writing?.then(() => undefined);
    },
    async close() {
      if (!closed) save();
      closed = true;
      await writing;
    },
    latch() {
      closed = true;
      dirty = false;
      if (timer !== undefined) clearTimeout(timer);
      writer.latch();
    },
    async flush() {
      if (!closed) save();
      await writer.flush();
    },
  };
}
