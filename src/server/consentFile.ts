// The only reader/writer of `consent.json` under the application state
// root. Versioned document keyed by persisted projectId and the exact
// (agent, command, args, env keys, env digest) tuple. A corrupt or
// future-version file is an explicit error state with no write path: unknown
// grants confer no trust and are preserved verbatim, never rewritten as empty.

import {
  CONSENT_FORMAT_VERSION,
  consentIdentity,
  encodeConsentRecord,
  parseTrustedIdentity,
  sameConsentIdentity,
  type ConsentIdentity,
  type ConsentLaunchTuple,
} from "../storage/consentIdentity.js";
import type { ProjectConsentStore } from "./consentStore.js";
import { normalizeStateDir, writeAtomicFile, type StateDirInput } from "../storage/atomicDocumentFile.js";
import { createDurableDocument } from "../storage/durableDocument.js";
import { isPlainObject } from "../util/guards.js";
import { omitKeys, readVersionedRecordsState, serializeKnownFirst, type VersionedRecordValidation } from "../storage/jsonDocumentCodec.js";
import { getOwnValue, setOwnValue } from "../storage/dictionary.js";

const FILE_NAME = "consent.json";

type ConsentErrorKind = "malformed" | "unreadable" | "unsupported-version" | "state-dir";
type ConsentError = { kind: ConsentErrorKind; detail: string };

/** One durable grant: the trusted identity plus its audit timestamp. */
type StoredGrant = ConsentIdentity & { grantedAt: string };

type ConsentSnapshot =
  | { state: "ready"; version: 1; diagnostics: string[] }
  | { state: "error"; error: ConsentError; diagnostics: string[] };

import type { Log } from "../util/log.js";

type ConsentFileOptions = {
  stateDir: StateDirInput;
  log: Log;
};

export type ConsentFile = {
  /** Read the document once; idempotent. Never creates a file or directory. */
  load(): Promise<ConsentSnapshot>;
  /** One project's view over the committed document. `load()` must resolve
   * before the first mutation — the composition root awaits it before listen. */
  store(projectId: string): ProjectConsentStore;
  /** Await every queued write (test/tooling seam). Rejects on a failed write. */
  settle(): Promise<void>;
  /** Projects with a committed record; used for project-wide revocation. */
  projectIds(): string[];
};

type GrantEntry =
  | { kind: "grant"; grant: StoredGrant; extras: Record<string, unknown> }
  | { kind: "raw"; raw: unknown };
type RecordGrantEntry = {
  kind: "record";
  projectId: string;
  grants: GrantEntry[];
  extras: Record<string, unknown>;
};
type RecordEntry = RecordGrantEntry | { kind: "raw"; raw: unknown };
type ReadyState = {
  state: "ready";
  entries: RecordEntry[];
  extras: Record<string, unknown>;
  diagnostics: string[];
};
type LoadedState = ReadyState | { state: "error"; error: ConsentError; diagnostics: string[] };

/**
 * One grant is trusted only through the shared versioned tuple reader; it
 * already rejects legacy strings, unknown versions and non-string argv. An
 * untrusted grant is skipped (raw-preserved) and confers no consent.
 */
function validateGrant(value: unknown): { ok: true; grant: StoredGrant; extras: Record<string, unknown> } | { ok: false; reason: string } {
  if (!isPlainObject(value)) return { ok: false, reason: "is not an object" };
  const identity = parseTrustedIdentity(JSON.stringify(value));
  if (identity === null) return { ok: false, reason: "is not a trusted consent tuple" };
  if (typeof value.grantedAt !== "string" || Number.isNaN(Date.parse(value.grantedAt))) {
    return { ok: false, reason: "has no valid grantedAt" };
  }
  return { ok: true, grant: { ...identity, grantedAt: value.grantedAt }, extras: omitKeys(value, KNOWN_GRANT_KEYS) };
}

const KNOWN_GRANT_KEYS = ["v", "agent", "command", "args", "envKeys", "envDigest", "grantedAt"] as const;

function validateRecord(value: unknown): { ok: true; entry: RecordGrantEntry; diagnostics: string[] } | { ok: false; reason: string } {
  if (!isPlainObject(value)) return { ok: false, reason: "is not an object" };
  if (typeof value.projectId !== "string" || value.projectId.length === 0) {
    return { ok: false, reason: "has no non-empty string projectId" };
  }
  if (!Array.isArray(value.grants)) return { ok: false, reason: "has no grants array" };
  const diagnostics: string[] = [];
  const grants: GrantEntry[] = [];
  const trusted: ConsentIdentity[] = [];
  value.grants.forEach((raw, index) => {
    const result = validateGrant(raw);
    if (!result.ok) {
      diagnostics.push(`consent.json: project ${value.projectId} grant #${index} ${result.reason} (skipped)`);
      grants.push({ kind: "raw", raw });
      return;
    }
    if (trusted.some(identity => sameConsentIdentity(identity, result.grant))) {
      diagnostics.push(`consent.json: project ${value.projectId} grant #${index} repeats an identity (skipped)`);
      grants.push({ kind: "raw", raw });
      return;
    }
    trusted.push(result.grant);
    grants.push({ kind: "grant", grant: result.grant, extras: result.extras });
  });
  return { ok: true, entry: { kind: "record", projectId: value.projectId, grants, extras: omitKeys(value, ["projectId", "grants"]) }, diagnostics };
}

/** Known fields first, then unknown fields in their original order. */
function storedGrant(entry: Extract<GrantEntry, { kind: "grant" }>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  setOwnValue(out, "v", CONSENT_FORMAT_VERSION);
  setOwnValue(out, "agent", entry.grant.agent);
  setOwnValue(out, "command", entry.grant.command);
  setOwnValue(out, "args", [...entry.grant.args]);
  setOwnValue(out, "envKeys", [...entry.grant.envKeys]);
  setOwnValue(out, "envDigest", entry.grant.envDigest);
  setOwnValue(out, "grantedAt", entry.grant.grantedAt);
  for (const key of Object.keys(entry.extras)) setOwnValue(out, key, getOwnValue(entry.extras, key));
  return out;
}

function storedRecord(entry: RecordGrantEntry): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  setOwnValue(out, "projectId", entry.projectId);
  setOwnValue(out, "grants", entry.grants.map(grant => grant.kind === "grant" ? storedGrant(grant) : grant.raw));
  for (const key of Object.keys(entry.extras)) setOwnValue(out, key, getOwnValue(entry.extras, key));
  return out;
}

function serialize(extras: Record<string, unknown>, entries: readonly RecordEntry[]): string {
  const records = entries.map(entry => entry.kind === "record" ? storedRecord(entry) : entry.raw);
  return serializeKnownFirst([["version", 1], ["records", records]], extras);
}

export function createConsentFile(options: ConsentFileOptions): ConsentFile {
  const resolved = normalizeStateDir(options.stateDir);
  /** The committed document; mutated synchronously by grant/revoke. */
  let committed: ReadyState | undefined;
  /** The document's own fatal state; there is no write path out of it. */
  let failure: ConsentError | undefined;
  let lastWrite: Promise<void> = Promise.resolve();
  let writeFailed = false;

  async function readState(): Promise<LoadedState> {
    return readVersionedRecordsState<RecordEntry>({
      stateDir: resolved.ok
        ? { ok: true, stateDir: resolved.stateDir }
        : { ok: false, detail: resolved.detail },
      fileName: FILE_NAME,
      versions: [1],
      label: "consent",
      recordsKey: "records",
      diagnostics: { document: "consent.json", noun: "record", idField: "projectId" },
      validate: (value): VersionedRecordValidation<RecordEntry> => {
        const result = validateRecord(value);
        if (!result.ok) return result;
        return { ok: true, id: result.entry.projectId, entry: result.entry, diagnostics: result.diagnostics };
      },
      rawEntry: raw => ({ kind: "raw", raw }),
    });
  }

  const document = createDurableDocument<LoadedState>({
    log: options.log,
    read: readState,
    adopt(state) {
      if (state.state === "ready") committed = state;
      else failure = state.error;
    },
  });

  function publicSnapshot(state: LoadedState): ConsentSnapshot {
    if (state.state === "error") return { state: "error", error: state.error, diagnostics: [...state.diagnostics] };
    return { state: "ready", version: 1, diagnostics: [...state.diagnostics] };
  }

  /**
   * Enqueue a whole-document write of the current committed state. A mutation
   * issued before the durable load settled is applied here, after `loaded()`,
   * so `flush()` can never resolve without the mutation in the document.
   */
  function queueWrite(apply?: () => void): Promise<void> {
    const run = document.enqueue(async () => {
      await document.trackedLoad();
      if (!resolved.ok) throw new Error(`consent store: ${resolved.detail}`);
      if (failure !== undefined) {
        throw new Error(`consent store: consent.json is unusable (${failure.kind}: ${failure.detail})`);
      }
      if (committed === undefined) throw new Error("consent store: mutation before the durable load settled");
      apply?.();
      const current = committed;
      const written = await document.commitAtomic(
        () => writeAtomicFile(resolved.stateDir, FILE_NAME, serialize(current.extras, current.entries)),
        { stateDir: resolved.stateDir, fileName: FILE_NAME },
      );
      if (!written.ok) throw written.error;
    });
    lastWrite = run;
    // The write is observed through flush(); never an unhandled rejection.
    void run.then(
      () => { if (lastWrite === run) writeFailed = false; },
      () => { if (lastWrite === run) writeFailed = true; },
    );
    return run;
  }

  function store(projectId: string): ProjectConsentStore {
    function record(create = false): RecordGrantEntry | undefined {
      const state = committed;
      if (state === undefined) return undefined;
      const found = state.entries.find(entry => entry.kind === "record" && entry.projectId === projectId);
      if (found !== undefined && found.kind === "record") return found;
      if (!create) return undefined;
      const created: RecordGrantEntry = { kind: "record", projectId, grants: [], extras: {} };
      state.entries.push(created);
      return created;
    }

    function applyGrant(identity: ConsentIdentity): void {
      const target = record(true);
      if (target === undefined) return;
      // Re-granting an identical tuple is inert: no duplicate durable entry.
      if (target.grants.some(entry => entry.kind === "grant" && sameConsentIdentity(entry.grant, identity))) return;
      target.grants.push({ kind: "grant", grant: { ...identity, grantedAt: new Date().toISOString() }, extras: {} });
    }

    function applyRevoke(wanted: ConsentIdentity): void {
      const target = record();
      if (target === undefined) return;
      target.grants = target.grants.filter(entry => !(entry.kind === "grant" && sameConsentIdentity(entry.grant, wanted)));
    }

    return {
      has(agentName: string, launchTuple: ConsentLaunchTuple) {
        const target = record();
        if (target === undefined) return false;
        const wanted = consentIdentity(agentName, launchTuple);
        return target.grants.some(entry => entry.kind === "grant" && sameConsentIdentity(entry.grant, wanted));
      },
      grant(agentName: string, launchTuple: ConsentLaunchTuple) {
        const identity = consentIdentity(agentName, launchTuple);
        const target = record(true);
        if (target === undefined) {
          // Load has not settled: apply the grant inside the queued write,
          // after `loaded()`, so flush() cannot resolve without it.
          void queueWrite(() => applyGrant(identity));
          return;
        }
        applyGrant(identity);
        void queueWrite();
      },
      revoke(agentName: string, launchTuple: ConsentLaunchTuple) {
        const wanted = consentIdentity(agentName, launchTuple);
        if (record() === undefined) {
          void queueWrite(() => applyRevoke(wanted));
          return;
        }
        const before = record()!;
        const remaining = before.grants.filter(entry => !(entry.kind === "grant" && sameConsentIdentity(entry.grant, wanted)));
        if (remaining.length === before.grants.length) return;
        before.grants = remaining;
        void queueWrite();
      },
      flush() {
        // A failed write is retried here: the grant is still held in memory,
        // so a repaired disk must not stay refused until restart.
        return writeFailed ? queueWrite() : lastWrite;
      },
      grants() {
        const target = record();
        if (target === undefined) return [];
        return target.grants.flatMap(entry => entry.kind === "grant"
          ? [encodeConsentRecord(entry.grant)]
          : []);
      },
    };
  }

  return {
    async load() {
      return publicSnapshot(await document.trackedLoad());
    },
    store,
    settle() {
      return lastWrite;
    },
    projectIds() {
      return committed === undefined ? [] : committed.entries.flatMap(entry => entry.kind === "record" ? [entry.projectId] : []);
    },
  };
}
