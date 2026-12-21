// Persisted per-agent last-advertised slash-command cache
// over workspaceState. Seeds fresh-chat '/' completion before the first send;
// the first live available_commands_update replaces the seed. Unlike
// optionsCache there is no cleared-when-empty rule: an empty array is a real
// observation ("agent has no commands") and must be cached. vscode-free.

import type { SlashCommandView } from "../domain/acpProjection.js";
import type { WorkspaceStateLike } from "./consent.js";
import { cloneDictionary, getOwnValue, readValidatedDictionary, setOwnValue } from "../storage/dictionary.js";
import { createVersionedWriter, type Latchable, type VersionedWriter } from "../storage/versionedWriter.js";
import { isObjectLike } from "../util/guards.js";
import { noopLog, type Log } from "../util/log.js";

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

function readAgents(state: WorkspaceStateLike): Record<string, SlashCommandView[]> {
  const raw = state.get(COMMANDS_CACHE_STORAGE_KEY);
  if (!isObjectLike(raw)) return {};
  const shape = raw;
  if (shape.version !== COMMANDS_CACHE_VERSION || typeof shape.agents !== "object" || shape.agents === null) {
    return {};
  }
  return readValidatedDictionary(
    shape.agents,
    (v): v is SlashCommandView[] => Array.isArray(v) && v.every(isSlashCommandView),
  );
}

function sameView(a: SlashCommandView[], b: SlashCommandView[]): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

export function createCommandsCache(
  state: WorkspaceStateLike,
  deps: { log?: Log } = {},
): CommandsCache & Latchable {
  let agents = readAgents(state);
  const writer: VersionedWriter = createVersionedWriter({
    update: (key, value) => state.update(key, value),
    log: deps.log ?? noopLog,
  });

  function persist(): void {
    writer.write(COMMANDS_CACHE_STORAGE_KEY, {
      version: COMMANDS_CACHE_VERSION,
      agents,
    });
  }

  return {
    update(agentName, view) {
      const current = getOwnValue(agents, agentName);
      // Identical consecutive snapshots are a no-op write (no churn).
      if (current !== undefined && sameView(current, view)) return;
      const next = cloneDictionary(agents);
      setOwnValue(next, agentName, view);
      agents = next;
      persist();
    },
    get(agentName) {
      const view = getOwnValue(agents, agentName);
      // Clone defensively — callers must not mutate the cached snapshot.
      return view === undefined ? undefined : structuredClone(view);
    },
    flush() {
      return writer.flush();
    },
    latch() {
      writer.latch();
    },
  };
}
