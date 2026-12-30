// The settings drawer's per-key metadata: label, description, shipped default,
// select options, value formatting and draft parsing, declared once per
// SettingsKey. Pure: no DOM, no Node, no VS Code.

import type { SettingsValue } from "../client/settingsEdits.js";
import type { SettingsKey } from "../domain/settingsCatalog.js";
import { COMMAND_COPY, SHARED_TERMS } from "./commandCopy.js";
import { MAX_INACTIVITY_WARNING_SECONDS } from "../host/turnWatchdog.js";
import { DEFAULT_LOG_LEVEL, LOG_LEVELS, type LogLevel } from "../util/log.js";

export type SettingParseResult =
  | { ok: true; value: SettingsValue }
  | { ok: false; message: string };

export type SettingCommit = "change" | "enter-blur";

export type SettingMeta = {
  readonly label: string;
  readonly description: string;
  readonly default: SettingsValue;
  /** Present for a select control; absent for the numeric text input. */
  readonly options?: readonly (readonly [string, string])[];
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
    description: "Whether permission requests ask first or are approved automatically.",
    default: "ask",
    options: PERMISSIONS_OPTIONS,
    parseDraft: (raw) => ({ ok: true, value: raw === "allowAll" ? "allowAll" : "ask" }),
    format: (value) => value === "allowAll" ? "Allow all" : "Ask",
    commit: "change",
  },
  busySendMode: {
    label: "Send while busy",
    description: "Whether a message sent while the agent works is queued or sent immediately.",
    default: "queue",
    options: BUSY_SEND_OPTIONS,
    parseDraft: (raw) => ({ ok: true, value: raw === "sendNow" ? "sendNow" : "queue" }),
    format: (value) => value === "sendNow" ? COMMAND_COPY["composer.sendNow"].label : COMMAND_COPY["composer.queue"].label,
    commit: "change",
  },
  inactivityWarningSeconds: {
    label: "Inactivity warning",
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
    description: "Whether sent messages are saved on the server for “Search earlier messages”. Off also removes the saved ones.",
    default: "save",
    options: SAVE_OPTIONS,
    parseDraft: (raw) => ({ ok: true, value: raw === "off" ? "off" : "save" }),
    format: (value) => value === "off" ? SHARED_TERMS.marks.off : "Save",
    commit: "change",
  },
  keepUnsent: {
    label: "Unsent messages",
    description: "Whether drafts and queued messages are saved on the server, so that they are still there after a restart. Off also removes the saved ones.",
    default: "save",
    options: SAVE_OPTIONS,
    parseDraft: (raw) => ({ ok: true, value: raw === "off" ? "off" : "save" }),
    format: (value) => value === "off" ? SHARED_TERMS.marks.off : "Save",
    commit: "change",
  },
  logLevel: {
    label: "Log level",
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
