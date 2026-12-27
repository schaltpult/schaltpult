// Standalone agents.json file: the raw-preserving reader/writer over the user's own
// name -> agent definition map. Rejects non-literal argv/env instead of coercing.

import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, join } from "node:path";
import { agentDefinitionEntryRevision, cloneAgentDefinition } from "../discovery/catalog.js";
import type { AgentDefinition } from "../connection/spawnTypes.js";
import { createPublishedView, type ConfigFileChange } from "./configFileWatch.js";
import {
  casDecision,
  commitAtomicWrite,
  createMutationQueue,
  createMutationRejection,
  documentRevision,
  mergeAgentDefinitionSource,
  preserveStoredProtocol,
  validateAgentDefinitionEntry,
  writeAtomicFile,
  type MutationResult,
} from "./agentDefinitionStoreSupport.js";
import { errorMessage } from "../util/errorMessage.js";
import type { Log } from "../util/log.js";
import { isPlainObject } from "../util/guards.js";

export function defaultConfigPath(): string {
  return join(homedir(), ".config", "schaltpult", "agents.json");
}

// ---------------------------------------------------------------------------
// Raw-preserving writer for the user's own flat name → agent definition map.
// The merged catalog is never written back; hand-edited or invalid siblings
// are re-serialized verbatim.
// ---------------------------------------------------------------------------

export type AgentDefinitionFileEntry =
  /** `source` is the object as read, so unrecognised keys survive a rewrite. */
  | { kind: "record"; name: string; agentDefinition: AgentDefinition; source?: unknown }
  | { kind: "raw"; name: string; raw: unknown };

export type AgentDefinitionFileSnapshot =
  | { state: "ready"; path: string; entries: AgentDefinitionFileEntry[]; diagnostics: string[] }
  | { state: "error"; path: string; error: { kind: "malformed" | "unreadable"; detail: string }; diagnostics: string[] };

export type AgentDefinitionFileSaveInput = {
  name: string;
  agentDefinition: AgentDefinition;
  /** null = the entry must not exist yet (creation). */
  expectedRevision: string | null;
};

export type AgentDefinitionFileRemoveInput = {
  name: string;
  expectedRevision: string | null;
};

export type AgentDefinitionFile = {
  /** The committed snapshot; loads once. Never creates the file. */
  load(): Promise<AgentDefinitionFileSnapshot>;
  /** Valid entries (the merge base). Empty before the first load resolves. */
  current(): Readonly<Record<string, AgentDefinition>>;
  entries(): readonly AgentDefinitionFileEntry[];
  saveAgentDefinition(input: AgentDefinitionFileSaveInput): Promise<MutationResult>;
  removeAgentDefinition(input: AgentDefinitionFileRemoveInput): Promise<MutationResult>;
  /** Read the file again after an edit by hand. A file that cannot be used
   * leaves the last good definitions in `current()` and `entries()`. */
  reread(): Promise<ConfigFileChange>;
};

type AgentDefinitionFileState =
  | { state: "ready"; entries: AgentDefinitionFileEntry[]; diagnostics: string[] }
  | { state: "error"; error: { kind: "malformed" | "unreadable"; detail: string }; diagnostics: string[] };

function serializeAgentDefinitionFile(entries: readonly AgentDefinitionFileEntry[]): string {
  const map: Record<string, unknown> = Object.create(null);
  for (const entry of entries) map[entry.name] = entry.kind === "record" ? mergeAgentDefinitionSource(entry.source, entry.agentDefinition) : entry.raw;
  return `${JSON.stringify(map, null, 2)}\n`;
}

function entriesRevision(entries: readonly AgentDefinitionFileEntry[]): string {
  return documentRevision(entries.map(entry => entry.kind === "record" ? { [entry.name]: entry.agentDefinition } : { [entry.name]: entry.raw }));
}

export function createAgentDefinitionFile(options: { path: string; log: Log }): AgentDefinitionFile {
  let loading: Promise<AgentDefinitionFileState> | undefined;
  let resolvedState: AgentDefinitionFileState | undefined;
  /** The definitions in use: those of the last readable file. */
  let inUse: AgentDefinitionFileState & { state: "ready" } = { state: "ready", entries: [], diagnostics: [] };
  const published = createPublishedView();
  const enqueue = createMutationQueue();

  async function readState(): Promise<AgentDefinitionFileState> {
    let raw: string;
    try {
      raw = await readFile(options.path, "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return { state: "ready", entries: [], diagnostics: [] };
      const detail = `cannot read config ${options.path}: ${errorMessage(error)}`;
      return { state: "error", error: { kind: "unreadable", detail }, diagnostics: [detail] };
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch (error) {
      const detail = `malformed JSON in config ${options.path}: ${errorMessage(error)}`;
      return { state: "error", error: { kind: "malformed", detail }, diagnostics: [detail] };
    }
    if (!isPlainObject(parsed)) {
      const detail = `config ${options.path} must be a JSON object mapping agent names to agent definitions`;
      return { state: "error", error: { kind: "malformed", detail }, diagnostics: [detail] };
    }
    const diagnostics: string[] = [];
    const entries: AgentDefinitionFileEntry[] = [];
    for (const name of Object.keys(parsed)) {
      const result = validateAgentDefinitionEntry(name, parsed[name]);
      if (result.ok) entries.push({ kind: "record", name, agentDefinition: result.agentDefinition, source: parsed[name] });
      else {
        diagnostics.push(result.diagnostic);
        entries.push({ kind: "raw", name, raw: parsed[name] });
      }
    }
    return { state: "ready", entries, diagnostics };
  }

  function loaded(): Promise<AgentDefinitionFileState> {
    if (loading === undefined) loading = readState();
    return loading;
  }

  function trackedLoad(): Promise<AgentDefinitionFileState> {
    return loaded().then(state => {
      // A mutation may already have replaced the startup snapshot.
      if (resolvedState === undefined) adopt(state);
      return state;
    });
  }

  function adopt(state: AgentDefinitionFileState): void {
    resolvedState = state;
    if (state.state === "ready") inUse = state;
    published.start(revisionsInUse(), state.diagnostics);
  }

  function revisionsInUse(): Map<string, string> {
    return new Map(Object.entries(validMap(inUse.entries)).map(([name, definition]) => [name, agentDefinitionEntryRevision(name, definition)]));
  }

  /** Re-read inside the FIFO so a hand edit is never overwritten. */
  async function refreshState(): Promise<AgentDefinitionFileState> {
    const state = await readState();
    adopt(state);
    return state;
  }

  function validMap(entries: readonly AgentDefinitionFileEntry[]): Record<string, AgentDefinition> {
    const map: Record<string, AgentDefinition> = Object.create(null) as Record<string, AgentDefinition>;
    for (const entry of entries) if (entry.kind === "record") map[entry.name] = cloneAgentDefinition(entry.agentDefinition);
    return map;
  }

  function publicSnapshot(state: AgentDefinitionFileState): AgentDefinitionFileSnapshot {
    if (state.state === "error") return { state: "error", path: options.path, error: state.error, diagnostics: [...state.diagnostics] };
    return { state: "ready", path: options.path, entries: state.entries, diagnostics: [...state.diagnostics] };
  }

  const reject = createMutationRejection("global");

  async function mutate(input: AgentDefinitionFileSaveInput | AgentDefinitionFileRemoveInput, kind: "save" | "remove"): Promise<MutationResult> {
    const state = await refreshState();
    if (state.state === "error") {
      options.log.warn(`agent definition file: refused write — ${state.error.detail}`);
      return reject("config-error", null, null, null, state.error.detail);
    }
    const index = state.entries.findIndex(entry => entry.name === input.name);
    const stored = index >= 0 && state.entries[index].kind === "record"
      ? (state.entries[index] as Extract<AgentDefinitionFileEntry, { kind: "record" }>).agentDefinition
      : undefined;
    const entryRevision = stored === undefined ? null : agentDefinitionEntryRevision(input.name, stored);
    const revision = entriesRevision(state.entries);
    if (kind === "save" && index >= 0 && stored === undefined) {
      // The user's own entry, with fields nothing here can show: it is not replaced.
      options.log.warn(`agent definition file: refused write — "${input.name}" has an invalid entry`);
      return reject("config-error", null, null, revision, `${options.path} already has an invalid entry "${input.name}"; correct or remove it there first`);
    }

    const decision = casDecision<AgentDefinition>({
      kind,
      present: stored !== undefined,
      current: stored ?? null,
      entryRevision,
      expectedRevision: input.expectedRevision,
      clone: cloneAgentDefinition,
    });
    if (!decision.ok) return reject(decision.reason, decision.current, decision.entryRevision, revision);
    if (kind === "remove") {
      const next = state.entries.filter(entry => entry.name !== input.name);
      return commit(state, next, input.name, undefined);
    }

    const save = input as AgentDefinitionFileSaveInput;
    const next = [...state.entries];
    const created = index < 0;
    // A form save carries no `protocol`; keep the stored selection. A record
    // created in this process has no raw source yet, so its validated
    // definition (which may carry a protocol) is the fallback.
    const existingEntry = created ? undefined : (next[index] as Extract<AgentDefinitionFileEntry, { kind: "record" }>);
    const existingSource = existingEntry?.source ?? existingEntry?.agentDefinition;
    const savedDefinition = cloneAgentDefinition(preserveStoredProtocol(existingSource, save.agentDefinition));
    if (created) next.push({ kind: "record", name: save.name, agentDefinition: savedDefinition });
    else next[index] = { ...next[index], kind: "record", name: save.name, agentDefinition: savedDefinition };
    return commit(state, next, save.name, savedDefinition, created);
  }

  async function commit(
    state: AgentDefinitionFileState & { state: "ready" },
    next: AgentDefinitionFileEntry[],
    name: string,
    stored: AgentDefinition | undefined,
    created = false,
  ): Promise<MutationResult> {
    const written = await commitAtomicWrite(
      () => writeAtomicFile(dirname(options.path), basename(options.path), serializeAgentDefinitionFile(next)),
      options.log,
      "agent definition file: write failed",
      (diagnostic) => reject("write-failed", null, null, null, diagnostic),
    );
    if (written !== null) return written;
    state.entries = next;
    published.saved(name, stored === undefined ? undefined : agentDefinitionEntryRevision(name, stored));
    return {
      ok: true,
      scope: "global",
      entryRevision: stored === undefined ? null : agentDefinitionEntryRevision(name, stored),
      revision: entriesRevision(next),
      created,
    };
  }

  return {
    async load() {
      return publicSnapshot(resolvedState ?? await trackedLoad());
    },
    current() {
      return validMap(inUse.entries);
    },
    entries() {
      return inUse.entries;
    },
    saveAgentDefinition(input) {
      return enqueue(() => mutate(input, "save"));
    },
    removeAgentDefinition(input) {
      return enqueue(() => mutate(input, "remove"));
    },
    reread() {
      return enqueue(async () => {
        await trackedLoad();
        const state = await refreshState();
        return published.take(revisionsInUse(), state.diagnostics);
      });
    },
  };
}
