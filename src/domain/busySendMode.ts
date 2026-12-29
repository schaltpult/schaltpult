// The busy-send default mode: shared between the settings resolver and both
// hosts' config reads. It is explicit user choice, never inferred from agent
// options, and controls only the composer's starting Send now mode.

import { invalidSettingDiagnostic } from "./settingsDiagnostic.js";

export type BusySendMode = "queue" | "sendNow";

const DEFAULT_BUSY_SEND_MODE: BusySendMode = "queue";

export function isBusySendMode(value: unknown): value is BusySendMode {
  return value === "queue" || value === "sendNow";
}

export function busySendModeDiagnostic(raw: unknown): string {
  return invalidSettingDiagnostic("busySendMode", `"queue" or "sendNow"`, raw);
}

/** Never coerces: an unknown stored value falls back to the shipped default. */
export function normalizeBusySendMode(raw: unknown): { value: BusySendMode; diagnostic?: string } {
  if (raw === undefined) return { value: DEFAULT_BUSY_SEND_MODE };
  if (isBusySendMode(raw)) return { value: raw };
  return {
    value: DEFAULT_BUSY_SEND_MODE,
    diagnostic: `${busySendModeDiagnostic(raw)}; using the default "${DEFAULT_BUSY_SEND_MODE}"`,
  };
}

/** The one projection from the effective setting to the composer's starting mode. */
export function sendNowDefaultOf(mode: BusySendMode): boolean {
  return mode === "sendNow";
}
