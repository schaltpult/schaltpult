// Explicit severity mapping for the shared diagnostic(kind, message) sinks.
// Exhaustive over the known kind union so a new diagnostic kind fails compile.

import type { LogLevel } from "../util/log.js";

export type DirectedDiagnosticKind = "unknown-participant" | "inconsistent-participants";

export type ChatDiagnosticKind =
  | "crash"
  | "cleanup failure"
  | "stderr"
  | "malformed-association"
  | "invalid-directory"
  | "unannounced-session-update"
  | "unannounced-directed-message"
  | DirectedDiagnosticKind;

const DIAGNOSTIC_LEVELS: Record<ChatDiagnosticKind, LogLevel> = {
  // Late crash of an already-retired generation — deliberately ignored anomaly.
  crash: "warn",
  // Retirement cleanup failed — a real failure.
  "cleanup failure": "error",
  // Raw agent output on a retired generation.
  stderr: "debug",
  // Protocol integrity anomalies.
  "malformed-association": "warn",
  "invalid-directory": "warn",
  "unknown-participant": "warn",
  "inconsistent-participants": "warn",
  // Unannounced session traces.
  "unannounced-session-update": "debug",
  "unannounced-directed-message": "debug",
};

export function diagnosticLogLevel(kind: ChatDiagnosticKind): LogLevel {
  return DIAGNOSTIC_LEVELS[kind];
}

/** An ignored legacy current_mode_update: expected (debug) when the configOptions
 * channel is authoritative, an anomaly (warn) when no options source exists. */
export function ignoredModeUpdateLevel(source: string | undefined): LogLevel {
  return source === "configOptions" ? "debug" : "warn";
}
