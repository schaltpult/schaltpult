// Host-neutral levelled log primitives. Leaf module: safe in the webview and
// webapp graphs (no Node, no VS Code, no traffic code).

export const LOG_LEVELS = ["error", "warn", "info", "debug"] as const;
export type LogLevel = (typeof LOG_LEVELS)[number];
export const DEFAULT_LOG_LEVEL: LogLevel = "info";

/** The port every shared module receives; one method per severity. */
export type Log = {
  error(line: string): void;
  warn(line: string): void;
  info(line: string): void;
  debug(line: string): void;
  /** False when debug lines are filtered out, so a costly one need not be built.
   * Absent = unknown: build it. */
  debugEnabled?(): boolean;
};

/** A line whose level is chosen by the callback that produced it. */
export type LogLine = {
  level: LogLevel;
  line: string;
};

/** Held by the host composition root only. */
export type LevelledLog = Log & {
  /** Bypasses the filter; tagged [info]. Version banner and level changes. */
  always(line: string): void;
  setLevel(level: LogLevel): void;
  level(): LogLevel;
};

export const noopLog: Log = {
  error: () => {},
  warn: () => {},
  info: () => {},
  debug: () => {},
  debugEnabled: () => false,
};

const VERBOSITY: Record<LogLevel, number> = {
  error: 0,
  warn: 1,
  info: 2,
  debug: 3,
};

const CONTROL_CHARS = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g;

/** One physical line: newlines escaped, remaining C0 controls replaced. */
export function oneLine(value: string): string {
  return value.replace(/\r\n|\r|\n/g, "\\n").replace(CONTROL_CHARS, "\uFFFD");
}

export function normalizeLogLevel(raw: unknown): { level: LogLevel; diagnostic?: string } {
  if (raw === undefined) return { level: DEFAULT_LOG_LEVEL };
  if (typeof raw === "string" && (LOG_LEVELS as readonly string[]).includes(raw)) {
    return { level: raw as LogLevel };
  }
  let shown: string;
  try {
    shown = JSON.stringify(raw) ?? String(raw);
  } catch {
    shown = String(raw);
  }
  return {
    level: DEFAULT_LOG_LEVEL,
    diagnostic: `logLevel must be one of ${LOG_LEVELS.map((level) => JSON.stringify(level)).join(", ")} — got ${shown}; using the default "${DEFAULT_LOG_LEVEL}"`,
  };
}

export function prefixLog(log: Log, prefix: string): Log {
  return {
    error: (line) => log.error(`${prefix}: ${line}`),
    warn: (line) => log.warn(`${prefix}: ${line}`),
    info: (line) => log.info(`${prefix}: ${line}`),
    debug: (line) => log.debug(`${prefix}: ${line}`),
    debugEnabled: () => log.debugEnabled?.() !== false,
  };
}

export function createLevelledLog(options: {
  write(line: string): void;
  level: LogLevel;
  now(): Date;
}): LevelledLog {
  let current = options.level;
  const writeAt = (level: LogLevel, line: string): void => {
    options.write(`${options.now().toISOString()} [${level}] ${oneLine(line)}`);
  };
  const emit = (level: LogLevel, line: string): void => {
    if (VERBOSITY[level] <= VERBOSITY[current]) writeAt(level, line);
  };
  return {
    error: (line) => emit("error", line),
    warn: (line) => emit("warn", line),
    info: (line) => emit("info", line),
    debug: (line) => emit("debug", line),
    debugEnabled: () => current === "debug",
    always: (line) => writeAt("info", line),
    setLevel: (level) => {
      current = level;
    },
    level: () => current,
  };
}
