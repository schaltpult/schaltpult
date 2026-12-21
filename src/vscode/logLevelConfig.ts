// The schaltpult.logLevel live-change handler: pure over the levelled log so
// tests can drive it without VS Code.

import { normalizeLogLevel, type LevelledLog, type LogLevel } from "../util/log.js";

export type LogLevelChange = {
  level: LogLevel;
  changed: boolean;
  diagnostic?: string;
};

export function applyLogLevelSetting(log: LevelledLog, raw: unknown): LogLevelChange {
  const normalized = normalizeLogLevel(raw);
  const changed = normalized.level !== log.level();
  // Apply first so an invalid value's warn diagnostic is not hidden by a
  // previous stricter level.
  log.setLevel(normalized.level);
  if (normalized.diagnostic !== undefined) log.warn(normalized.diagnostic);
  if (changed) log.always(`log level set to ${normalized.level}`);
  return {
    level: normalized.level,
    changed,
    ...(normalized.diagnostic !== undefined ? { diagnostic: normalized.diagnostic } : {}),
  };
}

export function createLogLevelConfigHandler(log: LevelledLog): (raw: unknown) => LogLevelChange {
  return (raw) => applyLogLevelSetting(log, raw);
}
