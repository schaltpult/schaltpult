// The settings drawer's per-key metadata: label, description, shipped default,
// select options, value formatting and draft parsing, declared once per
// SettingsKey. Pure: no DOM, no Node, no VS Code.

import type { SettingsScope, SettingsValue, SettingsValueFacts } from "../client/settingsEdits.js";
import { SETTINGS_KEYS, type SettingsKey } from "../domain/settingsCatalog.js";
import { COMMAND_COPY, SHARED_TERMS } from "./commandCopy.js";
import { SCOPE_LABELS } from "./scopeLabels.js";
import { MAX_INACTIVITY_WARNING_SECONDS } from "../host/turnWatchdog.js";
import { DEFAULT_LOG_LEVEL, LOG_LEVELS, type LogLevel } from "../util/log.js";

export type SettingParseResult =
  | { ok: true; value: SettingsValue }
  | { ok: false; message: string };

export type SettingCommit = "change" | "enter-blur";

export const SETTINGS_SECTIONS = ["permissions", "conversation", "logging"] as const;
export type SettingSection = (typeof SETTINGS_SECTIONS)[number];

export type SettingMeta = {
  readonly label: string;
  readonly section: SettingSection;
  readonly description: string;
  readonly default: SettingsValue;
  /** Present for a select control; absent for a text input. */
  readonly options?: readonly (readonly [string, string])[];
  /** A terminal-only note shown on the setting's page. */
  readonly notice?: string;
  parseDraft(raw: string): SettingParseResult;
  format(value: SettingsValue): string;
  readonly commit: SettingCommit;
};

export const LOG_LEVEL_LABELS: Record<LogLevel, string> = {
  error: "Error",
  warn: "Warning",
  info: "Info",
  debug: "Debug",
};

function isLogLevel(value: unknown): value is LogLevel {
  return typeof value === "string" && (LOG_LEVELS as readonly string[]).includes(value);
}

const PERMISSIONS_OPTIONS = [["ask", "Ask"], ["allowAll", "Allow all"]] as const;
const BUSY_SEND_OPTIONS = [["queue", COMMAND_COPY["composer.queue"].label], ["sendNow", COMMAND_COPY["composer.sendNow"].label]] as const;
const SAVE_OPTIONS = [["save", "Save"], ["off", SHARED_TERMS.marks.off]] as const;

const LOG_LEVEL_OPTIONS: readonly (readonly [string, string])[] =
  LOG_LEVELS.map((level) => [level, LOG_LEVEL_LABELS[level]] as const);

/** The metadata of every settings key; a new key fails to compile until added. */
export const SETTINGS_META: Record<SettingsKey, SettingMeta> = {
  autoApprovePermissions: {
    label: "Permission approval",
    section: "permissions",
    description: "Whether permission requests ask first or are approved automatically.",
    default: "ask",
    options: PERMISSIONS_OPTIONS,
    parseDraft: (raw) => ({ ok: true, value: raw === "allowAll" ? "allowAll" : "ask" }),
    format: (value) => value === "allowAll" ? "Allow all" : "Ask",
    commit: "change",
  },
  busySendMode: {
    label: "Send while busy",
    section: "conversation",
    description: "Whether a message sent while the agent works is queued or sent immediately.",
    default: "queue",
    options: BUSY_SEND_OPTIONS,
    parseDraft: (raw) => ({ ok: true, value: raw === "sendNow" ? "sendNow" : "queue" }),
    format: (value) => value === "sendNow" ? COMMAND_COPY["composer.sendNow"].label : COMMAND_COPY["composer.queue"].label,
    commit: "change",
  },
  inactivityWarningSeconds: {
    label: "Inactivity warning",
    section: "conversation",
    description: "Seconds without agent activity before a warning; 0 disables the warning.",
    default: 300,
    parseDraft: (raw) => {
      const trimmed = raw.trim();
      if (!/^\d+$/.test(trimmed)) {
        return { ok: false, message: "Refused: inactivity seconds must be a whole number between 0 and 86400 (0 disables)." };
      }
      const value = Number(trimmed);
      if (!Number.isSafeInteger(value) || value > MAX_INACTIVITY_WARNING_SECONDS) {
        return { ok: false, message: `Refused: inactivity seconds must be between 0 and ${MAX_INACTIVITY_WARNING_SECONDS} (0 disables).` };
      }
      return { ok: true, value };
    },
    format: (value) => value === 0 ? "0 seconds (disabled)" : typeof value === "number" ? `${value} seconds` : "300 seconds",
    commit: "enter-blur",
  },
  promptHistory: {
    label: "Saved messages",
    section: "conversation",
    description: "Whether sent messages are saved on the server for “Search earlier messages”. Off also removes the saved ones.",
    default: "save",
    options: SAVE_OPTIONS,
    notice: "Saved messages can contain secrets.",
    parseDraft: (raw) => ({ ok: true, value: raw === "off" ? "off" : "save" }),
    format: (value) => value === "off" ? SHARED_TERMS.marks.off : "Save",
    commit: "change",
  },
  keepUnsent: {
    label: "Unsent messages",
    section: "conversation",
    description: "Whether drafts and queued messages are saved on the server, so that they are still there after a restart. Off also removes the saved ones.",
    default: "save",
    options: SAVE_OPTIONS,
    notice: "Saved drafts and queued messages can contain secrets.",
    parseDraft: (raw) => ({ ok: true, value: raw === "off" ? "off" : "save" }),
    format: (value) => value === "off" ? SHARED_TERMS.marks.off : "Save",
    commit: "change",
  },
  logLevel: {
    label: "Log level",
    section: "logging",
    description: "Least severe level written to the server log — not the diagnostics drawer.",
    default: DEFAULT_LOG_LEVEL,
    options: LOG_LEVEL_OPTIONS,
    parseDraft: (raw) => {
      if (isLogLevel(raw)) return { ok: true, value: raw };
      return { ok: false, message: `Refused: log level must be one of ${LOG_LEVELS.join(", ")}.` };
    },
    format: (value) => isLogLevel(value) ? LOG_LEVEL_LABELS[value] : String(value),
    commit: "change",
  },
} satisfies Record<SettingsKey, SettingMeta>;

/** The one setting order for both clients, grouped by section. */
export const SETTINGS_ORDER: readonly SettingsKey[] = SETTINGS_SECTIONS.flatMap(section =>
  SETTINGS_KEYS.filter(key => SETTINGS_META[key].section === section));

export function settingsKeyLabel(key: SettingsKey): string {
  return SETTINGS_META[key].label;
}

export function formatSettingsValue(key: SettingsKey, value: SettingsValue): string {
  return SETTINGS_META[key].format(value);
}

/** What a scope that stores no value of its own shows instead. */
export function inheritedSettingsText(key: SettingsKey, scope: SettingsScope, projection: Pick<SettingsValueFacts, "layers">): string {
  const from = scope === "project" ? projection.layers.global : undefined;
  const value = from === undefined ? SETTINGS_META[key].default : from.value;
  return `Not set, inherits ${formatSettingsValue(key, value)}`;
}

/** The effective value and the layer it comes from. */
export function settingsEffectiveText(key: SettingsKey, projection: SettingsValueFacts): string {
  return `Effective: ${formatSettingsValue(key, projection.value)} (from ${SCOPE_LABELS[projection.scope]})`;
}

/** The full Default / Global / This project list. */
export function settingsLayersText(key: SettingsKey, projection: SettingsValueFacts): string {
  const layerValue = (value: SettingsValue | undefined): string =>
    value === undefined ? "not set" : formatSettingsValue(key, value);
  return [
    `${SCOPE_LABELS.default}: ${layerValue(SETTINGS_META[key].default)} (shipped)`,
    `${SCOPE_LABELS.global}: ${layerValue(projection.layers.global?.value)}`,
    `${SCOPE_LABELS.project}: ${layerValue(projection.layers.project?.value)}`,
  ].join("\n");
}

/** The current value carried by a stale rejection. */
export function settingsConflictCurrentText(key: SettingsKey, current: unknown): string {
  return current === null || current === undefined
    ? "this setting no longer exists in that scope"
    : formatSettingsValue(key, current as SettingsValue);
}

/** The words of the server settings page. */
export const SETTINGS_MENU_COPY = {
  scope: "Scope",
  scopeHint: "Where a change or removal is written",
  changeValue: "Change value",
  removeStored: (scopeLabel: string): string => `Remove stored value from ${scopeLabel}`,
  loading: "Loading settings…",
  empty: "No settings are listed.",
  globalOnly: "global only",
  notSaved: "not saved",
  saving: "saving…",
  conflict: "conflict",
  value: "Value",
  changedMessage: "Settings changed in another client. Your edits are kept.",
  discardDraft: "Discard unsaved value",
} as const;

/** What the clients say about saves, removals and refusals. */
export const SETTINGS_WRITE_COPY = {
  saving: "Saving…",
  removing: "Removing…",
  saved: (label: string): string => `Saved ${label}.`,
  removed: (label: string): string => `Removed the ${label} value.`,
  offline: (operation: "save" | "remove"): string =>
    operation === "remove"
      ? "Refused: reconnecting — nothing was removed."
      : "Refused: reconnecting — the change was not saved.",
  noProject: (operation: "save" | "remove"): string =>
    `Refused: select a project before ${operation === "remove" ? "removing" : "saving"} a project override.`,
  fixValue: "Refused: fix the highlighted value.",
  nothingToRemove: "Nothing to remove — that scope has no stored value.",
  changedElsewhere: (operation: "save" | "remove", other: string): string =>
    operation === "remove"
      ? `Not removed — the setting changed in ${other}.`
      : `Not saved — the setting changed in ${other}.`,
  refused: (reason: string, diagnostic?: string): string =>
    `Refused: ${reason}${diagnostic === undefined ? "" : ` (${diagnostic})`}.`,
  usingCurrent: "Using the current value.",
} as const;
