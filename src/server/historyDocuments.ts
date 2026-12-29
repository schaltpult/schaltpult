// The durable, versioned, project-keyed documents the standalone server
// keeps under the application state root: history.json,
// session-capabilities.json, session-options.json, session-commands.json,
// prompt-history.json and unsent.json.
// Each document holds one envelope (`{version:1, projects:{<projectId>: <project slice>}}`)
// and is written through one FIFO mutation tail with same-directory temp +
// fsync + atomic rename. The shipped historyStore/capabilityCache/
// optionsCache/commandsCache are reused byte-for-byte over a project-scoped
// WorkspaceStateLike view; no transcript, env, token or operation id has a
// path into any document, and sent messages only into prompt-history.json
// and unsent ones only into unsent.json. Reads are defensive: ENOENT is an empty ready
// document, a content defect is an explicit error state with no write path, and
// a read fault keeps the last good projection answerable. No DOM, vscode or
// webview imports.

import { join } from "node:path";
import {
  CAPABILITY_CACHE_STORAGE_KEY,
  createCapabilityCache,
  type CapabilityCache,
} from "../discovery/capabilityCache.js";
import { COMMANDS_CACHE_STORAGE_KEY, createCommandsCache, type CommandsCache } from "../discovery/commandsCache.js";
import type { WorkspaceStateLike } from "../discovery/consent.js";
import {
  createHistoryRecorder,
  createHistoryStore,
  HISTORY_STORAGE_KEY,
  type HistoryEntry,
  type HistoryRecorder,
  type HistoryStore,
  type HistoryTimer,
  type ReconcileInput,
} from "../chat/historyStore.js";
import { OPTIONS_CACHE_STORAGE_KEY, createOptionsCache, type OptionsCache } from "../chat/optionsCache.js";
import { createPromptHistory, PROMPT_HISTORY_STORAGE_KEY, type PromptHistory } from "../chat/promptHistory.js";
import { createUnsentStore, UNSENT_STORAGE_KEY, type UnsentStore } from "../chat/unsentStore.js";
import { getOwnValue, setOwnValue } from "../storage/dictionary.js";
import { omitKeys, readJsonDocument, serializeKnownFirst } from "../storage/jsonDocumentCodec.js";
import { normalizeStateDir, type StateDirInput } from "../storage/atomicDocumentFile.js";
import { createDurableDocument } from "../storage/durableDocument.js";
import { errorMessage } from "../util/errorMessage.js";
import { noopLog, type Log } from "../util/log.js";
import { isPlainObject } from "../util/guards.js";
import { createEmitter } from "../util/emitter.js";

const HISTORY_FILE = "history.json";
const SESSION_CAPABILITIES_FILE = "session-capabilities.json";
const SESSION_OPTIONS_FILE = "session-options.json";
const SESSION_COMMANDS_FILE = "session-commands.json";
const PROMPT_HISTORY_FILE = "prompt-history.json";
const UNSENT_FILE = "unsent.json";

/** Top-level document envelope version (inner stores version their own payloads). */
const HISTORY_DOCUMENT_VERSION = 1;
/** Retention decision: one trailing 1 s debounce for history writes. */
const DEFAULT_HISTORY_FLUSH_MS = 1000;

export type ProjectHistoryStores = {
  readonly projectId: string;
  readonly history: HistoryStore;
  readonly capabilities: CapabilityCache;
  readonly options: OptionsCache;
  readonly commands: CommandsCache;
  readonly prompts: PromptHistory;
  readonly unsent: UnsentStore;
  /** The per-project recorder always provides `forget`: the Agents session's
   * forget goes through it (the notifying seam), so a wiring that omitted it
   * must fail to compile instead of silently doing nothing. */
  readonly recorder: HistoryRecorder & Required<Pick<HistoryRecorder, "forget">>;
  /** Prune local entries absent from a complete sweep. Unlike the raw
   * `history.reconcile`, a prune notifies the change listeners so every bound
   * tab re-projects; a sweep that prunes nothing stays silent. */
  reconcile(input: ReconcileInput): number;
  /** Fires synchronously after every recorder, capability, options or commands update. */
  onChange(listener: () => void): () => void;
  /** Flush the debounced history write and every document queue; never rejects. */
  flush(): Promise<void>;
};

type DocumentState = { kind: "ready" } | { kind: "error"; fault: "content" | "path" | "state-dir"; detail: string };

type HistoryDocumentsState = {
  history: DocumentState;
  capabilities: DocumentState;
  options: DocumentState;
  commands: DocumentState;
  prompts: DocumentState;
  unsent: DocumentState;
};

type DocumentKey = keyof HistoryDocumentsState;

/** `failed` lists the document files whose drop write was rejected. */
type DropProjectResult = { ok: boolean; failed: string[] };

export type HistoryDocuments = {
  /** Reads the documents once; resolves even for an error state. */
  load(): Promise<void>;
  /** One memoized project-scoped store set. */
  forProject(projectId: string): ProjectHistoryStores;
  /** Drops a project's slice from every document (persisted atomically).
   * Never rejects; a write that did not land is reported by file name so the
   * caller can say the namespace may still be on disk. */
  dropProject(projectId: string): Promise<DropProjectResult>;
  /** A setting changed: remove the sent and unsent messages of every project that keeps none. */
  applyPromptSetting(): void;
  /** Await every queued document write; never rejects. */
  flush(): Promise<void>;
  state(): HistoryDocumentsState;
};

type HistoryDocumentsOptions = {
  stateDir: StateDirInput;
  log: Log;
  /** History debounce window; defaults to the shipped 1000 ms. */
  flushMs?: number;
  /** The history store's injectable timer seam (tests). */
  timerFactory?(): HistoryTimer;
  /** The agent definition fingerprint per project and agent; gates the options
   * cache like the capability cache. Absent = no gating (tests). */
  fingerprintFor?(projectId: string, agentName: string): string | undefined;
  /** Does this project save sent prompts? Absent = yes (tests). */
  savesPrompts?(projectId: string): boolean;
  /** Does this project save unsent messages? Absent = yes (tests). */
  keepsUnsent?(projectId: string): boolean;
};

type ReadResult =
  | { kind: "ready"; projects: Record<string, unknown>; extras: Record<string, unknown> }
  | { kind: "error"; fault: "content" | "path"; detail: string };

type Document = {
  readonly fileName: string;
  readProject(projectId: string): unknown;
  hasProject(projectId: string): boolean;
  projectIds(): readonly string[];
  writeProject(projectId: string, slice: unknown): Promise<void> | undefined;
  removeProject(projectId: string): Promise<void> | undefined;
  state(): DocumentState;
  load(): Promise<void>;
  flush(): Promise<void>;
};

function serialize(projects: Record<string, unknown>, extras: Record<string, unknown>): string {
  return serializeKnownFirst([["version", HISTORY_DOCUMENT_VERSION], ["projects", projects]], extras);
}

function createDocument(options: {
  fileName: string;
  resolved: { ok: true; stateDir: string } | { ok: false; detail: string };
  log: Log;
  /** An outdated copy is worse than none: remove the file when a write fails. */
  removeOnFailure?: boolean;
}): Document {
  let projects: Record<string, unknown> = {};
  let extras: Record<string, unknown> = {};
  let publicState: DocumentState = { kind: "ready" };

  function reportWarn(detail: string): void {
    options.log.warn(`historyDocuments: ${options.fileName}: ${detail}`);
  }

  async function readState(): Promise<ReadResult> {
    if (!options.resolved.ok) {
      return { kind: "error", fault: "path", detail: options.resolved.detail };
    }
    const path = join(options.resolved.stateDir, options.fileName);
    const read = await readJsonDocument(path, {
      versions: [HISTORY_DOCUMENT_VERSION],
      includeParserMessage: false,
    });
    if (read.status === "empty") {
      return { kind: "ready", projects: {}, extras: {} };
    }
    if (read.status === "error") {
      return { kind: "error", fault: read.kind === "unreadable" ? "path" : "content", detail: read.detail };
    }
    if (!isPlainObject(read.document.projects)) {
      return { kind: "error", fault: "content", detail: `${path} must carry a projects object` };
    }
    const nextProjects: Record<string, unknown> = {};
    for (const key of Object.keys(read.document.projects)) {
      setOwnValue(nextProjects, key, getOwnValue(read.document.projects, key));
    }
    return { kind: "ready", projects: nextProjects, extras: omitKeys(read.document, ["version", "projects"]) };
  }

  const document = createDurableDocument<ReadResult>({
    log: options.log,
    read: readState,
    adopt(read) {
      if (read.kind === "ready") {
        projects = read.projects;
        extras = read.extras;
        publicState = { kind: "ready" };
        return;
      }
      publicState = { kind: "error", fault: read.fault, detail: read.detail };
      reportWarn(read.detail);
      // A path fault says nothing about the document itself, so the last known
      // projection stays answerable; a content defect cannot be trusted at all.
      if (read.fault !== "path") projects = {};
    },
  });

  function enqueueWrite(): Promise<void> | undefined {
    if (publicState.kind !== "ready" || !options.resolved.ok) return undefined;
    // Capture the whole document at the update's instant — never at write time.
    const payload = serialize(projects, extras);
    return document.enqueueWrite(payload, {
      stateDir: options.resolved.stateDir,
      fileName: options.fileName,
      failureLabel: `historyDocuments: ${options.fileName}: write failed`,
      ...(options.removeOnFailure === true ? { removeOnFailure: true } : {}),
    });
  }

  return {
    fileName: options.fileName,
    readProject(projectId) {
      return getOwnValue(projects, projectId);
    },
    hasProject(projectId) {
      return Object.hasOwn(projects, projectId);
    },
    projectIds: () => Object.keys(projects),
    writeProject(projectId, slice) {
      if (publicState.kind !== "ready" || !options.resolved.ok) return undefined;
      setOwnValue(projects, projectId, slice);
      return enqueueWrite();
    },
    removeProject(projectId) {
      if (publicState.kind !== "ready" || !options.resolved.ok) return undefined;
      if (!Object.hasOwn(projects, projectId)) return undefined;
      delete projects[projectId];
      return enqueueWrite();
    },
    state: () => publicState,
    load: () => document.trackedLoad().then(() => undefined),
    flush: () => document.flush(),
  };
}

// --- history slice conversion (projectId -> agentName -> entry list) --------

type EntryWithoutAgent = Omit<HistoryEntry, "agentName">;

const KNOWN_ENTRY_KEYS = ["cwd", "sessionId", "title", "firstPrompt", "createdAt", "lastActiveAt", "pinned"] as const;

/** Valid entry shape (the shipped historyStore filter, minus the keyed agentName). */
function isEntryShape(raw: unknown): raw is Record<string, unknown> {
  return isPlainObject(raw)
    && typeof raw.cwd === "string"
    && typeof raw.sessionId === "string"
    && (raw.title === undefined || typeof raw.title === "string")
    && (raw.firstPrompt === undefined || typeof raw.firstPrompt === "string")
    && (raw.pinned === undefined || raw.pinned === true)
    && typeof raw.createdAt === "number"
    && typeof raw.lastActiveAt === "number";
}

/** Flatten the persisted `agents` dictionary back into the shipped entries array. */
function flattenHistory(slice: unknown): { version: 1; entries: HistoryEntry[] } {
  const entries: HistoryEntry[] = [];
  if (
    isPlainObject(slice)
    && slice.version === 1
    && isPlainObject(slice.agents)
  ) {
    for (const agentName of Object.keys(slice.agents)) {
      const list = getOwnValue(slice.agents, agentName);
      if (!Array.isArray(list)) continue;
      for (const raw of list) {
        if (!isEntryShape(raw)) continue;
        entries.push({ ...(raw as EntryWithoutAgent), agentName });
      }
    }
  }
  return { version: 1, entries };
}

/** Known fields in their canonical order, then the entry's unknown keys. */
function storedEntry(raw: Record<string, unknown>): EntryWithoutAgent {
  const out: Record<string, unknown> = {
    cwd: raw.cwd,
    sessionId: raw.sessionId,
    ...(typeof raw.title === "string" ? { title: raw.title } : {}),
    ...(typeof raw.firstPrompt === "string" ? { firstPrompt: raw.firstPrompt } : {}),
    createdAt: raw.createdAt,
    lastActiveAt: raw.lastActiveAt,
    ...(raw.pinned === true ? { pinned: true as const } : {}),
  };
  for (const key of Object.keys(raw)) {
    if (key === "agentName" || (KNOWN_ENTRY_KEYS as readonly string[]).includes(key)) continue;
    setOwnValue(out, key, getOwnValue(raw, key));
  }
  return out as unknown as EntryWithoutAgent;
}

/** Regroup the shipped entries array by agentName (agentName is the key).
 * Unknown entry fields survive, and malformed entries from the previous slice
 * are re-emitted verbatim instead of being silently dropped. */
function regroupHistory(value: unknown, previousSlice: unknown): { version: 1; agents: Record<string, unknown[]> } {
  const currentByAgent = new Map<string, Array<Record<string, unknown>>>();
  const entries = isPlainObject(value) && Array.isArray(value.entries) ? value.entries : [];
  for (const raw of entries) {
    if (!isPlainObject(raw)) continue;
    const agentName = raw.agentName;
    if (typeof agentName !== "string") continue;
    if (!isEntryShape(raw)) continue;
    const list = currentByAgent.get(agentName) ?? [];
    list.push(raw);
    currentByAgent.set(agentName, list);
  }
  const previousByAgent = new Map<string, unknown[]>();
  if (isPlainObject(previousSlice) && previousSlice.version === 1 && isPlainObject(previousSlice.agents)) {
    for (const agentName of Object.keys(previousSlice.agents)) {
      const list = getOwnValue(previousSlice.agents, agentName);
      if (Array.isArray(list)) previousByAgent.set(agentName, list);
    }
  }
  const agents: Record<string, unknown[]> = {};
  const handled = new Set<string>();
  for (const agentName of [...previousByAgent.keys(), ...currentByAgent.keys()]) {
    if (handled.has(agentName)) continue;
    handled.add(agentName);
    const current = currentByAgent.get(agentName) ?? [];
    const previous = previousByAgent.get(agentName) ?? [];
    const currentByKey = new Map<string, Record<string, unknown>>();
    for (const entry of current) {
      const key = JSON.stringify([entry.cwd, entry.sessionId]);
      if (!currentByKey.has(key)) currentByKey.set(key, entry);
    }
    const used = new Set<Record<string, unknown>>();
    const out: unknown[] = [];
    for (const raw of previous) {
      if (!isPlainObject(raw) || !isEntryShape(raw)) {
        out.push(raw); // malformed entry: preserved verbatim
        continue;
      }
      const replacement = currentByKey.get(JSON.stringify([raw.cwd, raw.sessionId]));
      if (replacement === undefined || used.has(replacement)) continue; // removed by the store
      used.add(replacement);
      out.push(storedEntry(replacement));
    }
    for (const raw of current) {
      if (used.has(raw)) continue;
      out.push(storedEntry(raw));
    }
    if (out.length > 0) setOwnValue(agents, agentName, out);
  }
  return { version: 1, agents };
}

function identityView(store: Map<string, unknown>, key: string): WorkspaceStateLike {
  return {
    get(requested) {
      return requested === key ? store.get(key) : undefined;
    },
    update(requested, value) {
      if (requested === key) store.set(key, value);
    },
  };
}

type DocumentConverter = {
  read(slice: unknown): unknown;
  write(value: unknown, previousSlice: unknown): unknown;
};

const identityConverter: DocumentConverter = {
  read: (slice) => slice,
  write: (value) => value,
};

function documentView(
  document: Document,
  projectId: string,
  key: string,
  current: () => boolean,
  onStale: () => void,
  convert: DocumentConverter = identityConverter,
): WorkspaceStateLike {
  return {
    get(requested) {
      if (requested !== key) return undefined;
      if (!current()) { onStale(); return undefined; }
      return convert.read(document.readProject(projectId));
    },
    update(requested, value) {
      if (requested !== key) return undefined;
      if (!current()) { onStale(); return undefined; }
      return document.writeProject(projectId, convert.write(value, document.readProject(projectId)));
    },
  };
}

function buildStores(
  projectId: string,
  views: Record<DocumentKey, WorkspaceStateLike>,
  log: Log,
  options: {
    flushMs?: number;
    timerFactory?(): HistoryTimer;
    fingerprintOf?(agentName: string): string | undefined;
    savesPrompts?(): boolean;
    keepsUnsent?(): boolean;
    flushDocuments(): Promise<void>;
  },
): ProjectHistoryStores {
  const listeners = createEmitter({ isolateErrors: true });
  function notify(): void {
    // A listener never throws into the writer.
    listeners.emit();
  }

  const history = createHistoryStore(views.history, {
    flushMs: options.flushMs ?? DEFAULT_HISTORY_FLUSH_MS,
    ...(options.timerFactory === undefined ? {} : { timerFactory: options.timerFactory }),
    log,
  });
  const rawCapabilities = createCapabilityCache(views.capabilities, { log });
  const rawOptions = createOptionsCache(views.options, {
    log,
    ...(options.fingerprintOf === undefined ? {} : { fingerprintOf: options.fingerprintOf }),
  });
  const rawCommands = createCommandsCache(views.commands, { log });

  const capabilities: CapabilityCache = {
    update(agentName, record) {
      rawCapabilities.update(agentName, record);
      notify();
    },
    get: (agentName) => rawCapabilities.get(agentName),
    snapshot: () => rawCapabilities.snapshot(),
    negotiatedVersion: (agentName, fingerprint) => rawCapabilities.negotiatedVersion(agentName, fingerprint),
    recordNegotiatedVersion(agentName, fingerprint, record) {
      rawCapabilities.recordNegotiatedVersion(agentName, fingerprint, record);
      notify();
    },
    flush: () => rawCapabilities.flush(),
  };
  const optionsCache: OptionsCache = {
    update(agentName, view, spawnedFingerprint) {
      rawOptions.update(agentName, view, spawnedFingerprint);
      notify();
    },
    get: (agentName) => rawOptions.get(agentName),
    flush: () => rawOptions.flush(),
  };
  const commandsCache: CommandsCache = {
    update(agentName, view) {
      rawCommands.update(agentName, view);
      notify();
    },
    get: (agentName) => rawCommands.get(agentName),
    flush: () => rawCommands.flush(),
  };

  const prompts = createPromptHistory(views.prompts, { enabled: options.savesPrompts ?? (() => true), log });

  const unsent = createUnsentStore(views.unsent, {
    enabled: options.keepsUnsent ?? (() => true), log,
    ...(options.flushMs === undefined ? {} : { flushMs: options.flushMs }),
  });

  const base = createHistoryRecorder(history);
  const recorder: ProjectHistoryStores["recorder"] = {
    onSessionNew(agentName, cwd, sessionId, firstPrompt) {
      base.onSessionNew(agentName, cwd, sessionId, firstPrompt);
      notify();
    },
    onTitle(agentName, cwd, sessionId, title) {
      base.onTitle(agentName, cwd, sessionId, title);
      notify();
    },
    onActivity(agentName, cwd, sessionId) {
      base.onActivity(agentName, cwd, sessionId);
      notify();
    },
    forget(agentName, cwd, sessionId) {
      history.forget(agentName, cwd, sessionId);
      unsent.forget(agentName, cwd, sessionId);
      notify();
    },
    onPin(agentName, cwd, sessionId, pinned) {
      history.pin(agentName, cwd, sessionId, pinned);
      notify();
    },
    isPinned: (agentName, cwd, sessionId) => history.entryFor(agentName, cwd, sessionId)?.pinned === true,
    onPrompt: (agentName, cwd, sessionId, text) => prompts.record({ agentName, cwd, sessionId, text }),
    titleOf(agentName, cwd, sessionId) {
      return history.entryFor(agentName, cwd, sessionId)?.title;
    },
  };

  async function flush(): Promise<void> {
    const results = await Promise.allSettled([history.dispose(), rawCapabilities.flush(), rawOptions.flush(), rawCommands.flush(), prompts.flush(), unsent.flush()]);
    for (const result of results) {
      if (result.status === "rejected") log.error(`historyDocuments: flush failed: ${errorMessage(result.reason)}`);
    }
    await options.flushDocuments();
  }

  return {
    projectId,
    history,
    capabilities,
    options: optionsCache,
    commands: commandsCache,
    prompts,
    unsent,
    recorder,
    onChange(listener) {
      return listeners.on(listener);
    },
    reconcile(input) {
      const pruned = history.reconcile(input);
      if (pruned > 0) notify();
      return pruned;
    },
    flush,
  };
}

/** In-memory store set for hand-built runtimes and tests (no disk). */
export function createMemoryHistoryStores(projectId: string): ProjectHistoryStores {
  const map = new Map<string, unknown>();
  return buildStores(
    projectId,
    {
      history: identityView(map, HISTORY_STORAGE_KEY),
      capabilities: identityView(map, CAPABILITY_CACHE_STORAGE_KEY),
      options: identityView(map, OPTIONS_CACHE_STORAGE_KEY),
      commands: identityView(map, COMMANDS_CACHE_STORAGE_KEY),
      prompts: identityView(map, PROMPT_HISTORY_STORAGE_KEY),
      unsent: identityView(map, UNSENT_STORAGE_KEY),
    },
    noopLog,
    { flushDocuments: async () => {} },
  );
}

type DocumentDef = {
  key: DocumentKey;
  fileName: string;
  storageKey: string;
  removeOnFailure?: boolean;
  convert?: DocumentConverter;
};

/** Single table for the six project-keyed documents: store binding, file name,
 * view converter and flush/state wiring all derive from it. */
const DOCUMENT_DEFS: readonly DocumentDef[] = [
  { key: "history", fileName: HISTORY_FILE, storageKey: HISTORY_STORAGE_KEY, convert: { read: flattenHistory, write: regroupHistory } },
  { key: "capabilities", fileName: SESSION_CAPABILITIES_FILE, storageKey: CAPABILITY_CACHE_STORAGE_KEY },
  { key: "options", fileName: SESSION_OPTIONS_FILE, storageKey: OPTIONS_CACHE_STORAGE_KEY },
  { key: "commands", fileName: SESSION_COMMANDS_FILE, storageKey: COMMANDS_CACHE_STORAGE_KEY },
  { key: "prompts", fileName: PROMPT_HISTORY_FILE, storageKey: PROMPT_HISTORY_STORAGE_KEY },
  { key: "unsent", fileName: UNSENT_FILE, storageKey: UNSENT_STORAGE_KEY, removeOnFailure: true },
];

export function createHistoryDocuments(options: HistoryDocumentsOptions): HistoryDocuments {
  const resolved = normalizeStateDir(options.stateDir);
  const documentMap = new Map<DocumentKey, Document>();
  for (const def of DOCUMENT_DEFS) {
    documentMap.set(def.key, createDocument({
      fileName: def.fileName,
      resolved,
      log: options.log,
      ...(def.removeOnFailure === true ? { removeOnFailure: true } : {}),
    }));
  }
  const documents = DOCUMENT_DEFS.map((def) => documentMap.get(def.key)!);
  const stores = new Map<string, ProjectHistoryStores>();
  // A dropped project's slice must not be resurrected by a stale store's
  // pending debounced write: each store set is bound to the epoch it was minted
  // in, and dropProject invalidates it.
  const epochs = new Map<string, number>();
  // A dropped project's store set may still try to write; the first refused
  // write is reported once (the rest are the same stale store).
  const staleLogged = new Set<string>();
  let loading: Promise<void> | undefined;

  function currentEpoch(projectId: string): number {
    return epochs.get(projectId) ?? 0;
  }

  async function flushDocuments(): Promise<void> {
    await Promise.all(documents.map((document) => document.flush()));
  }

  function forProject(projectId: string): ProjectHistoryStores {
    const existing = stores.get(projectId);
    if (existing !== undefined) return existing;
    const epoch = currentEpoch(projectId);
    const current = (): boolean => currentEpoch(projectId) === epoch;
    const fingerprintFor = options.fingerprintFor;
    const fingerprintOption = fingerprintFor === undefined
      ? {}
      : { fingerprintOf: (agentName: string) => fingerprintFor(projectId, agentName) };
    const onStale = (): void => {
      if (staleLogged.has(projectId)) return;
      staleLogged.add(projectId);
      options.log.warn(`historyDocuments: ignored a write from a dropped project ${projectId}`);
    };
    const views = Object.fromEntries(DOCUMENT_DEFS.map((def) => [
      def.key,
      documentView(
        documentMap.get(def.key)!,
        projectId,
        def.storageKey,
        current,
        onStale,
        def.convert ?? identityConverter,
      ),
    ])) as Record<DocumentKey, WorkspaceStateLike>;
    const built = buildStores(
      projectId,
      views,
      options.log,
      {
        ...(options.flushMs === undefined ? {} : { flushMs: options.flushMs }),
        ...(options.timerFactory === undefined ? {} : { timerFactory: options.timerFactory }),
        ...fingerprintOption,
        savesPrompts: () => options.savesPrompts?.(projectId) ?? true,
        keepsUnsent: () => options.keepsUnsent?.(projectId) ?? true,
        flushDocuments,
      },
    );
    stores.set(projectId, built);
    return built;
  }

  return {
    load() {
      if (loading === undefined) {
        loading = Promise.all(documents.map((document) => document.load())).then(() => undefined);
      }
      return loading;
    },
    forProject,
    async dropProject(projectId) {
      epochs.set(projectId, currentEpoch(projectId) + 1);
      const writes: Array<{ fileName: string; write: Promise<void> }> = [];
      for (const document of documents) {
        if (!document.hasProject(projectId)) continue;
        const write = document.removeProject(projectId);
        if (write !== undefined) writes.push({ fileName: document.fileName, write });
      }
      stores.delete(projectId);
      const results = await Promise.allSettled(writes.map(entry => entry.write));
      const failed: string[] = [];
      results.forEach((result, index) => {
        if (result.status !== "rejected") return;
        failed.push(writes[index]!.fileName);
        options.log.error(`historyDocuments: drop failed: ${errorMessage(result.reason)}`);
      });
      return { ok: failed.length === 0, failed };
    },
    applyPromptSetting() {
      for (const store of stores.values()) {
        store.prompts.settingChanged();
        store.unsent.settingChanged();
      }
      const promptsDoc = documentMap.get("prompts")!;
      const unsentDoc = documentMap.get("unsent")!;
      for (const [document, saves] of [[promptsDoc, options.savesPrompts], [unsentDoc, options.keepsUnsent]] as const) {
        for (const projectId of document.projectIds()) {
          if (stores.has(projectId) || saves?.(projectId) !== false) continue;
          // The document logs a failed write itself.
          document.removeProject(projectId)?.catch(() => {});
        }
      }
    },
    async flush() {
      await flushDocuments();
    },
    state() {
      const states = {} as HistoryDocumentsState;
      for (const def of DOCUMENT_DEFS) states[def.key] = documentMap.get(def.key)!.state();
      return states;
    },
  };
}
