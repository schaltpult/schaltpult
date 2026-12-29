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
import { documentRevision } from "./agentDefinitionStoreSupport.js";
import {
  mutateSetting,
  settingsMutationRejected,
  type SettingsMutationResult,
} from "./settingsMutation.js";
import { createPublishedView, type ConfigFileChange } from "./configFileWatch.js";
import { writeAtomicFile } from "../storage/atomicDocumentFile.js";
import { createDurableDocument } from "../storage/durableDocument.js";
import { cloneOwnKeys } from "../storage/dictionary.js";
import type { Log } from "../util/log.js";
import { isPlainObject } from "../util/guards.js";
import { omitKeys, readJsonDocument, serializeKnownFirst } from "../storage/jsonDocumentCodec.js";

export type { SettingsMutationAccepted, SettingsMutationRejected, SettingsMutationResult } from "./settingsMutation.js";

/** settings.json lives beside the configured agents.json, not in the state dir. */
export function settingsPathFor(configPath: string): string {
  return resolve(dirname(configPath), "settings.json");
}

type SettingsErrorKind = "malformed" | "unreadable" | "unsupported-version" | "config-dir";
type SettingsError = { kind: SettingsErrorKind; detail: string };

type SettingsSnapshot =
  | { state: "ready"; version: 1; settings: Readonly<Record<string, unknown>>; diagnostics: string[] }
  | { state: "error"; error: SettingsError; diagnostics: string[] };

type SettingsStoreOptions = {
  /** Resolved config directory — the store never resolves env or paths itself. */
  configDir: string;
  log: Log;
  /** When provided, refresh-time diagnostics are handed to this callback
   * instead of logged immediately (the caller applies the effective level
   * first). Initial-load diagnostics always log immediately. */
  onRefreshDiagnostics?: (diagnostics: string[]) => void;
};

type SettingsSaveInput = {
  key: SettingsKey;
  value: unknown;
  /** null = the key must not exist yet (creation). */
  expectedRevision: string | null;
};

type SettingsRemoveInput = {
  key: SettingsKey;
  expectedRevision: string | null;
};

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
  /** The values in use: those of the last readable file. */
  let inUse: ReadyState = { state: "ready", settings: {}, extras: {}, diagnostics: [] };
  const published = createPublishedView();
  const loggedDiagnostics = new Set<string>();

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
      return { state: "ready", settings: cloneOwnKeys({}), extras: {}, diagnostics: [] };
    }
    if (read.status === "error") {
      return { state: "error", error: { kind: read.kind, detail: read.detail }, diagnostics: [read.detail] };
    }
    if (!isPlainObject(read.document.settings)) {
      const detail = `${path} must carry a settings object`;
      return { state: "error", error: { kind: "malformed", detail }, diagnostics: [detail] };
    }
    const settings = cloneOwnKeys(read.document.settings);
    return { state: "ready", settings, extras: omitKeys(read.document, ["version", "settings"]), diagnostics: diagnose(settings, path) };
  }

  function revisionsInUse(): Map<string, string> {
    return new Map(Object.keys(inUse.settings).map(key => [key, settingsEntryRevision(key, inUse.settings[key])]));
  }

  const document = createDurableDocument<LoadedState>({
    log: options.log,
    read: readState,
    adopt(state) {
      if (state.state === "ready") inUse = state;
      published.start(revisionsInUse(), state.diagnostics);
    },
    onFirstLoad(state) {
      logDiagnostics(state.diagnostics);
    },
    onRefresh(state) {
      emitDiagnostics(state.diagnostics);
    },
  });

  function refreshState(): Promise<LoadedState> {
    return document.refresh();
  }

  const reject = settingsMutationRejected;

  async function mutate(input: SettingsSaveInput | SettingsRemoveInput, kind: "save" | "remove"): Promise<SettingsMutationResult> {
    const state = await refreshState();
    if (state.state === "error") {
      options.log.warn(`settings store: refused write — ${state.error.detail}`);
      return reject("config-error", null, null, null, state.error.detail);
    }
    if (!resolved.ok) return reject("config-error", null, null, null, resolved.detail);
    return mutateSetting({
      kind,
      key: input.key,
      ...(kind === "save" ? { value: (input as SettingsSaveInput).value } : {}),
      expectedRevision: input.expectedRevision,
      revision: settingsRevision(state.settings),
      reject,
      prepare: () => ({
        ok: true,
        settings: state.settings,
        clone: cloneOwnKeys,
        commit: ({ next, stored, present, kind: planned }) =>
          commit(resolved.configDir, state, next, input.key, stored, planned === "save" && !present),
      }),
    });
  }

  async function commit(
    directory: string,
    state: ReadyState,
    next: Record<string, unknown>,
    key: string,
    stored: unknown,
    created: boolean,
  ): Promise<SettingsMutationResult> {
    const written = await document.commitAtomic(
      () => writeAtomicFile(directory, "settings.json", serialize(state.extras, next)),
      { stateDir: directory, fileName: "settings.json", failureLabel: "settings store: write failed" },
    );
    if (!written.ok) return reject("write-failed", null, null, null, written.diagnostic);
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
      const state = document.resolved() ?? await document.trackedLoad();
      if (state.state === "error") {
        return { state: "error", error: state.error, diagnostics: [...state.diagnostics] };
      }
      return { state: "ready", version: 1, settings: cloneOwnKeys(state.settings), diagnostics: [...state.diagnostics] };
    },
    current() {
      return cloneOwnKeys(inUse.settings);
    },
    save(input) {
      return document.enqueue(() => mutate(input, "save"));
    },
    remove(input) {
      return document.enqueue(() => mutate(input, "remove"));
    },
    reread() {
      return document.enqueue(async () => {
        await document.trackedLoad();
        const state = await refreshState();
        return published.take(revisionsInUse(), state.diagnostics);
      });
    },
  };
}
