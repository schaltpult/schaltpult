// The pure effective-settings resolver. Twin of
// resolveEffectiveAgentDefinitions (catalog.ts): whole-value per-layer replacement with
// content-hash per-layer revisions. The durable layers are global (settings.json)
// and project (configuration.json settings section); there is no built-in layer,
// so absence everywhere yields the shipped defaults. The conversation toggle and
// its both-on rule stay in snapshotEffectivePolicy — this module resolves the
// durable layers only and names the layer that defines each effective value.

import { createHash } from "node:crypto";
import {
  DEFAULT_INACTIVITY_WARNING_SECONDS,
  MAX_INACTIVITY_WARNING_SECONDS,
  normalizeInactivitySetting,
  type InactivitySetting,
} from "../host/turnWatchdog.js";
import {
  SETTINGS_KEYS,
  isSettingsKey,
  settingAllowsScope,
  type SettingsKey,
} from "../domain/settingsCatalog.js";
import { LOG_LEVELS, normalizeLogLevel, type LogLevel } from "../util/log.js";
import {
  busySendModeDiagnostic,
  isBusySendMode,
  normalizeBusySendMode,
  type BusySendMode,
} from "../domain/busySendMode.js";

import {
  isPromptHistoryMode, isSaveMode, keepUnsentDiagnostic, normalizeKeepUnsent, normalizePromptHistory, promptHistoryDiagnostic,
  type KeepUnsentMode, type PromptHistoryMode,
} from "../domain/promptHistoryMode.js";

export { SETTINGS_KEYS, isSettingsKey };
export type { SettingsKey };

export type AutoApprovePermissions = "ask" | "allowAll";

export type { BusySendMode };

/** Shipped default: nothing auto-approves until a layer says otherwise. */
export const DEFAULT_AUTO_APPROVE_PERMISSIONS: AutoApprovePermissions = "ask";

/** Content-derived per-key revision — no envelope, ABA is accepted. */
export function settingsEntryRevision(key: string, value: unknown): string {
  return createHash("sha256").update(JSON.stringify({ key, value })).digest("hex");
}

/** Stored-value validation shared by both settings layers and the authority chain. */
export function validateSettingValue(
  key: SettingsKey,
  value: unknown,
): { ok: true; value: unknown } | { ok: false; diagnostic: string } {
  if (key === "autoApprovePermissions") {
    if (value === "ask" || value === "allowAll") return { ok: true, value };
    return {
      ok: false,
      diagnostic: `settings.autoApprovePermissions must be "ask" or "allowAll" — got ${JSON.stringify(value) ?? String(value)}`,
    };
  }
  if (key === "busySendMode") {
    if (isBusySendMode(value)) return { ok: true, value };
    return { ok: false, diagnostic: busySendModeDiagnostic(value) };
  }
  if (key === "promptHistory") {
    if (isPromptHistoryMode(value)) return { ok: true, value };
    return { ok: false, diagnostic: promptHistoryDiagnostic(value) };
  }
  if (key === "keepUnsent") {
    if (isSaveMode(value)) return { ok: true, value };
    return { ok: false, diagnostic: keepUnsentDiagnostic(value) };
  }
  if (key === "logLevel") {
    if (typeof value === "string" && (LOG_LEVELS as readonly string[]).includes(value)) return { ok: true, value };
    return {
      ok: false,
      diagnostic: `settings.logLevel must be one of ${LOG_LEVELS.map((level) => JSON.stringify(level)).join(", ")} — got ${JSON.stringify(value) ?? String(value)}`,
    };
  }
  if (typeof value !== "number" || !Number.isInteger(value) || value < 0 || value > MAX_INACTIVITY_WARNING_SECONDS) {
    return {
      ok: false,
      diagnostic: `settings.inactivityWarningSeconds must be an integer between 0 and ${MAX_INACTIVITY_WARNING_SECONDS} — got ${String(value)}`,
    };
  }
  return { ok: true, value };
}

type Normalized<T> = { value: T; diagnostic?: string };

/** Never coerces: an unknown stored approval falls back to the shipped default. */
function normalizeApprovalSetting(raw: unknown): Normalized<AutoApprovePermissions> {
  if (raw === undefined) return { value: DEFAULT_AUTO_APPROVE_PERMISSIONS };
  if (raw === "ask" || raw === "allowAll") return { value: raw };
  return {
    value: DEFAULT_AUTO_APPROVE_PERMISSIONS,
    diagnostic: `settings.autoApprovePermissions must be "ask" or "allowAll" — got ${JSON.stringify(raw) ?? String(raw)}; using the default "${DEFAULT_AUTO_APPROVE_PERMISSIONS}"`,
  };
}

/** Never coerces: an unknown stored level falls back to the shipped default. */
function normalizeLogLevelSetting(raw: unknown): Normalized<LogLevel> {
  const normalized = normalizeLogLevel(raw);
  return {
    value: normalized.level,
    ...(normalized.diagnostic !== undefined ? { diagnostic: normalized.diagnostic } : {}),
  };
}

/** The numeric seconds an InactivitySetting represents; 0 means disabled. */
function inactivitySecondsOf(setting: InactivitySetting): number {
  return setting.policy.state === "disabled" ? 0 : setting.policy.thresholdSeconds;
}

export type SettingsScope = "default" | "global" | "project";

export type SettingsLayer<T> = {
  /** Normalized value of this layer's own entry (never merged upward). */
  value: T;
  /** The stored value exactly as read; invalid values are preserved verbatim. */
  stored: unknown;
  /** Content hash of the stored value — the CAS basis for this layer. */
  revision: string;
  diagnostic?: string;
};

export type ResolvedSetting<T> = {
  key: SettingsKey;
  /** Effective value after layer precedence. */
  value: T;
  /** The layer that defines the effective value ("default" = shipped default). */
  scope: SettingsScope;
  /** Content hash of the defining layer's stored value; null for the default. */
  entryRevision: string | null;
  /** Every layer that defines this key, for the expandable inspection view. */
  layers: { global?: SettingsLayer<T>; project?: SettingsLayer<T> };
  diagnostic?: string;
};

export type EffectiveSettings = {
  autoApprovePermissions: ResolvedSetting<AutoApprovePermissions>;
  busySendMode: ResolvedSetting<BusySendMode>;
  inactivityWarningSeconds: ResolvedSetting<number>;
  promptHistory: ResolvedSetting<PromptHistoryMode>;
  keepUnsent: ResolvedSetting<KeepUnsentMode>;
  logLevel: ResolvedSetting<LogLevel>;
  /** Watchdog view of the effective value (verbatim normalizeInactivitySetting). */
  inactivity: InactivitySetting;
};

export type SettingsLayerInput = Readonly<Record<string, unknown>>;

export type ResolveSettingsInput = {
  global: SettingsLayerInput;
  project: SettingsLayerInput;
};

function hasOwn(map: SettingsLayerInput, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(map, key);
}

function layerOf<T>(
  key: SettingsKey,
  raw: unknown,
  normalize: (value: unknown) => Normalized<T>,
): SettingsLayer<T> {
  const normalized = normalize(raw);
  return {
    value: normalized.value,
    stored: raw,
    revision: settingsEntryRevision(key, raw),
    ...(normalized.diagnostic !== undefined ? { diagnostic: normalized.diagnostic } : {}),
  };
}

function resolveKey<T>(
  input: ResolveSettingsInput,
  key: SettingsKey,
  normalize: (value: unknown) => Normalized<T>,
): ResolvedSetting<T> {
  const global = settingAllowsScope(key, "global") && hasOwn(input.global, key)
    ? layerOf(key, input.global[key], normalize)
    : undefined;
  const project = settingAllowsScope(key, "project") && hasOwn(input.project, key)
    ? layerOf(key, input.project[key], normalize)
    : undefined;
  const layers = {
    ...(global !== undefined ? { global } : {}),
    ...(project !== undefined ? { project } : {}),
  };
  const defining = project ?? global;
  if (defining === undefined) {
    const normalized = normalize(undefined);
    return {
      key,
      value: normalized.value,
      scope: "default",
      entryRevision: null,
      layers,
      ...(normalized.diagnostic !== undefined ? { diagnostic: normalized.diagnostic } : {}),
    };
  }
  return {
    key,
    value: defining.value,
    scope: project !== undefined ? "project" : "global",
    entryRevision: defining.revision,
    layers,
    ...(defining.diagnostic !== undefined ? { diagnostic: defining.diagnostic } : {}),
  };
}

function inactivityFromRaw(raw: unknown): InactivitySetting {
  return normalizeInactivitySetting(raw);
}

/**
 * Pure global → project resolution over the durable keys.
 * Project whole-value entries replace global ones where the catalog allows the
 * project scope; a disallowed project layer is ignored silently (its
 * diagnostic belongs to the configuration-load pass, never to per-read
 * resolution). `0` seconds is a stored value (disabled), distinct from an
 * absent key (inherit/default).
 */
export function resolveEffectiveSettings(input: ResolveSettingsInput): EffectiveSettings {
  const autoApprovePermissions = resolveKey(input, "autoApprovePermissions", normalizeApprovalSetting);
  const busySendMode = resolveKey(input, "busySendMode", normalizeBusySendMode);
  const inactivityWarningSeconds = resolveKey(input, "inactivityWarningSeconds", (raw) => {
    const setting = inactivityFromRaw(raw);
    return {
      value: raw === undefined ? DEFAULT_INACTIVITY_WARNING_SECONDS : inactivitySecondsOf(setting),
      ...(setting.diagnostic !== undefined ? { diagnostic: setting.diagnostic } : {}),
    };
  });
  const promptHistory = resolveKey(input, "promptHistory", normalizePromptHistory);
  const keepUnsent = resolveKey(input, "keepUnsent", normalizeKeepUnsent);
  const logLevel = resolveKey(input, "logLevel", normalizeLogLevelSetting);
  const definingInactivityLayer = inactivityWarningSeconds.layers.project ?? inactivityWarningSeconds.layers.global;
  const definingInactivity = inactivityFromRaw(definingInactivityLayer?.stored);
  return { autoApprovePermissions, busySendMode, inactivityWarningSeconds, promptHistory, keepUnsent, logLevel, inactivity: definingInactivity };
}

/** One resolved layer for the wire (validated forms only — never raw stored). */
export type SettingsLayerProjection<T> = {
  value: T;
  /** Content hash of this layer's stored entry — the CAS basis. */
  revision: string;
};

export type SettingsValueProjection<T> = {
  value: T;
  scope: SettingsScope;
  entryRevision: string | null;
  layers: { global?: SettingsLayerProjection<T>; project?: SettingsLayerProjection<T> };
};

/** The effective-settings snapshot broadcast to bound tabs. */
export type SettingsProjection = {
  autoApprovePermissions: SettingsValueProjection<AutoApprovePermissions>;
  busySendMode: SettingsValueProjection<BusySendMode>;
  inactivityWarningSeconds: SettingsValueProjection<number>;
  promptHistory: SettingsValueProjection<PromptHistoryMode>;
  keepUnsent: SettingsValueProjection<KeepUnsentMode>;
  logLevel: SettingsValueProjection<LogLevel>;
};

function projectValue<T>(resolved: ResolvedSetting<T>): SettingsValueProjection<T> {
  const layer = (input: SettingsLayer<T> | undefined): SettingsLayerProjection<T> | undefined =>
    input === undefined ? undefined : { value: input.value, revision: input.revision };
  const global = layer(resolved.layers.global);
  const project = layer(resolved.layers.project);
  return {
    value: resolved.value,
    scope: resolved.scope,
    entryRevision: resolved.entryRevision,
    layers: {
      ...(global !== undefined ? { global } : {}),
      ...(project !== undefined ? { project } : {}),
    },
  };
}

export function toSettingsProjection(effective: EffectiveSettings): SettingsProjection {
  return {
    autoApprovePermissions: projectValue(effective.autoApprovePermissions),
    busySendMode: projectValue(effective.busySendMode),
    inactivityWarningSeconds: projectValue(effective.inactivityWarningSeconds),
    promptHistory: projectValue(effective.promptHistory),
    keepUnsent: projectValue(effective.keepUnsent),
    logLevel: projectValue(effective.logLevel),
  };
}

/** A settings-only revision so the two broadcast families never alias. */
export function settingsSnapshotRevision(projection: SettingsProjection): string {
  return createHash("sha256").update(JSON.stringify(projection)).digest("hex");
}

/**
 * The raw value of the defining inactivity layer (or undefined
 * for the shipped default). `normalizeInactivitySetting` is then applied
 * verbatim, so a stored invalid value keeps its documented fallback.
 */
export function definingInactivityRaw(effective: EffectiveSettings): unknown {
  const resolved = effective.inactivityWarningSeconds;
  if (resolved.scope === "project") return resolved.layers.project?.stored;
  if (resolved.scope === "global") return resolved.layers.global?.stored;
  return undefined;
}
