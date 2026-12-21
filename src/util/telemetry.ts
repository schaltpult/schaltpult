// Telemetry seam. A narrow vscode-free wrapper over the built-in
// TelemetryLogger: telemetryLevel honoring is delegated entirely to the
// logger (no manual level reads — RESEARCH Pattern 4), and payloads are
// enums/counts/durations only — never prompt text, env values, or file
// contents (constraint carried into the telemetry events). Pinned design decision:
// no defensive wrap — a throwing logger propagates to the caller.

/** Minimal seam satisfied by vscode.env.TelemetryLogger and test fakes. */
export type TelemetryLike = {
  logUsage(name: string, data?: Record<string, unknown>): void;
  logError(nameOrError: string | Error, data?: Record<string, unknown>): void;
};

/** Event list (registry browse dropped). Shared by wiring and tests. */
export const TELEMETRY_EVENTS = [
  "activation",
  "connect_start",
  "connect_end",
  "disconnect",
  "spawn_mechanism",
  "agent_error",
  "permission_requested",
  "permission_responded",
  "message_sent",
  "agent_added",
  "agent_edited",
  "agent_removed",
  "log_command",
  "traffic_command",
] as const;

export type TelemetryEventName = (typeof TELEMETRY_EVENTS)[number];

export type Telemetry = {
  /** One usage event; `data` values are enums/counts/durations only. */
  event(name: TelemetryEventName, data?: Record<string, number | string>): void;
  /** Fixed error label; source-error content stays local. */
  error(err: unknown): void;
};

export function createTelemetry(logger: TelemetryLike): Telemetry {
  return {
    event(name, data) {
      logger.logUsage(name, data);
    },
    error() {
      logger.logError("agent_error");
    },
  };
}
