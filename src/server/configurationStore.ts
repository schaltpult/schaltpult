// The only reader/writer of `configuration.json` under the application
// state root. Versioned document keyed by persisted projectId, one FIFO
// mutation tail, same-directory temp file plus atomic rename. v1 `recipes` is
// read as a legacy alias; every write emits v2 `agentDefinitions`. A corrupt
// or future-version file is an explicit error state: no write path is
// reachable from it, and no project repository is ever written.

import { agentDefinitionEntryRevision, cloneAgentDefinition } from "../discovery/catalog.js";
import { readVersionedRecordsState, serializeKnownFirst, type VersionedRecordValidation } from "../storage/jsonDocumentCodec.js";
import { settingsEntryRevision } from "./settings.js";
import { isSettingsKey, settingAllowsScope, type SettingsKey } from "../domain/settingsCatalog.js";
import type { AgentDefinition } from "../connection/spawnTypes.js";
import {
  casDecision,
  createMutationRejection,
  documentRevision,
  mergeAgentDefinitionSource,
  preserveStoredProtocol,
  validateAgentDefinitionEntry,
  type MutationResult,
} from "./agentDefinitionStoreSupport.js";
import {
  mutateSetting,
  settingsMutationRejected,
  type SettingsMutationResult,
} from "./settingsMutation.js";
import { normalizeStateDir, writeAtomicFile, type StateDirInput } from "../storage/atomicDocumentFile.js";
import { createDurableDocument } from "../storage/durableDocument.js";
import { cloneOwnKeys } from "../storage/dictionary.js";
import type { Log } from "../util/log.js";
import { fieldsOf, isPlainObject } from "../util/guards.js";

type ProjectOverrideRecord = {
  projectId: string;
  agentDefinitions: Record<string, AgentDefinition>;
  /** Reserved for behavioral settings; preserved byte-for-byte. */
  settings: Record<string, unknown>;
};

type ConfigurationErrorKind = "malformed" | "unreadable" | "unsupported-version" | "state-dir";
type ConfigurationError = { kind: ConfigurationErrorKind; detail: string };

type ConfigurationSnapshot =
  | { state: "ready"; version: 2; records: ProjectOverrideRecord[]; diagnostics: string[] }
  | { state: "error"; error: ConfigurationError; diagnostics: string[] };

type ConfigurationStoreOptions = {
  stateDir: StateDirInput;
  log: Log;
};

type SaveAgentDefinitionInput = {
  projectId: string;
  name: string;
  agentDefinition: AgentDefinition;
  /** null = the entry must not exist yet (creation). */
  expectedRevision: string | null;
};

type RemoveAgentDefinitionInput = {
  projectId: string;
  name: string;
  expectedRevision: string | null;
};

type SaveSettingInput = {
  projectId: string;
  key: SettingsKey;
  value: unknown;
  /** null = the key must not exist yet (creation). */
  expectedRevision: string | null;
};

type RemoveSettingInput = {
  projectId: string;
  key: SettingsKey;
  expectedRevision: string | null;
};

export type { SettingsMutationAccepted, SettingsMutationRejected, SettingsMutationResult } from "./settingsMutation.js";

export type ConfigurationStore = {
  /** The committed snapshot; loads once. Never creates a file or directory. */
  load(): Promise<ConfigurationSnapshot>;
  /** Committed records, synchronously. Empty before the first load resolves. */
  current(): readonly ProjectOverrideRecord[];
  /** Valid agent definitions for one project (never a merged view). */
  agentDefinitionsFor(projectId: string): Record<string, AgentDefinition>;
  /** Stored raw settings for one project (the project resolver layer). */
  settingsFor(projectId: string): Record<string, unknown>;
  saveAgentDefinition(input: SaveAgentDefinitionInput): Promise<MutationResult>;
  removeAgentDefinition(input: RemoveAgentDefinitionInput): Promise<MutationResult>;
  saveSetting(input: SaveSettingInput): Promise<SettingsMutationResult>;
  removeSetting(input: RemoveSettingInput): Promise<SettingsMutationResult>;
};

/** `source` is the object as read, so unrecognised keys survive a rewrite. */
type RecordEntry = { kind: "record"; record: ProjectOverrideRecord; source?: Record<string, unknown> };
type Entry = RecordEntry | { kind: "raw"; raw: unknown };
type ReadyState = {
  state: "ready";
  entries: Entry[];
  extras: Record<string, unknown>;
  diagnostics: string[];
};
type LoadedState =
  | ReadyState
  | { state: "error"; error: ConfigurationError; diagnostics: string[] };

function validateRecord(value: unknown): { ok: true; record: ProjectOverrideRecord } | { ok: false; reason: string } {
  if (!isPlainObject(value)) return { ok: false, reason: "is not an object" };
  if (typeof value.projectId !== "string" || value.projectId.length === 0) {
    return { ok: false, reason: "has no non-empty string projectId" };
  }
  // v2 `agentDefinitions` wins when a rewritten record somehow carries both.
  const source = isPlainObject(value.agentDefinitions)
    ? value.agentDefinitions
    : isPlainObject(value.recipes) ? value.recipes : undefined;
  if (source === undefined) return { ok: false, reason: "has no agentDefinitions (or legacy recipes) object" };
  // A non-object settings section is preserved with its record verbatim; the
  // next project write must never silently drop what the user stored.
  if (value.settings !== undefined && !isPlainObject(value.settings)) {
    return { ok: false, reason: "has a non-object settings section" };
  }
  const agentDefinitions: Record<string, AgentDefinition> = Object.create(null) as Record<string, AgentDefinition>;
  for (const name of Object.keys(source)) {
    const result = validateAgentDefinitionEntry(name, source[name]);
    // One invalid agent definition makes the record raw: the whole record is preserved
    // verbatim rather than dropping a sibling the user may still rely on.
    if (!result.ok) return { ok: false, reason: `agent definition "${name}" ${result.diagnostic.replace(/^entry "[^"]*" /, "")}` };
    agentDefinitions[name] = result.agentDefinition;
  }
  return {
    ok: true,
    record: {
      projectId: value.projectId,
      agentDefinitions,
      settings: isPlainObject(value.settings) ? { ...value.settings } : {},
    },
  };
}

function storedRecord({ record, source }: RecordEntry): unknown {
  if (source === undefined) {
    return { projectId: record.projectId, agentDefinitions: record.agentDefinitions, settings: record.settings };
  }
  const legacy = isPlainObject(source.recipes) ? source.recipes : undefined;
  const current = isPlainObject(source.agentDefinitions) ? source.agentDefinitions : undefined;
  const sources = current ?? legacy ?? {};
  const agentDefinitions = Object.fromEntries(Object.entries(record.agentDefinitions).map(([name, agentDefinition]) =>
    [name, mergeAgentDefinitionSource(Object.hasOwn(sources, name) ? sources[name] : undefined, agentDefinition)]));
  const { recipes: _recipes, agentDefinitions: _agentDefinitions, ...rest } = source;
  return { ...rest, projectId: record.projectId, agentDefinitions, settings: record.settings };
}

/** Known keys first, then unknown top-level keys in their original order. */
function serialize(extras: Record<string, unknown>, entries: readonly Entry[]): string {
  const records = entries.map(entry => entry.kind === "record" ? storedRecord(entry) : entry.raw);
  return serializeKnownFirst([["version", 2], ["records", records]], extras);
}

function recordValues(entries: readonly Entry[]): unknown[] {
  return entries.map(entry => entry.kind === "record" ? entry.record : entry.raw);
}

export function createConfigurationStore(options: ConfigurationStoreOptions): ConfigurationStore {
  const resolved = normalizeStateDir(options.stateDir);
  const reportedSettingDiagnostics = new Set<string>();

  /** Project layers accept only catalog-allowed scopes. A hand-written
   * disallowed value is ignored by the resolver; warn once per project/content. */
  function reportProjectSettingDiagnostics(projectId: string, settings: Record<string, unknown>): void {
    for (const key of Object.keys(settings)) {
      if (!isSettingsKey(key)) continue;
      if (settingAllowsScope(key, "project")) continue;
      const value = settings[key];
      let content: string;
      try { content = JSON.stringify(value) ?? String(value); } catch { content = String(value); }
      const signature = `${projectId}\u0000${key}\u0000${content}`;
      if (reportedSettingDiagnostics.has(signature)) continue;
      reportedSettingDiagnostics.add(signature);
      options.log.warn(`configuration.json: project ${JSON.stringify(projectId)} setting ${JSON.stringify(key)} (${content}) is not allowed in the project scope (ignored)`);
    }
  }

  async function readState(): Promise<LoadedState> {
    return readVersionedRecordsState<Entry>({
      stateDir: resolved.ok
        ? { ok: true, stateDir: resolved.stateDir }
        : { ok: false, detail: resolved.detail },
      fileName: "configuration.json",
      versions: [1, 2],
      label: "configuration",
      recordsKey: "records",
      diagnostics: { document: "configuration.json", noun: "record", idField: "projectId" },
      validate: (value): VersionedRecordValidation<Entry> => {
        const result = validateRecord(value);
        if (!result.ok) return result;
        return {
          ok: true,
          id: result.record.projectId,
          entry: { kind: "record", record: result.record, source: fieldsOf(value) },
          onAccepted: () => reportProjectSettingDiagnostics(result.record.projectId, result.record.settings),
        };
      },
      rawEntry: raw => ({ kind: "raw", raw }),
    });
  }

  function publicSnapshot(state: LoadedState): ConfigurationSnapshot {
    if (state.state === "error") return { state: "error", error: state.error, diagnostics: [...state.diagnostics] };
    return {
      state: "ready",
      version: 2,
      records: state.entries.flatMap(entry => entry.kind === "record" ? [{ ...entry.record, agentDefinitions: mapAgentDefinitions(entry.record.agentDefinitions) }] : []),
      diagnostics: [...state.diagnostics],
    };
  }

  function mapAgentDefinitions(agentDefinitions: Record<string, AgentDefinition>): Record<string, AgentDefinition> {
    const out: Record<string, AgentDefinition> = Object.create(null) as Record<string, AgentDefinition>;
    for (const [name, agentDefinition] of Object.entries(agentDefinitions)) out[name] = cloneAgentDefinition(agentDefinition);
    return out;
  }

  const currentState = (): ReadyState | undefined => {
    // `load()` is async; the sync view only exists after it resolved.
    return inUse;
  };
  /** The records in use: those of the last readable file. A file damaged later
   * takes no project's agents or settings away, or "ask" could become "allowAll". */
  let inUse: ReadyState | undefined;
  const document = createDurableDocument<LoadedState>({
    log: options.log,
    read: readState,
    adopt(state) {
      if (state.state === "ready") inUse = state;
    },
  });

  /** Re-read inside the FIFO so a hand edit is never overwritten. */
  function refreshState(): Promise<LoadedState> {
    return document.refresh();
  }

  const reject = createMutationRejection("project");

  async function mutate(input: SaveAgentDefinitionInput | RemoveAgentDefinitionInput, kind: "save" | "remove"): Promise<MutationResult> {
    const state = await refreshState();
    if (state.state === "error") {
      options.log.warn(`configuration store: refused write — ${state.error.detail}`);
      return reject("config-error", null, null, null, state.error.detail);
    }
    if (!resolved.ok) return reject("config-error", null, null, null, resolved.detail);
    const revision = documentRevision(recordValues(state.entries));
    const entry = findProjectEntry(state, input.projectId);
    if (entry !== undefined && entry.kind === "raw") {
      // An invalid record is preserved verbatim; never append a duplicate or partially rewrite it.
      options.log.warn(`configuration store: refused agent definition write — project ${input.projectId} record is invalid`);
      return reject("config-error", null, null, revision, `project ${input.projectId} configuration record is invalid`);
    }
    const recordIndex = entry === undefined ? -1 : state.entries.indexOf(entry);
    const record = entry?.kind === "record" ? entry.record : undefined;
    const existing = record?.agentDefinitions[input.name];
    const entryRevision = existing === undefined ? null : agentDefinitionEntryRevision(input.name, existing);

    const decision = casDecision<AgentDefinition>({
      kind,
      present: existing !== undefined,
      current: existing ?? null,
      entryRevision,
      expectedRevision: input.expectedRevision,
      clone: cloneAgentDefinition,
    });
    if (!decision.ok) return reject(decision.reason, decision.current, decision.entryRevision, revision);
    if (kind === "remove") {
      const agentDefinitions = { ...record!.agentDefinitions };
      delete agentDefinitions[input.name];
      const nextRecord: ProjectOverrideRecord = { ...record!, agentDefinitions };
      const next = [...state.entries];
      next[recordIndex] = { ...(next[recordIndex] as RecordEntry), record: nextRecord };
      return commit(resolved.stateDir, state, next, input.name, undefined, false);
    }

    const save = input as SaveAgentDefinitionInput;
    // A form save carries no `protocol`; keep the project override's stored
    // selection untouched. Legacy `recipes` is accepted as the source too.
    const recordSource = recordIndex >= 0 ? (state.entries[recordIndex] as RecordEntry).source : undefined;
    const rawSources = isPlainObject(recordSource)
      ? (isPlainObject(recordSource.agentDefinitions) ? recordSource.agentDefinitions
        : isPlainObject(recordSource.recipes) ? recordSource.recipes : undefined)
      : undefined;
    // A record created in this process has no raw source; its validated
    // definition is the fallback that may carry a protocol.
    const existingRaw = rawSources !== undefined && Object.hasOwn(rawSources, save.name)
      ? rawSources[save.name]
      : existing;
    const savedDefinition = cloneAgentDefinition(preserveStoredProtocol(existingRaw, save.agentDefinition));
    const nextRecord: ProjectOverrideRecord = record === undefined
      ? { projectId: save.projectId, agentDefinitions: { [save.name]: savedDefinition }, settings: {} }
      : { ...record, agentDefinitions: { ...record.agentDefinitions, [save.name]: savedDefinition } };
    const next = [...state.entries];
    if (recordIndex >= 0) next[recordIndex] = { ...(next[recordIndex] as RecordEntry), record: nextRecord };
    else next.push({ kind: "record", record: nextRecord });
    return commit(resolved.stateDir, state, next, save.name, savedDefinition, record === undefined);
  }

  async function commit(
    directory: string,
    state: ReadyState,
    next: Entry[],
    name: string,
    stored: AgentDefinition | undefined,
    created: boolean,
  ): Promise<MutationResult> {
    const written = await document.commitAtomic(
      () => writeAtomicFile(directory, "configuration.json", serialize(state.extras, next)),
      { stateDir: directory, fileName: "configuration.json", failureLabel: "configuration store: write failed" },
    );
    if (!written.ok) return reject("write-failed", null, null, null, written.diagnostic);
    state.entries = next;
    return {
      ok: true,
      scope: "project",
      entryRevision: stored === undefined ? null : agentDefinitionEntryRevision(name, stored),
      revision: documentRevision(recordValues(next)),
      created,
    };
  }

  const rejectSettings = settingsMutationRejected;

  /** The entry for a projectId, including a raw record that owns that id. */
  function findProjectEntry(state: ReadyState, projectId: string): Entry | undefined {
    return state.entries.find(entry => {
      if (entry.kind === "record") return entry.record.projectId === projectId;
      return isPlainObject(entry.raw) && entry.raw.projectId === projectId;
    });
  }

  async function mutateSettings(
    input: SaveSettingInput | RemoveSettingInput,
    kind: "save" | "remove",
  ): Promise<SettingsMutationResult> {
    const state = await refreshState();
    if (state.state === "error") {
      options.log.warn(`configuration store: refused settings write — ${state.error.detail}`);
      return rejectSettings("config-error", null, null, null, state.error.detail);
    }
    if (!resolved.ok) return rejectSettings("config-error", null, null, null, resolved.detail);
    const revision = documentRevision(recordValues(state.entries));
    return mutateSetting({
      kind,
      key: input.key,
      ...(kind === "save" ? { value: (input as SaveSettingInput).value } : {}),
      expectedRevision: input.expectedRevision,
      revision,
      reject: rejectSettings,
      prepare(key) {
        if (kind === "save" && !settingAllowsScope(key, "project")) {
          return {
            ok: false,
            result: rejectSettings("invalid", null, null, revision, `settings.${key} is not allowed in the project scope`),
          };
        }
        const entry = findProjectEntry(state, input.projectId);
        if (entry !== undefined && entry.kind === "raw") {
          // An invalid record is preserved verbatim; never partially rewrite it.
          options.log.warn(`configuration store: refused settings write — project ${input.projectId} record is invalid`);
          return {
            ok: false,
            result: rejectSettings("config-error", null, null, revision, `project ${input.projectId} configuration record is invalid`),
          };
        }
        const record = entry?.kind === "record" ? entry.record : undefined;
        const settings = record?.settings ?? {};
        const recordIndex = entry === undefined ? -1 : state.entries.indexOf(entry);
        const recordCreated = record === undefined;
        return {
          ok: true,
          settings,
          clone: cloneOwnKeys,
          commit: ({ next: nextSettings, stored, kind: planned }) => {
            const next = [...state.entries];
            if (record === undefined) {
              next.push({ kind: "record", record: { projectId: input.projectId, agentDefinitions: {}, settings: nextSettings } });
            } else {
              next[recordIndex] = { ...(next[recordIndex] as RecordEntry), record: { ...record, settings: nextSettings } };
            }
            return commitSettings(resolved.stateDir, state, next, input.key, stored, planned === "save" && recordCreated);
          },
        };
      },
    });
  }

  async function commitSettings(
    directory: string,
    state: ReadyState,
    next: Entry[],
    key: string,
    stored: unknown,
    created: boolean,
  ): Promise<SettingsMutationResult> {
    const written = await document.commitAtomic(
      () => writeAtomicFile(directory, "configuration.json", serialize(state.extras, next)),
      { stateDir: directory, fileName: "configuration.json", failureLabel: "configuration store: settings write failed" },
    );
    if (!written.ok) return rejectSettings("write-failed", null, null, null, written.diagnostic);
    state.entries = next;
    return {
      ok: true,
      entryRevision: stored === undefined ? null : settingsEntryRevision(key, stored),
      revision: documentRevision(recordValues(next)),
      created,
    };
  }

  /** Shared body of `agentDefinitionsFor` and `settingsFor`: a missing record
   * projects to the empty map; otherwise the caller's mapper runs. */
  function projectRecord<T>(
    projectId: string,
    project: (record: ProjectOverrideRecord) => Record<string, T>,
  ): Record<string, T> {
    const state = currentState();
    const record = state?.entries.find(entry => entry.kind === "record" && entry.record.projectId === projectId);
    return record !== undefined && record.kind === "record" ? project(record.record) : {};
  }

  return {
    async load() {
      return publicSnapshot(document.resolved() ?? await document.trackedLoad());
    },
    current() {
      const state = currentState();
      return state === undefined ? [] : state.entries.flatMap(entry => entry.kind === "record" ? [entry.record] : []);
    },
    agentDefinitionsFor(projectId) {
      return projectRecord(projectId, record => mapAgentDefinitions(record.agentDefinitions));
    },
    settingsFor(projectId) {
      return projectRecord(projectId, record => cloneOwnKeys(record.settings));
    },
    saveAgentDefinition(input) {
      return document.enqueue(() => mutate(input, "save"));
    },
    removeAgentDefinition(input) {
      return document.enqueue(() => mutate(input, "remove"));
    },
    saveSetting(input) {
      return document.enqueue(() => mutateSettings(input, "save"));
    },
    removeSetting(input) {
      return document.enqueue(() => mutateSettings(input, "remove"));
    },
  };
}
