// One durable-document skeleton shared by the server stores: memoized load,
// adopt-once tracking, refresh inside the mutation queue, a FIFO mutation tail
// with a drain handle, and the atomic whole-document write with failure log and
// mapped outcome. Stores keep their domain validation, serialization, CAS
// decision and last-good projection policy. Server/storage only.

import { rm } from "node:fs/promises";
import { join } from "node:path";
import { errorMessage } from "../util/errorMessage.js";
import type { Log } from "../util/log.js";
import { createMutationQueue, writeAtomicFile } from "./atomicDocumentFile.js";

export type AtomicWriteOutcome =
  | { ok: true }
  | { ok: false; diagnostic: string; error: unknown };

export type AtomicWriteTarget = {
  stateDir: string;
  fileName: string;
  /** Log label printed before the diagnostic; omitted = no failure log. */
  failureLabel?: string;
  /** An outdated copy is worse than none: remove the file when a write fails. */
  removeOnFailure?: boolean;
};

export type DurableDocumentOptions<State> = {
  log: Log;
  /** Read the document and map it to a state. */
  read(): Promise<State>;
  /** Apply an adopted read state to the store's live projection. */
  adopt(state: State): void;
  /** Runs once with the memoized initial read state (initial-load diagnostics). */
  onFirstLoad?(state: State): void;
  /** Runs before a refreshed state is adopted. */
  onRefresh?(state: State): void;
};

export type DurableDocument<State> = {
  /** Memoized read; does not adopt. */
  loaded(): Promise<State>;
  /** Memoized read; adopts the state when none has been resolved yet. */
  trackedLoad(): Promise<State>;
  /** Read again and adopt; the mutation precondition. */
  refresh(): Promise<State>;
  /** Adopt a state the store read itself. */
  adopt(state: State): void;
  /** The adopted state (undefined before the first adoption). */
  resolved(): State | undefined;
  /** FIFO mutation queue. */
  enqueue<T>(op: () => Promise<T>): Promise<T>;
  /** Atomic write for inside a queued mutation; never throws. */
  commitAtomic(write: () => Promise<void>, target: AtomicWriteTarget): Promise<AtomicWriteOutcome>;
  /** Queued whole-document write; rejects with the original error on failure. */
  enqueueWrite(payload: string, target: AtomicWriteTarget): Promise<void>;
  /** Await every queued operation; never rejects. */
  flush(): Promise<void>;
};

export function createDurableDocument<State>(options: DurableDocumentOptions<State>): DurableDocument<State> {
  let loading: Promise<State> | undefined;
  let resolvedState: State | undefined;
  let firstLoadSeen = false;
  const enqueue = createMutationQueue();

  function adopt(state: State): void {
    resolvedState = state;
    options.adopt(state);
  }

  function loaded(): Promise<State> {
    if (loading === undefined) loading = options.read();
    return loading;
  }

  function trackedLoad(): Promise<State> {
    return loaded().then((state) => {
      // A mutation may already have replaced the startup snapshot.
      if (resolvedState === undefined) adopt(state);
      if (!firstLoadSeen) {
        firstLoadSeen = true;
        options.onFirstLoad?.(state);
      }
      return state;
    });
  }

  async function refresh(): Promise<State> {
    const state = await options.read();
    options.onRefresh?.(state);
    adopt(state);
    return state;
  }

  async function commitAtomic(write: () => Promise<void>, target: AtomicWriteTarget): Promise<AtomicWriteOutcome> {
    try {
      await write();
      return { ok: true };
    } catch (error) {
      const diagnostic = errorMessage(error);
      if (target.removeOnFailure === true) {
        await rm(join(target.stateDir, target.fileName), { force: true }).catch(() => {});
      }
      if (target.failureLabel !== undefined) options.log.error(`${target.failureLabel}: ${diagnostic}`);
      return { ok: false, diagnostic, error };
    }
  }

  function enqueueWrite(payload: string, target: AtomicWriteTarget): Promise<void> {
    return enqueue(async () => {
      const written = await commitAtomic(
        () => writeAtomicFile(target.stateDir, target.fileName, payload),
        target,
      );
      if (!written.ok) throw written.error;
    });
  }

  return {
    loaded,
    trackedLoad,
    refresh,
    adopt,
    resolved: () => resolvedState,
    enqueue,
    commitAtomic,
    enqueueWrite,
    flush: () => enqueue.drain(),
  };
}
