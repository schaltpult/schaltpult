// The only reader/writer of `model-favorites.json` under the
// application state root. Versioned document keyed by persisted projectId, one
// FIFO mutation tail, same-directory temp plus atomic rename. Reads are
// defensive and own-key safe; a content defect is an explicit error state with
// no write path, and a read fault refuses the write instead of rebuilding the
// document from an empty tree — never a silent reset or overwrite. No DOM,
// vscode or webview imports.

import { join } from "node:path";
import { getOwnValue, readValidatedDictionary, setOwnValue } from "../storage/dictionary.js";
import { omitKeys, readJsonDocument, serializeKnownFirst } from "../storage/jsonDocumentCodec.js";
import type { StateDirInput } from "./agentDefinitionStoreSupport.js";
import type { ModelFavoriteSetResult } from "../chat/modelFavorites.js";
import * as storeSupport from "./agentDefinitionStoreSupport.js";
import { errorMessage } from "../util/errorMessage.js";
import type { Log } from "../util/log.js";
import { fieldsOf, isPlainObject } from "../util/guards.js";

const MODEL_FAVORITES_FILE = "model-favorites.json";

export type ModelFavoritesErrorKind = "malformed" | "unreadable" | "unsupported-version" | "state-dir";
export type ModelFavoritesError = { kind: ModelFavoritesErrorKind; detail: string };

export type ModelFavoritesState =
  | { state: "ready" }
  | { state: "error"; error: ModelFavoritesError };

export type ModelFavoriteSetInput = {
  projectId: string;
  agentName: string;
  configId: string;
  value: string;
  /** Explicit state: true adds, false removes. Identical state is a no-op. */
  favorite: boolean;
};

export type ModelFavoritesStore = {
  /** Reads once; resolves even for an error state. Never creates the document. */
  load(): Promise<void>;
  /** The committed state, synchronously. */
  state(): ModelFavoritesState;
  /** configId → values for one project's agent. A content defect clears the
   * projection; after a path fault the last successful projection stays
   * answerable while `state()` reports the error. */
  forAgent(projectId: string, agentName: string): Record<string, readonly string[]>;
  set(input: ModelFavoriteSetInput): Promise<ModelFavoriteSetResult>;
  /** Await every queued mutation. */
  flush(): Promise<void>;
};

export type ModelFavoritesStoreOptions = {
  stateDir: StateDirInput;
  log: Log;
};

/** The validated, deduped view of one record; never the on-disk tree. */
type ProjectedRecord = { projectId: string; agents: Map<string, Map<string, string[]>> };
/** `raw` is the parsed JSON value: writes re-emit it, so unparseable siblings survive. */
type Entry = { kind: "record"; raw: Record<string, unknown>; record: ProjectedRecord } | { kind: "raw"; raw: unknown };

type ReadResult =
  | { kind: "ready"; entries: Entry[]; diagnostics: string[]; extras: Record<string, unknown> }
  | { kind: "error"; error: ModelFavoritesError; fault: "content" | "path" | "state-dir" };

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every(item => typeof item === "string");
}

function dedupe(values: readonly string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const value of values) {
    if (seen.has(value)) continue;
    seen.add(value);
    out.push(value);
  }
  return out;
}

function deleteOwn(record: Record<string, unknown>, key: string): void {
  if (Object.hasOwn(record, key)) delete record[key];
}

/**
 * Field-level projection of one record. A malformed record is skipped whole; a
 * malformed agent or config is skipped alone so its valid siblings stay
 * readable. The raw value is left untouched for the next write.
 */
function projectRecord(
  value: unknown,
  index: number,
  diagnostics: string[],
): { raw: Record<string, unknown>; record: ProjectedRecord } | undefined {
  const skip = (reason: string): undefined => {
    diagnostics.push(`record #${index} ${reason} (skipped in projection)`);
    return undefined;
  };
  if (!isPlainObject(value)) return skip("is not an object");
  const projectId = getOwnValue(value, "projectId");
  if (typeof projectId !== "string" || projectId.length === 0) return skip("has no non-empty string projectId");
  const agentsRaw = getOwnValue(value, "agents");
  if (!isPlainObject(agentsRaw)) return skip("has no agents object");

  const validAgentMaps = readValidatedDictionary(agentsRaw, isPlainObject);
  const agents = new Map<string, Map<string, string[]>>();
  for (const agentName of Object.keys(agentsRaw)) {
    const configsRaw = getOwnValue(validAgentMaps, agentName);
    if (configsRaw === undefined) {
      diagnostics.push(`record #${index} agent ${JSON.stringify(agentName)} is not an object (skipped in projection)`);
      continue;
    }
    const validConfigs = readValidatedDictionary(configsRaw, isStringArray);
    const configs = new Map<string, string[]>();
    for (const configId of Object.keys(configsRaw)) {
      const values = getOwnValue(validConfigs, configId);
      if (values === undefined) {
        diagnostics.push(
          `record #${index} agent ${JSON.stringify(agentName)} config ${JSON.stringify(configId)} is not a string array (skipped in projection)`,
        );
        continue;
      }
      configs.set(configId, dedupe(values));
    }
    agents.set(agentName, configs);
  }
  return { raw: value, record: { projectId, agents } };
}

function projectDocument(records: readonly unknown[]): { entries: Entry[]; diagnostics: string[] } {
  const diagnostics: string[] = [];
  const entries: Entry[] = [];
  const seen = new Set<string>();
  records.forEach((value, index) => {
    const projected = projectRecord(value, index, diagnostics);
    if (projected === undefined) {
      entries.push({ kind: "raw", raw: value });
      return;
    }
    // Duplicate project records: the first valid one wins, the rest stay raw.
    if (seen.has(projected.record.projectId)) {
      diagnostics.push(`record #${index} repeats projectId (skipped in projection)`);
      entries.push({ kind: "raw", raw: value });
      return;
    }
    seen.add(projected.record.projectId);
    entries.push({ kind: "record", raw: projected.raw, record: projected.record });
  });
  return { entries, diagnostics };
}

/** The locked envelope, serialized from the raw tree in original order.
 * Unknown top-level keys read from a v1 document ride along, so a hand edit or
 * a forward-compatible field is never destroyed by a favorite write. */
function serialize(extras: Record<string, unknown>, records: readonly unknown[]): string {
  return serializeKnownFirst([["version", 1], ["records", records]], extras);
}

function buildRecord(projectId: string, agentName: string, configId: string, values: readonly string[]): Record<string, unknown> {
  const configs: Record<string, string[]> = {};
  setOwnValue(configs, configId, [...values]);
  const agents: Record<string, unknown> = {};
  setOwnValue(agents, agentName, configs);
  const record: Record<string, unknown> = {};
  setOwnValue(record, "projectId", projectId);
  setOwnValue(record, "agents", agents);
  return record;
}

export function createModelFavoritesStore(options: ModelFavoritesStoreOptions): ModelFavoritesStore {
  const resolved = storeSupport.normalizeStateDir(options.stateDir);
  const stateDir = resolved.ok ? resolved.stateDir : undefined;
  const enqueue = storeSupport.createMutationQueue();
  const reportedDiagnostics = new Set<string>();
  let loading: Promise<void> | undefined;
  let entries: Entry[] = [];
  let publicState: ModelFavoritesState = { state: "ready" };
  let tail: Promise<unknown> = Promise.resolve();

  function reportDiagnostics(diagnostics: readonly string[]): void {
    for (const diagnostic of diagnostics) {
      if (reportedDiagnostics.has(diagnostic)) continue;
      reportedDiagnostics.add(diagnostic);
      options.log.warn(`modelFavorites store: ${diagnostic}`);
    }
  }

  function applyRead(read: ReadResult): void {
    if (read.kind === "ready") {
      entries = read.entries;
      publicState = { state: "ready" };
      reportDiagnostics(read.diagnostics);
      return;
    }
    publicState = { state: "error", error: read.error };
    // A path fault says nothing about the document itself, so the last known
    // projection stays answerable; a content defect cannot be trusted at all.
    if (read.fault !== "path") entries = [];
  }

  async function readState(): Promise<ReadResult> {
    if (!resolved.ok) {
      return { kind: "error", error: { kind: "state-dir", detail: resolved.detail }, fault: "state-dir" };
    }
    const path = join(resolved.stateDir, MODEL_FAVORITES_FILE);
    const read = await readJsonDocument(path, { versions: [1], label: "model favorites" });
    if (read.status === "empty") {
      return { kind: "ready", entries: [], diagnostics: [], extras: {} };
    }
    if (read.status === "error") {
      const fault = read.kind === "unreadable" ? "path" : "content";
      return { kind: "error", error: { kind: read.kind, detail: read.detail }, fault };
    }
    if (!Array.isArray(read.document.records)) {
      const detail = `${path} must carry a records array`;
      return { kind: "error", error: { kind: "malformed", detail }, fault: "content" };
    }
    const projected = projectDocument(read.document.records);
    return {
      kind: "ready",
      entries: projected.entries,
      diagnostics: projected.diagnostics,
      extras: omitKeys(read.document, ["version", "records"]),
    };
  }

  function load(): Promise<void> {
    if (loading === undefined) {
      loading = readState().then(read => {
        applyRead(read);
      });
    }
    return loading;
  }

  /**
   * The next raw records array, or null when the explicit boolean already
   * matches. Untouched records (and unparseable siblings inside the target
   * record) are carried over verbatim.
   */
  function nextRecords(base: readonly Entry[], input: ModelFavoriteSetInput): unknown[] | null {
    const index = base.findIndex(entry => entry.kind === "record" && entry.record.projectId === input.projectId);
    const current = index >= 0 ? (base[index] as Extract<Entry, { kind: "record" }>).record : undefined;
    const currentValues = current?.agents.get(input.agentName)?.get(input.configId) ?? [];
    const present = currentValues.includes(input.value);
    if (input.favorite === present) return null;

    const nextValues = input.favorite
      ? [...currentValues, input.value]
      : currentValues.filter(value => value !== input.value);
    const records = base.map(entry => entry.raw);
    if (index < 0) {
      if (nextValues.length > 0) records.push(buildRecord(input.projectId, input.agentName, input.configId, nextValues));
      return records;
    }

    const record = structuredClone(fieldsOf(records[index]));
    const agentsRaw = getOwnValue(record, "agents");
    const agents = isPlainObject(agentsRaw) ? agentsRaw : {};
    if (!isPlainObject(agentsRaw)) setOwnValue(record, "agents", agents);
    const existingAgent = getOwnValue(agents, input.agentName);
    const configs = isPlainObject(existingAgent) ? existingAgent : {};
    if (nextValues.length === 0) deleteOwn(configs, input.configId);
    else setOwnValue(configs, input.configId, nextValues);
    // Cleared-when-empty: an emptied config drops the config key, an emptied
    // agent drops the agent key, an emptied record leaves no record.
    if (Object.keys(configs).length === 0) deleteOwn(agents, input.agentName);
    else setOwnValue(agents, input.agentName, configs);
    if (Object.keys(agents).length === 0) records.splice(index, 1);
    else records[index] = record;
    return records;
  }

  async function mutate(input: ModelFavoriteSetInput): Promise<ModelFavoriteSetResult> {
    const read = await readState();
    applyRead(read);
    if (read.kind === "error") {
      // The document's content is unknown, so any write would replace it from
      // a fabricated empty tree and destroy every project's records.
      const reason = read.fault === "path" ? "write-failed" : "config-error";
      options.log.warn(`modelFavorites store: refused write — ${read.error.detail}`);
      return { ok: false, reason, diagnostic: read.error.detail };
    }
    if (stateDir === undefined) return { ok: false, reason: "config-error", diagnostic: "state root is unusable" };

    const records = nextRecords(read.entries, input);
    if (records === null) return { ok: true };

    try {
      await storeSupport.writeAtomicFile(stateDir, MODEL_FAVORITES_FILE, serialize(read.extras, records));
    } catch (error) {
      const diagnostic = errorMessage(error);
      options.log.error(`modelFavorites store: write failed: ${diagnostic}`);
      return { ok: false, reason: "write-failed", diagnostic };
    }
    const projected = projectDocument(records);
    entries = projected.entries;
    reportDiagnostics(projected.diagnostics);
    publicState = { state: "ready" };
    return { ok: true };
  }

  function set(input: ModelFavoriteSetInput): Promise<ModelFavoriteSetResult> {
    const run = enqueue(() => mutate(input));
    tail = run.then(() => undefined, () => undefined);
    return run;
  }

  return {
    load,
    state: () => publicState,
    forAgent(projectId, agentName) {
      const out: Record<string, readonly string[]> = {};
      const entry = entries.find(item => item.kind === "record" && item.record.projectId === projectId);
      if (entry === undefined || entry.kind !== "record") return out;
      const configs = entry.record.agents.get(agentName);
      if (configs === undefined) return out;
      for (const [configId, values] of configs) setOwnValue(out, configId, [...values]);
      return out;
    },
    set,
    async flush() {
      await tail;
    },
  };
}
