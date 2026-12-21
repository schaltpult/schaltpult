// Settings-store refresh diagnostics and log-level wiring out of
// createStandaloneServer. The store is constructed with this wiring's
// onRefreshDiagnostics, so the store read is late-bound.

import { normalizeLogLevel, type LevelledLog, type LogLevel } from "../util/log.js";
import { resolveEffectiveSettings } from "./settings.js";
import type { SettingsStore } from "./settingsStore.js";

export type SettingsWiringCtx = {
  readonly log: LevelledLog;
  /** Late-bound: the store takes the onRefreshDiagnostics callback below. */
  settings(): Pick<SettingsStore, "current">;
};

export type SettingsWiring = {
  onRefreshDiagnostics(diagnostics: readonly string[]): void;
  flushSettingsDiagnostics(): void;
  applyStoredLogLevel(): LogLevel | undefined;
  completeGlobalMutation(): void;
};

export function createSettingsWiring(ctx: SettingsWiringCtx): SettingsWiring {
  const { log } = ctx;
  // Refresh diagnostics are deferred until after the effective level applies,
  // so a hand-edited invalid logLevel's warning is not filtered by the old
  // stricter level.
  const deferredSettingsDiagnostics: string[] = [];
  function flushSettingsDiagnostics(): void {
    for (const diagnostic of deferredSettingsDiagnostics.splice(0)) {
      log.warn(`settings: ${diagnostic}`);
    }
  }
  // Apply the stored global level from the store's current state. Initial load
  // is silent; a later global write announces only an actual level change.
  function applyStoredLogLevel(): LogLevel | undefined {
    const effective = resolveEffectiveSettings({ global: ctx.settings().current(), project: {} });
    const next = normalizeLogLevel(effective.logLevel.value).level;
    if (next === log.level()) return undefined;
    log.setLevel(next);
    return next;
  }
  // refreshState() may replace the store's current state even when the mutation
  // itself is refused (e.g. stale), so the stored level is applied whatever the
  // result — before the deferred diagnostics are flushed.
  function completeGlobalMutation(): void {
    const changed = applyStoredLogLevel();
    flushSettingsDiagnostics();
    if (changed !== undefined) log.always(`log level set to ${changed}`);
  }
  return {
    onRefreshDiagnostics: (diagnostics) => { deferredSettingsDiagnostics.push(...diagnostics); },
    flushSettingsDiagnostics,
    applyStoredLogLevel,
    completeGlobalMutation,
  };
}
