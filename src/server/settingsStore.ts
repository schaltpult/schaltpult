// The only reader/writer of the standalone global behavioral
// settings document. Versioned `{ version: 1, settings: {...} }` in the CONFIG
// directory (next to agents.json), never the state dir. One FIFO mutation tail,
// same-directory temp + atomic rename, per-key content-hash compare-and-commit.
// A corrupt/future-version/unreadable file is an explicit error state: no write
// path is reachable from it. Unknown or wrong-typed stored keys are preserved
// verbatim with diagnostics — never coerced, never silently dropped.

import { dirname, isAbsolute, join, resolve } from "node:path";
import {
  isSettingsKey,
  settingsEntryRevision,
  validateSettingValue,
  type SettingsKey,
} from "./settings.js";
import {
  casDecision,
  commitAtomicWrite,
  createMutationQueue,
  documentRevision,
  settingsMutationRejected,
  storedSetting,
  writeAtomicFile,
} from "./agentDefinitionStoreSupport.js";
import { createPublishedView, type ConfigFileChange } from "./configFileWatch.js";
import type { Log } from "../util/log.js";
import { isPlainObject } from "../util/guards.js";
import { omitKeys, readJsonDocument, serializeKnownFirst } from "../storage/jsonDocumentCodec.js";

/** settings.json lives beside the configured agents.json, not in the state dir. */
export function settingsPathFor(configPath: string): string {
  return resolve(dirname(configPath), "settings.json");
}

export type SettingsErrorKind = "malformed" | "unreadable" | "unsupported-version" | "config-dir";
export type SettingsError = { kind: SettingsErrorKind; detail: string };

export type SettingsSnapshot =
  | { state: "ready"; version: 1; settings: Readonly<Record<string, unknown>>; diagnostics: string[] }
  | { state: "error"; error: SettingsError; diagnostics: string[] };

export type SettingsStoreOptions = {
  /** Resolved config directory — the store never resolves env or paths itself. */
  configDir: string;
  log: Log;
  /** When provided, refresh-time diagnostics are handed to this callback
   * instead of logged immediately (the caller applies the effective level
   * first). Initial-load diagnostics always log immediately. */
  onRefreshDiagnostics?: (diagnostics: string[]) => void;
};

export type SettingsSaveInput = {
  key: SettingsKey;
  value: unknown;
  /** null = the key must not exist yet (creation). */
  expectedRevision: string | null;
};

export type SettingsRemoveInput = {
  key: SettingsKey;
  expectedRevision: string | null;
};

export type SettingsMutationAccepted = {
  ok: true;
  /** Content hash of the stored entry; null after a remove. */
  entryRevision: string | null;
  /** Document revision after the committed write. */
  revision: string;
  created: boolean;
};

export type SettingsMutationRejected = {
  ok: false;
  reason: "stale" | "not-found" | "invalid" | "write-failed" | "config-error";
  entryRevision: string | null;
  revision: string | null;
  /** The stored raw value (invalid values included); null when absent. */
  current: unknown;
  diagnostic?: string;
};

export type SettingsMutationResult = SettingsMutationAccepted | SettingsMutationRejected;

export type SettingsStore = {
  /** The committed snapshot; loads once. Never creates a file or directory. */
  load(): Promise<SettingsSnapshot>;
  /** Committed stored values (raw), synchronously. Empty before the first load resolves. */
  current(): Readonly<Record<string, unknown>>;
  save(input: SettingsSaveInput): Promise<SettingsMutationResult>;
  remove(input: SettingsRemoveInput): Promise<SettingsMutationResult>;
  /** Read the file again after an edit by hand. A file that cannot be used
   * leaves the last good values in `current()`. */
  reread(): Promise<ConfigFileChange>;
};

type ReadyState = {
  state: "ready";
  settings: Record<string, unknown>;
  extras: Record<string, unknown>;
  diagnostics: string[];
};
type LoadedState = ReadyState | { state: "error"; error: SettingsError; diagnostics: string[] };

function normalizeConfigDir(input: string): { ok: true; configDir: string } | { ok: false; detail: string } {
  return isAbsolute(input)
    ? { ok: true, configDir: input }
    : { ok: false, detail: "settings config directory must be an absolute path" };
}

/** Own-key-safe clone: `__proto__` stays an own data property, never a prototype. */
function cloneSettings(settings: Readonly<Record<string, unknown>>): Record<string, unknown> {
  const next: Record<string, unknown> = {};
  for (const key of Object.keys(settings)) {
    // Plain assignment would hit the __proto__ setter for a hand-edited key.
    Object.defineProperty(next, key, { value: settings[key], enumerable: true, writable: true, configurable: true });
  }
  return next;
}

function settingsRevision(settings: Readonly<Record<string, unknown>>): string {
  // Separate from the configuration document revision: settings and
  // agent definition broadcast families must never alias.
  return documentRevision([settings]);
}

/** Known keys first, then unknown top-level keys in their original order. */
function serialize(extras: Record<string, unknown>, settings: Readonly<Record<string, unknown>>): string {
  return serializeKnownFirst([["version", 1], ["settings", settings]], extras);
}

export function createSettingsStore(options: SettingsStoreOptions): SettingsStore {
  const resolved = normalizeConfigDir(options.configDir);
  let loading: Promise<LoadedState> | undefined;
  let resolvedState: LoadedState | undefined;
  /** The values in use: those of the last readable file. */
  let inUse: ReadyState = { state: "ready", settings: {}, extras: {}, diagnostics: [] };
  const published = createPublishedView();
  let loadLogged = false;
  const loggedDiagnostics = new Set<string>();
  const enqueue = createMutationQueue();

  function newDiagnostics(diagnostics: readonly string[]): string[] {
    const fresh: string[] = [];
    for (const diagnostic of diagnostics) {
      if (loggedDiagnostics.has(diagnostic)) continue;
      loggedDiagnostics.add(diagnostic);
      fresh.push(diagnostic);
    }
    return fresh;
  }

  function logDiagnostics(diagnostics: readonly string[]): void {
    for (const diagnostic of newDiagnostics(diagnostics)) options.log.warn(`settings: ${diagnostic}`);
  }

  function emitDiagnostics(diagnostics: readonly string[]): void {
    const fresh = newDiagnostics(diagnostics);
    if (fresh.length === 0) return;
    if (options.onRefreshDiagnostics !== undefined) {
      options.onRefreshDiagnostics(fresh);
    } else {
      for (const diagnostic of fresh) options.log.warn(`settings: ${diagnostic}`);
    }
  }

  function diagnose(settings: Readonly<Record<string, unknown>>, path: string): string[] {
    const diagnostics: string[] = [];
    for (const key of Object.keys(settings)) {
      if (!isSettingsKey(key)) {
        diagnostics.push(`settings.json: unknown key ${JSON.stringify(key)} preserved verbatim (not editable)`);
        continue;
      }
      const check = validateSettingValue(key, settings[key]);
      if (!check.ok) diagnostics.push(`${path}: ${check.diagnostic} (preserved verbatim)`);
    }
    return diagnostics;
  }

  async function readState(): Promise<LoadedState> {
    if (!resolved.ok) {
      return {
        state: "error",
        error: { kind: "config-dir", detail: resolved.detail },
        diagnostics: [resolved.detail],
      };
    }
    const path = join(resolved.configDir, "settings.json");
    const read = await readJsonDocument(path, { versions: [1], label: "settings" });
    if (read.status === "empty") {
      return { state: "ready", settings: cloneSettings({}), extras: {}, diagnostics: [] };
    }
    if (read.status === "error") {
      return { state: "error", error: { kind: read.kind, detail: read.detail }, diagnostics: [read.detail] };
    }
    if (!isPlainObject(read.document.settings)) {
      const detail = `${path} must carry a settings object`;
      return { state: "error", error: { kind: "malformed", detail }, diagnostics: [detail] };
    }
    const settings = cloneSettings(read.document.settings);
    return { state: "ready", settings, extras: omitKeys(read.document, ["version", "settings"]), diagnostics: diagnose(settings, path) };
  }

  function loaded(): Promise<LoadedState> {
    if (loading === undefined) loading = readState();
    return loading;
  }

  function trackedLoad(): Promise<LoadedState> {
    return loaded().then((state) => {
      // A mutation may already have replaced the startup snapshot.
      if (resolvedState === undefined) adopt(state);
      if (!loadLogged) {
        loadLogged = true;
        logDiagnostics(state.diagnostics);
      }
      return state;
    });
  }

  function adopt(state: LoadedState): void {
    resolvedState = state;
    if (state.state === "ready") inUse = state;
    published.start(revisionsInUse(), state.diagnostics);
  }

  function revisionsInUse(): Map<string, string> {
    return new Map(Object.keys(inUse.settings).map(key => [key, settingsEntryRevision(key, inUse.settings[key])]));
  }

  /** Re-read inside the FIFO so a hand edit is never overwritten. */
  async function refreshState(): Promise<LoadedState> {
    const state = await readState();
    emitDiagnostics(state.diagnostics);
    adopt(state);
    return state;
  }

  const reject = settingsMutationRejected;

  async function mutate(input: SettingsSaveInput | SettingsRemoveInput, kind: "save" | "remove"): Promise<SettingsMutationResult> {
    const state = await refreshState();
    if (state.state === "error") {
      options.log.warn(`settings store: refused write — ${state.error.detail}`);
      return reject("config-error", null, null, null, state.error.detail);
    }
    if (!resolved.ok) return reject("config-error", null, null, null, resolved.detail);
    if (!isSettingsKey(input.key)) {
      return reject("invalid", null, null, settingsRevision(state.settings), `unknown settings key ${JSON.stringify(input.key)}`);
    }
    const { present, current, entryRevision } = storedSetting(state.settings, input.key);
    const revision = settingsRevision(state.settings);

    if (kind === "remove") {
      const decision = casDecision<unknown>({
        kind,
        present,
        current,
        entryRevision,
        expectedRevision: input.expectedRevision,
        clone: (value) => value,
      });
      if (!decision.ok) return reject(decision.reason, decision.current, decision.entryRevision, revision);
      const next = cloneSettings(state.settings);
      delete next[input.key];
      return commit(resolved.configDir, state, next, input.key, undefined, false);
    }

    const save = input as SettingsSaveInput;
    const check = validateSettingValue(save.key, save.value);
    if (!check.ok) return reject("invalid", current, entryRevision, revision, check.diagnostic);
    const decision = casDecision<unknown>({
      kind: "save",
      present,
      current,
      entryRevision,
      expectedRevision: save.expectedRevision,
      clone: (value) => value,
    });
    if (!decision.ok) return reject(decision.reason, decision.current, decision.entryRevision, revision);
    const next = cloneSettings(state.settings);
    next[save.key] = check.value;
    return commit(resolved.configDir, state, next, save.key, check.value, !present);
  }

  async function commit(
    directory: string,
    state: ReadyState,
    next: Record<string, unknown>,
    key: string,
    stored: unknown,
    created: boolean,
  ): Promise<SettingsMutationResult> {
    const written = await commitAtomicWrite(
      () => writeAtomicFile(directory, "settings.json", serialize(state.extras, next)),
      options.log,
      "settings store: write failed",
      (diagnostic) => reject("write-failed", null, null, null, diagnostic),
    );
    if (written !== null) return written;
    state.settings = next;
    published.saved(key, stored === undefined ? undefined : settingsEntryRevision(key, stored));
    return {
      ok: true,
      entryRevision: stored === undefined ? null : settingsEntryRevision(key, stored),
      revision: settingsRevision(next),
      created,
    };
  }

  return {
    async load() {
      const state = resolvedState ?? await trackedLoad();
      if (state.state === "error") {
        return { state: "error", error: state.error, diagnostics: [...state.diagnostics] };
      }
      return { state: "ready", version: 1, settings: cloneSettings(state.settings), diagnostics: [...state.diagnostics] };
    },
    current() {
      return cloneSettings(inUse.settings);
    },
    save(input) {
      return enqueue(() => mutate(input, "save"));
    },
    remove(input) {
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
