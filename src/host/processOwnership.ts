// Activation-owned acquisition inventory. Registry/discovery
// maps drop their references before retirement settles, so shutdown cannot
// reach those owners through the maps. This collection keeps the acquired
// handles themselves: an owner stays tracked across root exit, registry
// removal, generation replacement and a pending optional close RPC, and is
// released only when its retirement is confirmed. An unconfirmed rejection
// keeps it acquired so shutdown cannot treat the process as retired.
//
// The shared deadline is one referenced timer. Its expiry callback sweeps
// synchronous force BEFORE resolving, so a caller that awaits shutdown knows
// every still-acquired owner was forced before shutdown returned.

import type { Log } from "../util/log.js";

export type ProcessOwner = {
  /** Ordinary retirement; idempotent, completion belongs to tree retirement. */
  kill(): Promise<void>;
  /** Immediate synchronous force; inert once retirement settles. */
  forceKill(): void;
};

export type ProcessOwnership = {
  /** Registers an acquired owner by identity (duplicate acquire is a no-op). */
  acquire(owner: ProcessOwner): void;
  /** Drops ownership — only from the owner's actual retirement observer. */
  release(owner: ProcessOwner): void;
  /** Number of still-acquired owners (observability/tests). */
  size(): number;
  /** Resolves when the acquired inventory becomes empty. */
  settled(): Promise<void>;
  /** Synchronously initiates ordinary retirement for every acquired owner. */
  killAll(): void;
  /** Synchronously forces every still-acquired owner, isolating failures. */
  forceAll(): void;
};

export function createProcessOwnership(deps: { log: Log }): ProcessOwnership {
  const owners = new Set<ProcessOwner>();
  const waiters = new Set<() => void>();
  return {
    acquire(owner) {
      owners.add(owner);
    },
    release(owner) {
      if (owners.delete(owner) && owners.size === 0) {
        for (const resolve of waiters) resolve();
        waiters.clear();
      }
    },
    size() {
      return owners.size;
    },
    settled() {
      if (owners.size === 0) return Promise.resolve();
      return new Promise<void>((resolve) => { waiters.add(resolve); });
    },
    killAll() {
      for (const owner of owners) {
        try {
          // A kill failure must never reject the caller or strand siblings.
          void owner.kill().catch((error: unknown) => {
            deps.log.error(`processOwnership: kill failed: ${String(error)}`);
          });
        } catch (error) {
          deps.log.error(`processOwnership: kill failed: ${String(error)}`);
        }
      }
    },
    forceAll() {
      // Snapshot: a release/acquire during a force callback cannot skip or
      // re-visit a sibling.
      for (const owner of [...owners]) {
        try {
          owner.forceKill();
        } catch (error) {
          deps.log.error(`processOwnership: force failed: ${String(error)}`);
        }
      }
    },
  };
}

/** Spawns a process and keeps it in the inventory until its retirement is
 * confirmed. The exit of the root process alone proves nothing: a descendant
 * can still run. */
export function spawnOwned<T extends ProcessOwner>(
  ownership: Pick<ProcessOwnership, "acquire" | "release">,
  spawn: (onRetired: () => void) => T,
): T {
  let owner: T | undefined;
  owner = spawn(() => { if (owner !== undefined) ownership.release(owner); });
  ownership.acquire(owner);
  return owner;
}

export type ShutdownDeadline = {
  /** Resolves after the synchronous force sweep at expiry. */
  readonly completion: Promise<void>;
  /** Cancels the budget once ordinary work wins; idempotent. */
  cancel(): void;
};

export function createShutdownDeadline(opts: {
  budgetMs: number;
  /** Synchronous sweep — never awaited. */
  force(): void;
  log: Log;
}): ShutdownDeadline {
  let timer: NodeJS.Timeout | undefined;
  let settled = false;
  let resolve!: () => void;
  const completion = new Promise<void>((yes) => {
    resolve = yes;
  });
  // Referenced on purpose: while the deadline is pending the host must not
  // exit without running the force sweep.
  timer = setTimeout(() => {
    settled = true;
    timer = undefined;
    try {
      opts.force();
    } catch (error) {
      opts.log.error(`shutdownDeadline: force sweep failed: ${String(error)}`);
    }
    resolve();
  }, opts.budgetMs);
  return {
    completion,
    cancel() {
      if (settled) return;
      settled = true;
      if (timer !== undefined) {
        clearTimeout(timer);
        timer = undefined;
      }
      resolve();
    },
  };
}
