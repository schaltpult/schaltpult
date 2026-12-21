// The shared durable-write seam for versioned
// workspaceState payloads. Each write captures an immutable clone at enqueue
// time, writes run FIFO (each awaits the previous update thenable), and a
// rejection is logged through the caller's port and reported by the next
// flush() without stalling later writes. Pure module: no vscode.

import type { Log } from "../util/log.js";

export type VersionedWriterPorts = {
  update(key: string, value: unknown): Thenable<void> | void;
  /** Caller-owned logging — messages must never carry env/secret values. */
  log: Log;
};

/** The reset-all seam every persisting store exposes: a one-way latch. After
 * latch() every later write is dropped, whether it comes from a debounce
 * timer, a late caller or a deactivation flush. Writes already handed to the
 * port stay in flight (flush() still awaits them). There is no un-latch. */
export type Latchable = { latch(): void };

export type VersionedWriteResult = { ok: true } | { ok: false; error: unknown };

export type VersionedWriter = Latchable & {
  /** Enqueue a durable write; never rejects. The payload is cloned at enqueue.
   * Resolves with the write's own outcome (a failure is also recorded for flush). */
  write(key: string, value: unknown): Promise<VersionedWriteResult>;
  /** Await every write enqueued so far; reject with the failures captured
   * since the previous flush (a clean window resolves). */
  flush(): Promise<void>;
};

export function createVersionedWriter(ports: VersionedWriterPorts): VersionedWriter {
  let tail: Promise<unknown> = Promise.resolve();
  /** Writes that are running or queued behind `tail` (call order). */
  let pending = 0;
  let latched = false;
  let failures: unknown[] = [];

  function record(error: unknown): void {
    failures.push(error);
    ports.log.error(`workspaceState.update failed: ${String(error)}`);
  }

  function startWrite(key: string, captured: unknown): Promise<VersionedWriteResult> {
    let thenable: Thenable<void> | void;
    try {
      thenable = ports.update(key, captured);
    } catch (error) {
      record(error);
      pending -= 1;
      return Promise.resolve({ ok: false, error });
    }
    if (thenable === undefined) {
      // Synchronous durable write — nothing to await.
      pending -= 1;
      return Promise.resolve({ ok: true });
    }
    return Promise.resolve(thenable).then(
      () => { pending -= 1; return { ok: true as const }; },
      (error: unknown) => {
        record(error);
        pending -= 1;
        return { ok: false as const, error };
      },
    );
  }

  return {
    write(key, value) {
      if (latched) return Promise.resolve({ ok: true });
      const captured = structuredClone(value);
      // A write against an idle queue calls ports.update synchronously (a
      // sync thenable is durable before write() returns); a write while any
      // write is running or queued chains FIFO behind it, including one that
      // arrives in the gap between a write settling and the next one starting.
      const direct = pending === 0;
      pending += 1;
      const result = direct ? startWrite(key, captured) : tail.then(() => startWrite(key, captured));
      tail = result;
      return result;
    },
    latch() {
      latched = true;
    },
    flush() {
      const current = tail;
      return current.then(() => {
        if (failures.length > 0) {
          const errors = failures;
          failures = [];
          throw new AggregateError(
            errors,
            `versionedWriter: durable writes failed since the last flush: ${errors.map(String).join("; ")}`,
          );
        }
      });
    },
  };
}
