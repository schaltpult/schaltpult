// One vscode-free inactivity wiring shared by the VSIX
// composition root and the standalone server. Reads the setting, normalizes it
// (malformed values fall back to the documented default with a diagnostic),
// and reconfigures every live watchdog on change — the watchdog itself keeps
// elapsed progress; this module never resets timers or settles anything.

import {
  createTurnWatchdog,
  normalizeInactivitySetting,
  type InactivityPolicy,
  type TurnHealth,
  type TurnWatchdog,
  type WatchdogPorts,
} from "./turnWatchdog.js";
import type { Log } from "../util/log.js";

export const productionWatchdogPorts = (): WatchdogPorts => ({
  clock: { now: () => Date.now() },
  timer: {
    schedule: (delayMs: number, run: () => void) => setTimeout(run, delayMs),
    cancel: (handle: unknown) => clearTimeout(handle as NodeJS.Timeout),
  },
});

export type InactivityWiring = {
  policy(): InactivityPolicy;
  create(inputs: { onHealthChange(health: TurnHealth): void }): TurnWatchdog;
  /** Re-read the setting and apply it to every live watchdog. */
  refresh(): void;
  /** Live (undisposed) watchdog count — observability for the registry seam. */
  liveCount(): number;
  dispose(): void;
};

export function createInactivityWatchdogWiring(opts: {
  readSetting(): unknown;
  ports(): WatchdogPorts;
  log: Log;
}): InactivityWiring {
  const live = new Set<TurnWatchdog>();
  let current = normalizeInactivitySetting(opts.readSetting());
  if (current.diagnostic !== undefined) opts.log.warn(current.diagnostic);
  return {
    policy: () => current.policy,
    create(inputs) {
      const wd = createTurnWatchdog(opts.ports(), inputs.onHealthChange);
      wd.configure(current.policy);
      live.add(wd);
      // Every created watchdog must leave the registry when its chat
      // closes — the returned handle removes itself from `live` on dispose(),
      // so dead watchdogs (and their captured aggregate closures) are never
      // reconfigured or held beyond the owning conversation's lifetime.
      return {
        configure: (policy) => wd.configure(policy),
        turnState: (identity, turn) => wd.turnState(identity, turn),
        progress: (identity, signal) => wd.progress(identity, signal),
        descendantWait: (scope, waiting) => wd.descendantWait(scope, waiting),
        settle: () => wd.settle(),
        retire: () => wd.retire(),
        health: () => wd.health(),
        dispose: () => {
          wd.dispose();
          live.delete(wd);
        },
      };
    },
    refresh() {
      const next = normalizeInactivitySetting(opts.readSetting());
      if (next.diagnostic !== undefined) opts.log.warn(next.diagnostic);
      current = next;
      for (const wd of live) wd.configure(current.policy);
    },
    dispose() {
      for (const wd of live) wd.dispose();
      live.clear();
    },
    liveCount() {
      return live.size;
    },
  };
}
