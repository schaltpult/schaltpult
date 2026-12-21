// In-memory stand-in for the extension's workspace state. Every write is also
// recorded in `writes`; `clone` stores a structured clone of each value, the
// way the real state round-trips through JSON.
import type { WorkspaceStateLike } from "../../src/discovery/consent.js";

export type MemoryState = WorkspaceStateLike & { writes: { key: string; value: unknown }[] };

export function memoryState(options: { clone?: boolean } = {}): MemoryState {
  const store = new Map<string, unknown>();
  const writes: { key: string; value: unknown }[] = [];
  return {
    writes,
    get: (key: string) => store.get(key),
    update: (key: string, value: unknown) => {
      writes.push({ key, value });
      store.set(key, options.clone === true ? structuredClone(value) : value);
    },
  };
}
