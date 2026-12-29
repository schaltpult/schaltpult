// In-memory Storage/AppearanceStorage stand-in shared by the webapp and
// settings suites; tests can inspect `entries` directly.

import type { AppearanceStorage } from "../../src/webapp/appearance.js";

export type MemoryStorage = AppearanceStorage & { entries: Map<string, string> };

export function memoryStorage(initial: Record<string, string> = {}): MemoryStorage {
  const entries = new Map(Object.entries(initial));
  return {
    entries,
    getItem: key => entries.get(key) ?? null,
    setItem: (key, value) => { entries.set(key, value); },
    removeItem: key => { entries.delete(key); },
  };
}
