// Shared plumbing for optimistic workspaceState documents: the versioned
// envelope gate, the update adapter over the durable writer, and the
// trailing-edge debounce timer whose handle never holds the host open.

import type { WorkspaceStateLike } from "../discovery/consent.js";
import { isObjectLike } from "../util/guards.js";
import type { Log } from "../util/log.js";
import { createVersionedWriter, type VersionedWriter } from "./versionedWriter.js";

/** The identity writer adapter every plain workspace document uses. */
export function createWorkspaceWriter(state: WorkspaceStateLike, log: Log): VersionedWriter {
  return createVersionedWriter({ update: (key, value) => state.update(key, value), log });
}

/** The raw envelope when it is an object carrying one of `versions`. */
export function readVersionedDocument(
  state: WorkspaceStateLike,
  key: string,
  versions: number | readonly number[],
): Record<string, unknown> | undefined {
  const raw = state.get(key);
  if (!isObjectLike(raw)) return undefined;
  const allowed = typeof versions === "number" ? [versions] : versions;
  if (!allowed.includes(raw.version as number)) return undefined;
  return raw;
}

/** One envelope gate: object root, matching version, payload passing `isValid`. */
export function readVersionedPayload<T>(
  state: WorkspaceStateLike,
  key: string,
  version: number | readonly number[],
  payloadKey: string,
  isValid: (value: unknown) => value is T,
): T | undefined {
  const document = readVersionedDocument(state, key, version);
  if (document === undefined) return undefined;
  const payload = document[payloadKey];
  return isValid(payload) ? payload : undefined;
}

/** Timer seam: the host defaults to setTimeout; tests may inject one. */
export type DebouncedTimer = {
  start(callback: () => void, ms: number): NodeJS.Timeout;
  clear(timer: NodeJS.Timeout): void;
};

const defaultTimer: DebouncedTimer = {
  start: (callback, ms) => setTimeout(callback, ms),
  clear: (timer) => clearTimeout(timer),
};

export type DebouncedPersister = {
  /** Mark dirty and arm one timer for the trailing edge of the window. */
  schedule(): void;
  /** Clear the timer and the dirty mark without running. */
  cancel(): void;
  /** Clear the timer and run once when dirty; returns whether it ran. */
  flush(): boolean;
};

/** One state.update per window, never one per event; the timer is unref'd. */
export function createDebouncedPersister(
  run: () => void,
  flushMs: number,
  options: { timerFactory?(): DebouncedTimer } = {},
): DebouncedPersister {
  const timer = options.timerFactory ? options.timerFactory() : defaultTimer;
  let handle: NodeJS.Timeout | undefined;
  let dirty = false;

  function flush(): boolean {
    if (handle !== undefined) {
      timer.clear(handle);
      handle = undefined;
    }
    if (!dirty) return false;
    dirty = false;
    run();
    return true;
  }

  return {
    schedule() {
      dirty = true;
      if (handle !== undefined) return;
      handle = timer.start(() => {
        handle = undefined;
        if (!dirty) return;
        dirty = false;
        run();
      }, flushMs);
      handle.unref?.();
    },
    cancel() {
      if (handle !== undefined) {
        timer.clear(handle);
        handle = undefined;
      }
      dirty = false;
    },
    flush,
  };
}
