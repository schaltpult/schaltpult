// The shared settings mutation pipeline for settings.json (global) and the
// settings section of configuration.json (project): key check, layer lookup,
// value validation, content-hash CAS, own-key clone and durable commit. Each
// store supplies only its layer lookup, clone and commit callback.

import type { StoreRejectionReason } from "../wire/standaloneFrames.js";
import type { SettingsKey } from "./settings.js";
import { isSettingsKey, settingsEntryRevision, validateSettingValue } from "./settings.js";
import { casDecision } from "./agentDefinitionStoreSupport.js";

export type SettingsMutationAccepted = {
  ok: true;
  /** Content hash of the stored entry; null after a remove. */
  entryRevision: string | null;
  /** Whole-document revision after the committed write. */
  revision: string;
  created: boolean;
};

export type SettingsMutationRejected = {
  ok: false;
  reason: StoreRejectionReason;
  entryRevision: string | null;
  revision: string | null;
  /** The stored raw value (invalid values included); null when absent. */
  current: unknown;
  diagnostic?: string;
};

export type SettingsMutationResult = SettingsMutationAccepted | SettingsMutationRejected;

/** Reject builder for the two settings stores (the shape has no scope field). */
export function settingsMutationRejected(
  reason: StoreRejectionReason,
  current: unknown,
  entryRevision: string | null,
  revision: string | null,
  diagnostic?: string,
): SettingsMutationRejected {
  return { ok: false, reason, entryRevision, revision, current, ...(diagnostic !== undefined ? { diagnostic } : {}) };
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

export type SettingsCommitPlan = {
  next: Record<string, unknown>;
  /** The stored value for the accepted result's entry revision; undefined for remove. */
  stored: unknown;
  present: boolean;
  kind: "save" | "remove";
};

export type SettingsMutationHooks = {
  kind: "save" | "remove";
  key: string;
  /** Incoming value on save; ignored on remove. */
  value?: unknown;
  expectedRevision: string | null;
  /** Whole-document revision reported by rejected results. */
  revision: string;
  reject: typeof settingsMutationRejected;
  /** Resolve the settings layer to mutate after the key check; may reject first. */
  prepare(key: SettingsKey):
    | { ok: false; result: SettingsMutationResult }
    | {
        ok: true;
        settings: Readonly<Record<string, unknown>>;
        clone(settings: Readonly<Record<string, unknown>>): Record<string, unknown>;
        commit(plan: SettingsCommitPlan): Promise<SettingsMutationResult>;
      };
};

export async function mutateSetting(hooks: SettingsMutationHooks): Promise<SettingsMutationResult> {
  const { kind, key, expectedRevision, revision, reject } = hooks;
  if (!isSettingsKey(key)) {
    return reject("invalid", null, null, revision, `unknown settings key ${JSON.stringify(key)}`);
  }
  const prepared = hooks.prepare(key);
  if (!prepared.ok) return prepared.result;
  const { settings, clone, commit } = prepared;
  const { present, current, entryRevision } = storedSetting(settings, key);

  if (kind === "remove") {
    const decision = casDecision<unknown>({
      kind,
      present,
      current,
      entryRevision,
      expectedRevision,
      clone: (value) => value,
    });
    if (!decision.ok) return reject(decision.reason, decision.current, decision.entryRevision, revision);
    const next = clone(settings);
    delete next[key];
    return commit({ next, stored: undefined, present, kind });
  }

  const check = validateSettingValue(key, hooks.value);
  if (!check.ok) return reject("invalid", current, entryRevision, revision, check.diagnostic);
  const decision = casDecision<unknown>({
    kind: "save",
    present,
    current,
    entryRevision,
    expectedRevision,
    clone: (value) => value,
  });
  if (!decision.ok) return reject(decision.reason, decision.current, decision.entryRevision, revision);
  const next = clone(settings);
  next[key] = check.value;
  return commit({ next, stored: check.value, present, kind });
}
