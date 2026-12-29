// In-memory stand-in for the extension's workspace state. Every write is also
// recorded in `writes`; `clone` stores a structured clone of each value, the
// way the real state round-trips through JSON.
import type { WorkspaceStateLike } from "../../src/discovery/consent.js";

export type MemoryState = WorkspaceStateLike & { writes: { key: string; value: unknown }[] };

export type MemoryStateOptions = {
  clone?: boolean;
  /** Backing map (pre-seeded and shared with the caller). */
  stored?: Map<string, unknown>;
  /** Replace the default write (store + record) for failure injection. */
  update?: WorkspaceStateLike["update"];
};

export function memoryState(options: MemoryStateOptions = {}): MemoryState {
  const store = options.stored ?? new Map<string, unknown>();
  const writes: { key: string; value: unknown }[] = [];
  return {
    writes,
    get: (key: string) => store.get(key),
    update: options.update ?? ((key, value) => {
      writes.push({ key, value });
      store.set(key, options.clone === true ? structuredClone(value) : value);
    }),
  };
}
