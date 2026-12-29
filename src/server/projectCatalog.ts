// The only reader/writer of `projects.json` under the application state
// root. Versioned document, one FIFO mutation tail, same-directory temp file
// plus atomic rename. Every change starts from the file, not from memory: a
// second server or an editor may have written it. A corrupt or future-version file is an explicit error
// state: no write path is reachable from it.

import { randomBytes } from "node:crypto";
import { basename, isAbsolute } from "node:path";
import { omitKeys, readVersionedRecordsState, serializeKnownFirst, type VersionedRecordValidation } from "../storage/jsonDocumentCodec.js";
import { normalizeStateDirWithDiagnostics, writeAtomicFile, type StateDirInput } from "../storage/atomicDocumentFile.js";
import { createDurableDocument } from "../storage/durableDocument.js";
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

type CatalogErrorKind = "malformed" | "unreadable" | "unsupported-version" | "state-dir";
type CatalogError = { kind: CatalogErrorKind; detail: string };

export type CatalogSnapshot =
  | { state: "ready"; version: 1; projects: ProjectRecord[]; diagnostics: string[] }
  | { state: "error"; error: CatalogError; diagnostics: string[] };

type EnsureResult =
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
  /** The snapshot of the last good read or write; reads the file only once itself. Never creates a file or directory. */
  load(): Promise<CatalogSnapshot>;
  /** Reuse the record for a canonical directory, otherwise mint one durably.
   * `id` is for a project that is in use here and lost its record. */
  ensureProject(input: { chosenPath: string; canonicalDir: string; id?: string }): Promise<EnsureResult>;
  touchOpenedAt(id: string): Promise<TouchResult>;
  forget(id: string): Promise<ForgetResult>;
};

type ProjectCatalogOptions = {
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

/** The ready catalog record for one id, or undefined when unknown or unreadable. */
export async function projectRecordOf(catalog: ProjectCatalog, projectId: string): Promise<ProjectRecord | undefined> {
  const snapshot = await catalog.load();
  return snapshot.state === "ready" ? snapshot.projects.find(project => project.id === projectId) : undefined;
}

export function createProjectCatalog(options: ProjectCatalogOptions): ProjectCatalog {
  const resolved = normalizeStateDirWithDiagnostics(options.stateDir);

  async function readState(): Promise<LoadedState> {
    const resolvedDiagnostics = resolved.diagnostics;
    return readVersionedRecordsState<Entry>({
      stateDir: resolved.ok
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

  const document = createDurableDocument<LoadedState>({
    log: options.log,
    read: readState,
    adopt() { /* the catalog's snapshot is the last adopted good state */ },
  });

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
   * The mutation precondition: the file as it is now, readable and valid, plus
   * a usable state directory. An error never reaches a write, and keeps the last
   * good snapshot for `load`: the open projects still work.
   */
  async function mutable(): Promise<
    | { ok: true; state: ReadyState; stateDir: string }
    | { ok: false; reason: "catalog-error"; diagnostic: string }
  > {
    const state = await readState();
    if (state.state === "error") return { ok: false, reason: "catalog-error", diagnostic: state.error.detail };
    if (!resolved.ok) return { ok: false, reason: "catalog-error", diagnostic: resolved.detail };
    document.adopt(state);
    return { ok: true, state, stateDir: resolved.stateDir };
  }

  return {
    async load() {
      return publicSnapshot(document.resolved() ?? await document.trackedLoad());
    },

    ensureProject(input) {
      return document.enqueue(async () => {
        const current = await mutable();
        if (!current.ok) return current;
        const { state, stateDir } = current;
        const existing = state.entries.find((entry) => entry.kind === "record" && entry.record.canonicalDir === input.canonicalDir);
        if (existing !== undefined && existing.kind === "record") return { ok: true, record: existing.record, created: false };
        const now = new Date().toISOString();
        const record: ProjectRecord = {
          id: input.id ?? mintId(state.entries),
          displayName: basename(input.canonicalDir) || input.canonicalDir,
          chosenPath: input.chosenPath,
          canonicalDir: input.canonicalDir,
          createdAt: now,
          lastOpenedAt: now,
        };
        const next: Entry[] = [...state.entries, { kind: "record", record, extras: {} }];
        const written = await document.commitAtomic(
          () => writeAtomicFile(stateDir, "projects.json", serialize(state.extras, next)),
          { stateDir, fileName: "projects.json", failureLabel: "project catalog: write failed" },
        );
        if (!written.ok) return { ok: false, reason: "catalog-write-failed", diagnostic: written.diagnostic };
        state.entries = next;
        return { ok: true, record, created: true };
      });
    },

    touchOpenedAt(id) {
      return document.enqueue(async () => {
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
        const written = await document.commitAtomic(
          () => writeAtomicFile(stateDir, "projects.json", serialize(state.extras, next)),
          { stateDir, fileName: "projects.json", failureLabel: "project catalog: lastOpenedAt write failed" },
        );
        if (!written.ok) return { ok: false, reason: "catalog-write-failed", diagnostic: written.diagnostic };
        state.entries = next;
        return { ok: true, record };
      });
    },

    forget(id) {
      return document.enqueue(async () => {
        const current = await mutable();
        if (!current.ok) return current;
        const { state, stateDir } = current;
        const next = state.entries.filter((entry) => !(entry.kind === "record" && entry.record.id === id));
        if (next.length === state.entries.length) return { ok: false, reason: "not-found" };
        const written = await document.commitAtomic(
          () => writeAtomicFile(stateDir, "projects.json", serialize(state.extras, next)),
          { stateDir, fileName: "projects.json", failureLabel: "project catalog: forget write failed" },
        );
        if (!written.ok) return { ok: false, reason: "catalog-write-failed", diagnostic: written.diagnostic };
        state.entries = next;
        return { ok: true };
      });
    },
  };
}
