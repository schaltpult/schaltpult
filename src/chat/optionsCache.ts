// Persisted per-agent session-options snapshot cache
// over workspaceState. The payload is the SessionOptionsView produced by the
// existing captureSessionOptions (never-both rule upstream) — no new parsing
// here. Pre-fills provisional-chat pickers only; ids are re-validated against
// actual options on establishment. Every entry carries the agent definition
// fingerprint it was captured under (agentProtocolFingerprint); a read passes
// only under the same fingerprint, so an edited definition hides the old list.
// vscode-free.

import type { WorkspaceStateLike } from "../discovery/consent.js";
import type { SessionOptionsView } from "../domain/acpProjection.js";
import { cloneDictionary, getOwnValue, readValidatedDictionary, setOwnValue } from "../storage/dictionary.js";
import { createVersionedWriter, type Latchable, type VersionedWriter } from "../storage/versionedWriter.js";
import { isObjectLike } from "../util/guards.js";
import { noopLog, type Log } from "../util/log.js";

export const OPTIONS_CACHE_STORAGE_KEY = "schaltpult.optionsCache";
export const OPTIONS_CACHE_VERSION = 2;

type PersistedEntry = { fingerprint: string | null; view: SessionOptionsView };

/** `fingerprintOf` is the agent definition current NOW; a read passes only
 * under it. A snapshot is keyed to the definition the capturing session was
 * spawned with (`update`'s `spawnedFingerprint`), falling back to `fingerprintOf`
 * at write time. Absent = no gating (tests, hand-built hosts): every snapshot reads back. */
export type OptionsCacheDeps = {
  fingerprintOf?(agentName: string): string | undefined;
  log?: Log;
};

export type OptionsCache = {
  /** Upsert one agent's snapshot. `source: "none"` clears the entry.
   * `spawnedFingerprint` = the definition the capturing process was spawned
   * with (a chat on an old definition must not stamp the new one). */
  update(agentName: string, view: SessionOptionsView, spawnedFingerprint?: string): void;
  get(agentName: string): SessionOptionsView | undefined;
  /** Await every durable write so far; rejects with captured failures. */
  flush(): Promise<void>;
};

function isSelectValue(v: unknown): boolean {
  if (!isObjectLike(v)) return false;
  const r = v;
  return typeof r.value === "string" && typeof r.label === "string";
}

function isConfigOption(v: unknown): boolean {
  if (!isObjectLike(v)) return false;
  const r = v;
  return typeof r.id === "string" && typeof r.name === "string" &&
    typeof r.currentValue === "string" && Array.isArray(r.values) && r.values.every(isSelectValue);
}

/** Defensive per-field read: anything malformed
 * drops the whole agent entry — stale ids must never reach a picker. */
function isSessionOptionsView(v: unknown): v is SessionOptionsView {
  if (!isObjectLike(v)) return false;
  const r = v;
  if (r.source === "none") return true;
  if (r.source === "configOptions") return Array.isArray(r.options) && r.options.every(isConfigOption);
  if (r.source === "modes") {
    return (r.currentId === null || typeof r.currentId === "string") &&
      Array.isArray(r.available) &&
      r.available.every((m) =>
        isObjectLike(m) &&
        typeof m.id === "string" &&
        typeof m.name === "string");
  }
  return false;
}

function isPersistedEntry(v: unknown): v is PersistedEntry {
  return isObjectLike(v) && (v.fingerprint === null || typeof v.fingerprint === "string") && isSessionOptionsView(v.view);
}

function readAgents(state: WorkspaceStateLike): Record<string, PersistedEntry> {
  const raw = state.get(OPTIONS_CACHE_STORAGE_KEY);
  if (!isObjectLike(raw)) return {};
  const shape = raw;
  // Unknown versions (incl. the ungated v1 shape) start cold; the next setup response rebuilds.
  if (shape.version !== OPTIONS_CACHE_VERSION || typeof shape.agents !== "object" || shape.agents === null) {
    return {};
  }
  return readValidatedDictionary(shape.agents, isPersistedEntry);
}

function sameView(a: SessionOptionsView, b: SessionOptionsView): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

export function createOptionsCache(
  state: WorkspaceStateLike,
  deps: OptionsCacheDeps = {},
): OptionsCache & Latchable {
  let agents = readAgents(state);
  const writer: VersionedWriter = createVersionedWriter({
    update: (key, value) => state.update(key, value),
    log: deps.log ?? noopLog,
  });

  // No resolver = no gating; otherwise only a matching current string fingerprint reads back.
  function visible(entry: PersistedEntry, agentName: string): boolean {
    if (deps.fingerprintOf === undefined) return true;
    return deps.fingerprintOf(agentName) === entry.fingerprint;
  }

  function persist(): void {
    writer.write(OPTIONS_CACHE_STORAGE_KEY, {
      version: OPTIONS_CACHE_VERSION,
      agents,
    });
  }

  return {
    update(agentName, view, spawnedFingerprint) {
      const current = getOwnValue(agents, agentName);
      const fingerprint = spawnedFingerprint ?? deps.fingerprintOf?.(agentName) ?? null;
      if (view.source === "none") {
        // Cleared-when-empty: an agent without options leaves no stale entry.
        // An entry captured under another definition is not this session's to clear.
        if (current === undefined) return;
        if (spawnedFingerprint !== undefined && current.fingerprint !== fingerprint) return;
        const next = cloneDictionary(agents);
        delete next[agentName];
        agents = next;
        persist();
        return;
      }
      // Identical consecutive snapshots are a no-op write (no churn).
      if (current !== undefined && current.fingerprint === fingerprint && sameView(current.view, view)) return;
      const next = cloneDictionary(agents);
      setOwnValue(next, agentName, { fingerprint, view });
      agents = next;
      persist();
    },
    get(agentName) {
      const entry = getOwnValue(agents, agentName);
      if (entry === undefined || !visible(entry, agentName)) return undefined;
      // Clone defensively — callers must not mutate the cached snapshot.
      return structuredClone(entry.view);
    },
    flush() {
      return writer.flush();
    },
    latch() {
      writer.latch();
    },
  };
}
