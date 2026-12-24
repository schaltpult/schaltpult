// Shared mechanics for the two agent definition persistence layers. Both stores
// mirror the projectCatalog adapter: versioned/flat documents, one FIFO
// mutation tail, same-directory temp + fsync + atomic rename, raw sibling
// preservation, and per-entry content-hash compare-and-commit. A rejected
// write reports the current facts and changes nothing.

import { createHash, randomBytes } from "node:crypto";
import { mkdir, open, rename, unlink } from "node:fs/promises";
import { isAbsolute, join, resolve } from "node:path";
import { parseAgentDefinition } from "../discovery/agentDefinitionParse.js";
import { preserveOmittedAgentFields, STORED_SAVE_CAPABILITIES } from "../discovery/agentConfig.js";
import type { AgentDefinition } from "../connection/spawnTypes.js";
import type { AgentDefinitionScope } from "../discovery/catalog.js";
import { isPlainObject } from "../util/guards.js";
import { errorMessage } from "../util/errorMessage.js";
import type { Log } from "../util/log.js";
import { settingsEntryRevision } from "./settings.js";
import { LOCAL_SERVER_FILE } from "../util/localServer.js";
import type { StateDirResult } from "../util/stateDir.js";

export type MutationAccepted = {
  ok: true;
  scope: AgentDefinitionScope;
  entryRevision: string | null;
  /** Whole-document revision after the committed write. */
  revision: string;
  created: boolean;
};

export type MutationRejected = {
  ok: false;
  reason: "stale" | "not-found" | "write-failed" | "config-error" | "invalid";
  scope: AgentDefinitionScope;
  entryRevision: string | null;
  revision: string | null;
  /** The current stored agent definition (env included: this is the management surface). */
  current: AgentDefinition | null;
  diagnostic?: string;
};

export type MutationResult = MutationAccepted | MutationRejected;

/** Reject builder for the two agent-definition stores; only the scope
 * literal differs between them. */
export function createMutationRejection(scope: AgentDefinitionScope) {
  return (
    reason: MutationRejected["reason"],
    current: AgentDefinition | null,
    entryRevision: string | null,
    revision: string | null,
    diagnostic?: string,
  ): MutationRejected => ({
    ok: false,
    reason,
    scope,
    entryRevision,
    revision,
    current,
    ...(diagnostic !== undefined ? { diagnostic } : {}),
  });
}

export type SettingsRejectionReason = "stale" | "not-found" | "invalid" | "write-failed" | "config-error";

export type SettingsMutationRejection = {
  ok: false;
  reason: SettingsRejectionReason;
  entryRevision: string | null;
  revision: string | null;
  current: unknown;
  diagnostic?: string;
};

/** Reject builder for the two settings stores (the shape has no scope field). */
export function settingsMutationRejected(
  reason: SettingsRejectionReason,
  current: unknown,
  entryRevision: string | null,
  revision: string | null,
  diagnostic?: string,
): SettingsMutationRejection {
  return { ok: false, reason, entryRevision, revision, current, ...(diagnostic !== undefined ? { diagnostic } : {}) };
}

export type CasDecision<T> =
  | { ok: true }
  | { ok: false; reason: "not-found" | "stale"; current: T | null; entryRevision: string | null };

/** Shared compare-and-swap decision: remove refuses absent/stale, save
 * requires `expectedRevision === entryRevision`. `clone` guards the returned
 * current entry against caller mutation. */
export function casDecision<T>(input: {
  kind: "save" | "remove";
  present: boolean;
  current: T | null;
  entryRevision: string | null;
  expectedRevision: string | null;
  clone(current: T): T;
}): CasDecision<T> {
  const { kind, present, current, entryRevision, expectedRevision, clone } = input;
  if (kind === "remove") {
    if (!present) return { ok: false, reason: "not-found", current: null, entryRevision: null };
    if (expectedRevision !== entryRevision) {
      return { ok: false, reason: "stale", current: current === null ? null : clone(current), entryRevision };
    }
    return { ok: true };
  }
  if (expectedRevision !== entryRevision) {
    return {
      ok: false,
      reason: present ? "stale" : "not-found",
      current: present && current !== null ? clone(current) : null,
      entryRevision,
    };
  }
  return { ok: true };
}

/** Own-key presence + content revision for one stored settings entry. */
export function storedSetting(
  settings: Readonly<Record<string, unknown>>,
  key: string,
): { present: boolean; current: unknown; entryRevision: string | null } {
  const present = Object.prototype.hasOwnProperty.call(settings, key);
  const current = present ? settings[key] : null;
  const entryRevision = present ? settingsEntryRevision(key, current) : null;
  return { present, current, entryRevision };
}

/** Run one atomic write; on failure log the store-labelled error and return
 * the caller's write-failed rejection. Returns null on success. */
export async function commitAtomicWrite<T>(
  write: () => Promise<void>,
  log: Log,
  failureLabel: string,
  rejectWriteFailed: (diagnostic: string) => T,
): Promise<T | null> {
  try {
    await write();
    return null;
  } catch (error) {
    const diagnostic = errorMessage(error);
    log.error(`${failureLabel}: ${diagnostic}`);
    return rejectWriteFailed(diagnostic);
  }
}

/** Own-key-safe literal validation shared by both layers (never coerces). */
export function validateAgentDefinitionEntry(
  name: string,
  value: unknown,
): { ok: true; agentDefinition: AgentDefinition } | { ok: false; diagnostic: string } {
  const parsed = parseAgentDefinition(value, {
    order: ["command", "args", "env", "displayName", "protocol", "hiddenOptions"],
  });
  if (!parsed.ok) {
    const fault = parsed.fault;
    if (fault.field === "entry") return { ok: false, diagnostic: `entry "${name}" is not an object` };
    if (fault.field === "command") return { ok: false, diagnostic: `entry "${name}" has no non-empty string "command"` };
    if (fault.field === "args") return { ok: false, diagnostic: `entry "${name}" args must be an array of strings (null/nonstring values are rejected, never coerced)` };
    if (fault.field === "env") return { ok: false, diagnostic: `entry "${name}" env must be an object with string values` };
    if (fault.field === "displayName") return { ok: false, diagnostic: `entry "${name}" displayName must be a string` };
    if (fault.field === "hiddenOptions") {
      return {
        ok: false,
        diagnostic: `entry "${name}" hiddenOptions must be an array of non-empty strings (max 64 ids of 256 characters)`,
      };
    }
    return { ok: false, diagnostic: `entry "${name}" protocol must be "v1", "v2" or "auto"` };
  }
  return { ok: true, agentDefinition: parsed.value };
}

/** A caller-provided path or an already-resolved explicit state-root answer. */
export type StateDirInput = string | StateDirResult;

export type ResolvedStateDir = { ok: true; stateDir: string } | { ok: false; detail: string };

/** A caller's absolute state-root path or an already-resolved answer. */
export function normalizeStateDir(input: StateDirInput): ResolvedStateDir {
  if (typeof input !== "string") {
    return input.kind === "ready" ? { ok: true, stateDir: input.stateDir } : { ok: false, detail: input.detail };
  }
  return isAbsolute(input) ? { ok: true, stateDir: input } : { ok: false, detail: "state root must be an absolute path" };
}

/** The stored object for a rewritten agent definition: the known fields come from
 * `agentDefinition`, every key this build does not recognise survives from `source`. */
export function mergeAgentDefinitionSource(source: unknown, agentDefinition: AgentDefinition): unknown {
  if (!isPlainObject(source)) return agentDefinition;
  const merged: Record<string, unknown> = { ...source };
  for (const key of ["command", "args", "env", "displayName", "protocol", "hiddenOptions"] as const) {
    if (agentDefinition[key] === undefined) delete merged[key];
    else merged[key] = agentDefinition[key];
  }
  return merged;
}

/** Edit forms cannot express `protocol`; a save through a store keeps the
 * stored value when the incoming definition omits it. */
export function preserveStoredProtocol(source: unknown, next: AgentDefinition): AgentDefinition {
  if (!isPlainObject(source)) return next;
  return preserveOmittedAgentFields(source as AgentDefinition, next, STORED_SAVE_CAPABILITIES);
}

/** Content revision of one stored entry (see canonicalAgentDefinition in catalog.ts). */
export function documentRevision(values: readonly unknown[]): string {
  return createHash("sha256").update(JSON.stringify(values)).digest("hex");
}

/** Every state-dir document Schaltpult writes and reset-all deletes (named files
 * only; the counterpart of reading `contributes.configuration`). A test checks that
 * every `writeAtomicFile` target in src/server is here, in the kept list or a
 * config-dir file. */
export const STATE_DIR_RESET_FILES: readonly string[] = [
  "configuration.json",
  "history.json",
  "session-capabilities.json",
  "session-options.json",
  "session-commands.json",
  "prompt-history.json",
  "unsent.json",
  "consent.json",
  "model-favorites.json",
  "message-dismissals.json",
  "saved-prompts.json",
  "permission-rules.json",
];

/** State-dir files reset-all keeps: the project catalog (the counterpart of VS Code's
 * recent-workspaces list), and the running server's own record, which it removes itself. */
export const STATE_DIR_KEPT_FILES: readonly string[] = ["projects.json", LOCAL_SERVER_FILE];

/** Config-dir files reset-all deletes (agents.json is the --config path's own
 * basename; settings.json sits beside it). */
export const CONFIG_DIR_RESET_FILES: readonly string[] = ["agents.json", "settings.json"];

// ---- reset-all write latch -------------------------------------------------
// Every server document goes through writeAtomicFile, so the one-way latch for
// the standalone server lives at that choke point: once a directory is latched,
// later writes into it (debounce timers, queued mutations, shutdown flushes)
// are dropped. Writes that already started are tracked so reset can drain them.

const latchedDirs = new Set<string>();
const inflightWrites = new Set<Promise<void>>();

/** One-way: later writeAtomicFile calls into these directories become no-ops. */
export function latchWritesUnder(dirs: readonly string[]): void {
  for (const dir of dirs) latchedDirs.add(resolve(dir));
}

/** Await every write that started before the latch (failures ignored). */
export async function drainStartedWrites(): Promise<void> {
  while (inflightWrites.size > 0) await Promise.allSettled([...inflightWrites]);
}

/** Test seam: forget every latch (tests reuse process-wide state). */
export function clearWriteLatchesForTest(): void {
  latchedDirs.clear();
}

/** Whole-document replacement: same-directory temp, sync, atomic rename. */
export async function writeAtomicFile(stateDir: string, fileName: string, payload: string): Promise<void> {
  if (latchedDirs.has(resolve(stateDir))) return;
  const run = writeAtomicFileNow(stateDir, fileName, payload);
  inflightWrites.add(run);
  try {
    await run;
  } finally {
    inflightWrites.delete(run);
  }
}

async function writeAtomicFileNow(stateDir: string, fileName: string, payload: string): Promise<void> {
  const target = join(stateDir, fileName);
  const temp = join(stateDir, `.${fileName}.${process.pid}.${randomBytes(6).toString("hex")}.tmp`);
  await mkdir(stateDir, { recursive: true, mode: 0o700 });
  const handle = await open(temp, "wx", 0o600);
  const cleanupTemp = (): Promise<void> =>
    unlink(temp).catch(() => { /* best-effort temp cleanup; the original error is rethrown */ });
  try {
    await handle.writeFile(payload, "utf8");
    await handle.sync();
  } catch (error) {
    await handle.close().catch(() => { /* keep the original write error */ });
    await cleanupTemp();
    throw error;
  }
  try {
    await handle.close();
  } catch (error) {
    await cleanupTemp();
    throw error;
  }
  try {
    await rename(temp, target);
  } catch (error) {
    await cleanupTemp();
    throw error;
  }
}

/** One tail per file: a rejected write cannot stall later work. */
export function createMutationQueue(): <T>(op: () => Promise<T>) => Promise<T> {
  let tail: Promise<unknown> = Promise.resolve();
  return <T>(op: () => Promise<T>): Promise<T> => {
    const run = tail.then(op, op);
    tail = run.then(() => undefined, () => undefined);
    return run;
  };
}
