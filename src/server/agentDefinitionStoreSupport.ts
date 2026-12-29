// Shared mechanics for the two agent definition persistence layers. Both stores
// mirror the projectCatalog adapter: versioned/flat documents, one FIFO
// mutation tail, same-directory temp + fsync + atomic rename, raw sibling
// preservation, and per-entry content-hash compare-and-commit. A rejected
// write reports the current facts and changes nothing.
//
// Generic file/queue mechanics live in storage/atomicDocumentFile.ts; they are
// re-exported here for existing importers.

import type { StoreRejectionReason } from "../wire/standaloneFrames.js";
import { createHash } from "node:crypto";
import { parseAgentDefinition } from "../discovery/agentDefinitionParse.js";
import { preserveOmittedAgentFields, STORED_SAVE_CAPABILITIES } from "../discovery/agentConfig.js";
import type { AgentDefinition } from "../connection/spawnTypes.js";
import type { AgentDefinitionScope } from "../discovery/catalog.js";
import { isPlainObject } from "../util/guards.js";
import { LOCAL_SERVER_FILE } from "../util/localServer.js";

export {
  clearWriteLatchesForTest,
  createMutationQueue,
  drainStartedWrites,
  latchWritesUnder,
  normalizeStateDir,
  normalizeStateDirWithDiagnostics,
  writeAtomicFile,
} from "../storage/atomicDocumentFile.js";
export type { ResolvedStateDir, StateDirInput } from "../storage/atomicDocumentFile.js";

type MutationAccepted = {
  ok: true;
  scope: AgentDefinitionScope;
  entryRevision: string | null;
  /** Whole-document revision after the committed write. */
  revision: string;
  created: boolean;
};

type MutationRejected = {
  ok: false;
  reason: StoreRejectionReason;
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

type CasDecision<T> =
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
