// Folded sections in localStorage: one key shared by "This chat" and the left
// panes. A toggle reads the stored set again just before writing, so another
// tab's folds are kept.

import { parseStoredFolds, serializeFolds, toggleFold } from "../client/folds.js";
import type { AppearanceStorage } from "./appearance.js";
import { safeGet } from "./safeStorage.js";

export const FOLD_STORAGE_KEY = "schaltpult.folds";

/** The stored folds; absent, corrupt or unavailable storage folds nothing. */
export function readFolds(storage: AppearanceStorage | undefined): ReadonlySet<string> {
  return parseStoredFolds(safeGet(storage, FOLD_STORAGE_KEY));
}

/** Toggle `id` and write the result. The stored set is read again first so
 * another tab's folds survive; without usable storage `memory` is the base. */
export function toggleStoredFold(
  storage: AppearanceStorage | undefined,
  memory: ReadonlySet<string>,
  id: string,
): ReadonlySet<string> {
  if (storage === undefined) return toggleFold(memory, id);
  let stored: ReadonlySet<string>;
  try {
    stored = parseStoredFolds(storage.getItem(FOLD_STORAGE_KEY));
  } catch {
    return toggleFold(memory, id);
  }
  const next = toggleFold(stored, id);
  try {
    storage.setItem(FOLD_STORAGE_KEY, JSON.stringify(serializeFolds(next)));
  } catch {
    return toggleFold(memory, id);
  }
  return next;
}

/** The tab's live fold set: read once, merged with storage on every toggle,
 * and announced to the surfaces that draw a foldable heading. */
export type FoldStore = {
  current(): ReadonlySet<string>;
  toggle(id: string): ReadonlySet<string>;
  /** Re-read the stored set after an external change (reset or another tab). */
  reload(): ReadonlySet<string>;
  subscribe(listener: (folds: ReadonlySet<string>) => void): () => void;
};

export function createFoldStore(storage: AppearanceStorage | undefined): FoldStore {
  let folds = readFolds(storage);
  const listeners = new Set<(folds: ReadonlySet<string>) => void>();
  const announce = (): void => {
    for (const listener of [...listeners]) listener(folds);
  };
  return {
    current: () => folds,
    toggle(id) {
      folds = toggleStoredFold(storage, folds, id);
      announce();
      return folds;
    },
    reload() {
      folds = readFolds(storage);
      announce();
      return folds;
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
  };
}
