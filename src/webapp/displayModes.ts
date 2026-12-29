// The user's last display-mode cycle in localStorage: one key holding the
// JSON choice, read through the shared validation on every access.

import {
  parseStoredDisplayModes,
  serializeDisplayModes,
  type DisplayModeBackend,
  type DisplayModeChoice,
} from "../wire/displayModes.js";
import type { AppearanceStorage } from "./appearance.js";
import { safeGet, safeSet } from "./safeStorage.js";

export const DISPLAY_MODES_STORAGE_KEY = "schaltpult.displayModes";

export function readDisplayModes(storage: AppearanceStorage | undefined): DisplayModeChoice {
  return parseStoredDisplayModes(safeGet(storage, DISPLAY_MODES_STORAGE_KEY));
}

export function writeDisplayModes(storage: AppearanceStorage | undefined, choice: DisplayModeChoice): void {
  safeSet(storage, DISPLAY_MODES_STORAGE_KEY, serializeDisplayModes(choice));
}

/** The store backend over localStorage: the JSON document, parsed on read and
 * serialized on write. `storage` is resolved on every access (it may come and go);
 * a failing storage reads as empty and drops writes silently. */
export function localStorageBackend(storage: () => AppearanceStorage | undefined): DisplayModeBackend {
  return {
    read: () => readDisplayModes(storage()),
    write: (choice) => writeDisplayModes(storage(), choice),
  };
}
