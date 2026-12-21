// The host-authoritative per-model favorites store
// over workspaceState. Versioned envelope, own-key-safe dictionaries at both
// levels, cleared-when-empty, no-op identical writes, defensive reads.
// Pure module: no vscode, no DOM.

import type { WorkspaceStateLike } from "../discovery/consent.js";
import { cloneDictionary, getOwnValue, readValidatedDictionary, setOwnValue } from "../storage/dictionary.js";
import { createVersionedWriter, type Latchable, type VersionedWriter } from "../storage/versionedWriter.js";
import { errorMessage } from "../util/errorMessage.js";
import { isPlainObject } from "../util/guards.js";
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
  const raw = state.get(MODEL_FAVORITES_STORAGE_KEY);
  if (!isPlainObject(raw)) return {};
  const shape = raw;
  if (shape.version !== MODEL_FAVORITES_VERSION || typeof shape.agents !== "object" || shape.agents === null || Array.isArray(shape.agents)) {
    return {};
  }
  const outer = readValidatedDictionary(
    shape.agents,
    (v): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v),
  );
  const agents: Record<string, AgentFavorites> = {};
  for (const [agentName, configs] of Object.entries(outer)) {
    setOwnValue(agents, agentName, readValidatedDictionary(configs, isStringArray));
  }
  return agents;
}

export function createModelFavorites(
  state: WorkspaceStateLike,
  deps: { log?: Log } = {},
): ModelFavoritesStore & Latchable {
  let agents = readAgents(state);
  const writer: VersionedWriter = createVersionedWriter({
    update: (key, value) => state.update(key, value),
    log: deps.log ?? noopLog,
  });
  // Seed with the loaded state: re-writing identical data is a no-op.
  let lastSerialized = JSON.stringify({ version: MODEL_FAVORITES_VERSION, agents });

  function persist(): Promise<ModelFavoriteSetResult> {
    const payload = { version: MODEL_FAVORITES_VERSION, agents };
    const serialized = JSON.stringify(payload);
    if (serialized === lastSerialized) return Promise.resolve({ ok: true });
    lastSerialized = serialized;
    return writer.write(MODEL_FAVORITES_STORAGE_KEY, payload).then(
      result => result.ok
        ? { ok: true as const }
        : { ok: false as const, reason: "write-failed" as const, diagnostic: errorMessage(result.error) },
    );
  }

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
    set(agentName, configId, value, favorite) {
      const currentConfigs = getOwnValue(agents, agentName);
      const currentValues = getOwnValue(currentConfigs, configId) ?? [];
      const present = currentValues.includes(value);
      // Explicit-state no-op: adding a present value or removing an absent one.
      if (favorite === present) return Promise.resolve({ ok: true });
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
      const previousAgents = agents;
      const previousSerialized = lastSerialized;
      agents = nextAgents;
      return persist().then((result) => {
        if (!result.ok && agents === nextAgents) {
          agents = previousAgents;
          lastSerialized = previousSerialized;
        }
        return result;
      });
    },
    flush() {
      return writer.flush();
    },
    latch() {
      writer.latch();
    },
  };
}
