import type { Log, LogLevel } from "../../src/util/log.js";

export type RecordedLogLine = {
  level: LogLevel;
  line: string;
};

export type RecordingLog = {
  log: Log;
  entries: RecordedLogLine[];
  lines(level?: LogLevel): string[];
  clear(): void;
};

/** A Log that forwards every line to `sink` without filtering. */
export function sinkLog(sink: (line: string) => void): Log {
  return { error: sink, warn: sink, info: sink, debug: sink };
}

/** Shared test helper: records each levelled call without filtering. */
export function createRecordingLog(): RecordingLog {
  const entries: RecordedLogLine[] = [];
  const log: Log = {
    error: (line) => { entries.push({ level: "error", line }); },
    warn: (line) => { entries.push({ level: "warn", line }); },
    info: (line) => { entries.push({ level: "info", line }); },
    debug: (line) => { entries.push({ level: "debug", line }); },
  };
  return {
    log,
    entries,
    lines: (level) => level === undefined
      ? entries.map((entry) => entry.line)
      : entries.filter((entry) => entry.level === level).map((entry) => entry.line),
    clear: () => { entries.length = 0; },
  };
}
