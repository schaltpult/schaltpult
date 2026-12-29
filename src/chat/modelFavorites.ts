// The host-authoritative per-model favorites store
// over workspaceState. Versioned envelope, own-key-safe dictionaries at both
// levels, cleared-when-empty, no-op identical writes, defensive reads.
// Pure module: no vscode, no DOM.

import type { WorkspaceStateLike } from "../discovery/consent.js";
import { cloneDictionary, getOwnValue, readValidatedDictionary, setOwnValue } from "../storage/dictionary.js";
import { createVersionedWriter, type Latchable, type VersionedWriter } from "../storage/versionedWriter.js";
import { readVersionedPayload } from "../storage/workspaceDocuments.js";
import { errorMessage } from "../util/errorMessage.js";
import { noopLog, type Log } from "../util/log.js";

export const MODEL_FAVORITES_STORAGE_KEY = "schaltpult.modelFavorites";
export const MODEL_FAVORITES_VERSION = 1;

/** configId → favorite model values for one agent. */
type AgentFavorites = Record<string, string[]>;

export type ModelFavoriteSetResult =
  | { ok: true }
  | { ok: false; reason: "config-error" | "write-failed"; diagnostic?: string };

export type ModelFavoritesStore = {
  get(agentName: string, configId: string): readonly string[];
  forAgent(agentName: string): Record<string, readonly string[]>;
  /** Explicit state — favorite=true adds, false removes. Never a blind toggle.
   * Resolves with the durable write's outcome. */
  set(agentName: string, configId: string, value: string, favorite: boolean): Promise<ModelFavoriteSetResult>;
  /** Await every durable write so far; rejects with captured failures. */
  flush(): Promise<void>;
};

function isStringArray(v: unknown): v is string[] {
  return Array.isArray(v) && v.every((item) => typeof item === "string");
}

/** Defensive two-level read: drop a wrong-version/non-object envelope, then
 * keep only object agent entries and string[] config entries. Malformed
 * entries are dropped field-by-field — valid siblings survive. */
function readAgents(state: WorkspaceStateLike): Record<string, AgentFavorites> {
  const storedAgents = readVersionedPayload<Record<string, unknown>>(
    state, MODEL_FAVORITES_STORAGE_KEY, MODEL_FAVORITES_VERSION, "agents",
    (value): value is Record<string, unknown> =>
      typeof value === "object" && value !== null && !Array.isArray(value),
  );
  if (storedAgents === undefined) return {};
  const outer = readValidatedDictionary(
    storedAgents,
    (v): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v),
  );
  const agents: Record<string, AgentFavorites> = {};
  for (const [agentName, configs] of Object.entries(outer)) {
    setOwnValue(agents, agentName, readValidatedDictionary(configs, isStringArray));
  }
  return agents;
}

type FavoriteChange = { agentName: string; configId: string; value: string; favorite: boolean };

/** The favorites after one change; the same object when it changes nothing. */
function applyChange(agents: Record<string, AgentFavorites>, { agentName, configId, value, favorite }: FavoriteChange): Record<string, AgentFavorites> {
  const currentConfigs = getOwnValue(agents, agentName);
  const currentValues = getOwnValue(currentConfigs, configId) ?? [];
  if (favorite === currentValues.includes(value)) return agents;
  const nextValues = favorite
    ? [...currentValues, value]
    : currentValues.filter((v) => v !== value);
  // Emptying a config deletes the config entry; emptying an agent deletes
  // the agent entry (cleared-when-empty).
  const nextConfigs = cloneDictionary(currentConfigs ?? {});
  if (nextValues.length === 0) delete nextConfigs[configId];
  else setOwnValue(nextConfigs, configId, nextValues);
  const nextAgents = cloneDictionary(agents);
  if (Object.keys(nextConfigs).length === 0) delete nextAgents[agentName];
  else setOwnValue(nextAgents, agentName, nextConfigs);
  return nextAgents;
}

export function createModelFavorites(
  state: WorkspaceStateLike,
  deps: { log?: Log } = {},
): ModelFavoritesStore & Latchable {
  /** What is really stored. */
  let saved = readAgents(state);
  /** Changes whose write has not ended, oldest first. */
  const pending: FavoriteChange[] = [];
  /** What is shown: `saved` with the pending changes. */
  let agents = saved;

  function settle(next: Record<string, AgentFavorites>): void {
    saved = next;
    pending.shift();
    agents = pending.reduce(applyChange, saved);
  }
  /** Writes run one after the other, so this one is for the oldest pending
   * change. It starts from what is stored by now: an earlier change that was
   * refused is not saved along. */
  function writeOldest(): Thenable<void> | void {
    const before = saved;
    const next = applyChange(before, pending[0]!);
    if (next === before) return settle(before);
    let write: Thenable<void> | void;
    try {
      write = state.update(MODEL_FAVORITES_STORAGE_KEY, { version: MODEL_FAVORITES_VERSION, agents: structuredClone(next) });
    } catch (error) {
      settle(before);
      throw error;
    }
    if (write === undefined) return settle(next);
    return write.then(() => settle(next), (error: unknown) => {
      settle(before);
      throw error;
    });
  }
  const writer: VersionedWriter = createVersionedWriter({ update: writeOldest, log: deps.log ?? noopLog });

  return {
    get(agentName, configId) {
      const configs = getOwnValue(agents, agentName);
      const values = getOwnValue(configs, configId);
      return values === undefined ? [] : [...values];
    },
    forAgent(agentName) {
      const configs = getOwnValue(agents, agentName);
      const out: Record<string, readonly string[]> = {};
      if (configs === undefined) return out;
      for (const [configId, values] of Object.entries(configs)) {
        setOwnValue(out, configId, [...values]);
      }
      return out;
    },
    async set(agentName, configId, value, favorite) {
      const change = { agentName, configId, value, favorite };
      const next = applyChange(agents, change);
      // Explicit-state no-op: adding a present value or removing an absent one.
      if (next === agents) return { ok: true };
      agents = next;
      pending.push(change);
      const result = await writer.write(MODEL_FAVORITES_STORAGE_KEY, change);
      return result.ok ? { ok: true } : { ok: false, reason: "write-failed", diagnostic: errorMessage(result.error) };
    },
    flush() {
      return writer.flush();
    },
    latch() {
      writer.latch();
    },
  };
}
