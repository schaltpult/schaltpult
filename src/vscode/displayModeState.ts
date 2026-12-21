// The user's last display-mode cycle in the extension's global state: one
// memento key holding the choice object, resolved against the display settings.

import {
  createDisplayModeStore,
  type DisplayDefaults,
  type DisplayModeBackend,
} from "../wire/displayModes.js";
import type { Log } from "../util/log.js";
import type { DisplayModeKind, VisibilityMode } from "../wire/visibilityMode.js";

export const DISPLAY_MODES_STATE_KEY = "schaltpult.displayModes";

/** Storage seam over `context.globalState` — user-level, not per workspace. */
export type MementoLike = {
  get(key: string): unknown;
  update(key: string, value: unknown): Thenable<void> | void;
};

/** The memento stores the choice object itself. */
function mementoBackend(memento: MementoLike, isLatched: () => boolean): DisplayModeBackend {
  return {
    read: () => memento.get(DISPLAY_MODES_STATE_KEY),
    // Reset-all latch: later writes are dropped (one-way).
    write: (choice) => (isLatched() ? undefined : memento.update(DISPLAY_MODES_STATE_KEY, choice)),
  };
}

export function createDisplayModeState(memento: MementoLike, options?: { log?: Log }): {
  /** The persisted last cycle over the raw setting values — `resolveDisplayDefaults`. */
  defaults(settings: unknown): DisplayDefaults;
  /** Read-modify-write of the single memento key: `withDisplayMode`. */
  cycle(kind: DisplayModeKind, mode: VisibilityMode): void;
  /** The setting for `kind` was edited: the edit supersedes the last cycle of that slot. */
  reset(kind: DisplayModeKind): void;
  /** One-way reset latch: every later write is dropped. */
  latch(): void;
} {
  let latched = false;
  const backend = mementoBackend(memento, () => latched);
  const store = createDisplayModeStore(backend, options);
  return {
    // VS Code is the host with a settings layer (see createDisplayModeStore).
    defaults: (settings) => createDisplayModeStore(backend, { settings: () => settings }).defaults(),
    cycle: store.cycle,
    reset: store.reset,
    latch: () => {
      latched = true;
    },
  };
}
