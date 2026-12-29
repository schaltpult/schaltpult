// Persisted per-agent last-advertised slash-command cache
// over workspaceState. Seeds fresh-chat '/' completion before the first send;
// the first live available_commands_update replaces the seed. Unlike
// optionsCache there is no cleared-when-empty rule: an empty array is a real
// observation ("agent has no commands") and must be cached. vscode-free.

import type { SlashCommandView } from "../domain/acpProjection.js";
import type { WorkspaceStateLike } from "./consent.js";
import { createAgentsEntryCache } from "../storage/agentsEntryCache.js";
import type { Latchable } from "../storage/versionedWriter.js";
import { isObjectLike } from "../util/guards.js";
import type { Log } from "../util/log.js";

export const COMMANDS_CACHE_STORAGE_KEY = "schaltpult.commandsCache";
export const COMMANDS_CACHE_VERSION = 1;

export type CommandsCache = {
  /** Upsert one agent's last-advertised snapshot (empty arrays included). */
  update(agentName: string, view: SlashCommandView[]): void;
  get(agentName: string): SlashCommandView[] | undefined;
  /** Await every durable write so far; rejects with captured failures. */
  flush(): Promise<void>;
};

/** Defensive per-item read (same pattern as optionsCache): any
 * malformed item drops the whole agent entry — corrupted names must never
 * reach the completion list. */
function isSlashCommandView(v: unknown): v is SlashCommandView {
  if (!isObjectLike(v)) return false;
  const r = v;
  return typeof r.name === "string" && typeof r.description === "string" &&
    (r.inputHint === undefined || typeof r.inputHint === "string");
}

export function createCommandsCache(
  state: WorkspaceStateLike,
  deps: { log?: Log } = {},
): CommandsCache & Latchable {
  const cache = createAgentsEntryCache<SlashCommandView[]>(state, {
    key: COMMANDS_CACHE_STORAGE_KEY,
    version: COMMANDS_CACHE_VERSION,
    validateItem: (value): value is SlashCommandView[] =>
      Array.isArray(value) && value.every(isSlashCommandView),
    // Stored snapshots are returned as deep copies: callers must not mutate the cache.
    clone: structuredClone,
    // Identical consecutive snapshots are a no-op write (no churn).
    suppressEqualWrites: true,
    ...(deps.log === undefined ? {} : { log: deps.log }),
  });
  return {
    update: (agentName, view) => cache.update(agentName, view),
    get: agentName => cache.get(agentName),
    flush: () => cache.flush(),
    latch: () => cache.latch(),
  };
}
