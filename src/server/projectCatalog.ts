// The only reader/writer of `projects.json` under the application state
// root. Versioned document, one FIFO mutation tail, same-directory temp file
// plus atomic rename. A corrupt or future-version file is an explicit error
// state: no write path is reachable from it.

import { randomBytes } from "node:crypto";
import { homedir } from "node:os";
import { basename, isAbsolute, join } from "node:path";
import { omitKeys, readVersionedRecordsState, serializeKnownFirst, type VersionedRecordValidation } from "../storage/jsonDocumentCodec.js";
import {
  createMutationQueue,
  writeAtomicFile,
  type StateDirInput,
  type StateDirResult,
} from "./agentDefinitionStoreSupport.js";
import { errorMessage } from "../util/errorMessage.js";
import type { Log } from "../util/log.js";
import { isPlainObject } from "../util/guards.js";
import { getOwnValue, setOwnValue } from "../storage/dictionary.js";

export type ProjectRecord = {
  id: string;
  displayName: string;
  chosenPath: string;
  canonicalDir: string;
  createdAt: string;
  lastOpenedAt: string;
};

export type CatalogFile = { version: 1; projects: ProjectRecord[] };

export type CatalogErrorKind = "malformed" | "unreadable" | "unsupported-version" | "state-dir";
export type CatalogError = { kind: CatalogErrorKind; detail: string };

export type CatalogSnapshot =
  | { state: "ready"; version: 1; projects: ProjectRecord[]; diagnostics: string[] }
  | { state: "error"; error: CatalogError; diagnostics: string[] };

export type EnsureResult =
  | { ok: true; record: ProjectRecord; created: boolean }
  | { ok: false; reason: "catalog-error" | "catalog-write-failed"; diagnostic: string };

export type TouchResult =
  | { ok: true; record: ProjectRecord }
  | { ok: false; reason: "not-found" }
  | { ok: false; reason: "catalog-error" | "catalog-write-failed"; diagnostic: string };

export type ForgetResult =
  | { ok: true }
  | { ok: false; reason: "not-found" }
  | { ok: false; reason: "catalog-error" | "catalog-write-failed"; diagnostic: string };

export type ProjectCatalog = {
  /** The committed snapshot; loads once. Never creates a file or directory. */
  load(): Promise<CatalogSnapshot>;
  /** Reuse the record for a canonical directory, otherwise mint one durably. */
  ensureProject(input: { chosenPath: string; canonicalDir: string }): Promise<EnsureResult>;
  touchOpenedAt(id: string): Promise<TouchResult>;
  forget(id: string): Promise<ForgetResult>;
};

export type ProjectCatalogOptions = {
  stateDir: StateDirInput;
  log: Log;
};

type RecordEntry = { kind: "record"; record: ProjectRecord; extras: Record<string, unknown> };
type Entry = RecordEntry | { kind: "raw"; raw: unknown };

type ReadyState = {
  state: "ready";
  entries: Entry[];
  extras: Record<string, unknown>;
  diagnostics: string[];
};

type LoadedState =
  | ReadyState
  | { state: "error"; error: CatalogError; diagnostics: string[] };

function isTimestamp(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && !Number.isNaN(Date.parse(value));
}

/**
 * The application state root, outside every project repository. A relative
 * override is an explicit error rather than a cwd-relative path: application
 * metadata must never land inside a user's project.
 */
export function resolveStateDir(env: NodeJS.ProcessEnv, home = homedir()): StateDirResult {
  const explicit = env.SCHALTPULT_STATE_DIR;
  if (explicit !== undefined && explicit.length > 0) {
    if (!isAbsolute(explicit)) {
      return { kind: "error", detail: "SCHALTPULT_STATE_DIR must be an absolute path", diagnostics: [] };
    }
    return { kind: "ready", stateDir: explicit, diagnostics: [] };
  }
  const xdg = env.XDG_STATE_HOME;
  if (xdg !== undefined && xdg.length > 0 && isAbsolute(xdg)) {
    return { kind: "ready", stateDir: join(xdg, "schaltpult"), diagnostics: [] };
  }
  const diagnostics = xdg !== undefined && xdg.length > 0 ? ["XDG_STATE_HOME is not absolute; using the home default"] : [];
  return { kind: "ready", stateDir: join(home, ".local", "state", "schaltpult"), diagnostics };
}

function normalizeStateDir(input: StateDirInput): StateDirResult {
  if (typeof input !== "string") return input;
  if (!isAbsolute(input)) return { kind: "error", detail: "state root must be an absolute path", diagnostics: [] };
  return { kind: "ready", stateDir: input, diagnostics: [] };
}

function validateRecord(value: unknown): { ok: true; record: ProjectRecord } | { ok: false; reason: string } {
  if (!isPlainObject(value)) return { ok: false, reason: "is not an object" };
  const { id, displayName, chosenPath, canonicalDir, createdAt, lastOpenedAt } = value;
  if (typeof id !== "string" || id.length === 0) return { ok: false, reason: "has no non-empty string id" };
  if (typeof displayName !== "string") return { ok: false, reason: "has no string displayName" };
  if (typeof chosenPath !== "string" || !isAbsolute(chosenPath)) return { ok: false, reason: "has no absolute chosenPath" };
  if (typeof canonicalDir !== "string" || !isAbsolute(canonicalDir)) return { ok: false, reason: "has no absolute canonicalDir" };
  if (!isTimestamp(createdAt)) return { ok: false, reason: "has no valid createdAt" };
  if (!isTimestamp(lastOpenedAt)) return { ok: false, reason: "has no valid lastOpenedAt" };
  return { ok: true, record: { id, displayName, chosenPath, canonicalDir, createdAt, lastOpenedAt } };
}

const KNOWN_RECORD_KEYS = ["id", "displayName", "chosenPath", "canonicalDir", "createdAt", "lastOpenedAt"] as const;

/** Known fields first, then the record's unknown fields in their original order. */
function storedRecord(entry: RecordEntry): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const key of KNOWN_RECORD_KEYS) setOwnValue(out, key, entry.record[key]);
  for (const key of Object.keys(entry.extras)) setOwnValue(out, key, getOwnValue(entry.extras, key));
  return out;
}

function serialize(extras: Record<string, unknown>, entries: readonly Entry[]): string {
  const projects = entries.map((entry) => entry.kind === "record" ? storedRecord(entry) : entry.raw);
  return serializeKnownFirst([["version", 1], ["projects", projects]], extras);
}

export function createProjectCatalog(options: ProjectCatalogOptions): ProjectCatalog {
  const resolved = normalizeStateDir(options.stateDir);
  let loading: Promise<LoadedState> | undefined;
  const enqueue = createMutationQueue();

  async function readState(): Promise<LoadedState> {
    const resolvedDiagnostics = resolved.diagnostics;
    return readVersionedRecordsState<Entry>({
      stateDir: resolved.kind === "ready"
        ? { ok: true, stateDir: resolved.stateDir }
        : { ok: false, detail: resolved.detail },
      stateDirErrorDiagnostics: () => [...resolvedDiagnostics],
      baseDiagnostics: resolvedDiagnostics,
      includeBaseOnUnreadable: true,
      fileName: "projects.json",
      versions: [1],
      label: "catalog",
      recordsKey: "projects",
      diagnostics: { document: "projects.json", noun: "project", idField: "id" },
      validate: (value): VersionedRecordValidation<Entry> => {
        const result = validateRecord(value);
        if (!result.ok) return result;
        return {
          ok: true,
          id: result.record.id,
          entry: { kind: "record", record: result.record, extras: omitKeys(value as Record<string, unknown>, KNOWN_RECORD_KEYS) },
        };
      },
      rawEntry: raw => ({ kind: "raw", raw }),
    });
  }

  function loaded(): Promise<LoadedState> {
    if (loading === undefined) loading = readState();
    return loading;
  }

  function publicSnapshot(state: LoadedState): CatalogSnapshot {
    if (state.state === "error") return { state: "error", error: state.error, diagnostics: [...state.diagnostics] };
    return {
      state: "ready",
      version: 1,
      projects: state.entries.flatMap((entry) => entry.kind === "record" ? [entry.record] : []),
      diagnostics: [...state.diagnostics],
    };
  }

  function mintId(entries: readonly Entry[]): string {
    const used = new Set(entries.flatMap((entry) => entry.kind === "record" ? [entry.record.id] : []));
    for (;;) {
      const id = randomBytes(16).toString("base64url");
      if (!used.has(id)) return id;
    }
  }

  /**
   * The mutation precondition: a ready snapshot plus a usable state directory.
   * An error snapshot never reaches a write.
   */
  async function mutable(): Promise<
    | { ok: true; state: ReadyState; stateDir: string }
    | { ok: false; reason: "catalog-error"; diagnostic: string }
  > {
    const state = await loaded();
    if (state.state === "error") return { ok: false, reason: "catalog-error", diagnostic: state.error.detail };
    if (resolved.kind === "error") return { ok: false, reason: "catalog-error", diagnostic: resolved.detail };
    return { ok: true, state, stateDir: resolved.stateDir };
  }

  return {
    async load() {
      return publicSnapshot(await loaded());
    },

    ensureProject(input) {
      return enqueue(async () => {
        const current = await mutable();
        if (!current.ok) return current;
        const { state, stateDir } = current;
        const existing = state.entries.find((entry) => entry.kind === "record" && entry.record.canonicalDir === input.canonicalDir);
        if (existing !== undefined && existing.kind === "record") return { ok: true, record: existing.record, created: false };
        const now = new Date().toISOString();
        const record: ProjectRecord = {
          id: mintId(state.entries),
          displayName: basename(input.canonicalDir) || input.canonicalDir,
          chosenPath: input.chosenPath,
          canonicalDir: input.canonicalDir,
          createdAt: now,
          lastOpenedAt: now,
        };
        const next: Entry[] = [...state.entries, { kind: "record", record, extras: {} }];
        try {
          await writeAtomicFile(stateDir, "projects.json", serialize(state.extras, next));
        } catch (error) {
          options.log.error(`project catalog: write failed: ${errorMessage(error)}`);
          return { ok: false, reason: "catalog-write-failed", diagnostic: errorMessage(error) };
        }
        state.entries = next;
        return { ok: true, record, created: true };
      });
    },

    touchOpenedAt(id) {
      return enqueue(async () => {
        const ready = await mutable();
        if (!ready.ok) return ready;
        const { state, stateDir } = ready;
        const index = state.entries.findIndex((entry) => entry.kind === "record" && entry.record.id === id);
        if (index < 0) return { ok: false, reason: "not-found" };
        const current = state.entries[index];
        if (current.kind !== "record") return { ok: false, reason: "not-found" };
        const record: ProjectRecord = { ...current.record, lastOpenedAt: new Date().toISOString() };
        const next = [...state.entries];
        next[index] = { kind: "record", record, extras: current.extras };
        try {
          await writeAtomicFile(stateDir, "projects.json", serialize(state.extras, next));
        } catch (error) {
          options.log.error(`project catalog: lastOpenedAt write failed: ${errorMessage(error)}`);
          return { ok: false, reason: "catalog-write-failed", diagnostic: errorMessage(error) };
        }
        state.entries = next;
        return { ok: true, record };
      });
    },

    forget(id) {
      return enqueue(async () => {
        const current = await mutable();
        if (!current.ok) return current;
        const { state, stateDir } = current;
        const next = state.entries.filter((entry) => !(entry.kind === "record" && entry.record.id === id));
        if (next.length === state.entries.length) return { ok: false, reason: "not-found" };
        try {
          await writeAtomicFile(stateDir, "projects.json", serialize(state.extras, next));
        } catch (error) {
          options.log.error(`project catalog: forget write failed: ${errorMessage(error)}`);
          return { ok: false, reason: "catalog-write-failed", diagnostic: errorMessage(error) };
        }
        state.entries = next;
        return { ok: true };
      });
    },
  };
}
