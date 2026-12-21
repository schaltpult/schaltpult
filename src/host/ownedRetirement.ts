// Reason-specific owned-resource retirement policy. The OS kill
// stays in the existing process-tree modules; this module owns ordering
// authority only: publish the completion, revoke callback authority and abort
// owned work synchronously, then terminate. The optional graceful close RPC
// is reserved for interactive reasons — shutdown never lets an
// unanswered optional RPC delay authoritative kill initiation.

import type { Log } from "../util/log.js";

export type RetirementReason =
  | "interactive-close"
  | "crash"
  | "auth-replacement"
  | "discovery"
  | "shutdown";

export type RetirementPorts = {
  /** Publish the completion BEFORE revocation so reentrant retirement
   * (a retire callback re-closing the same owner) joins this completion. */
  publish(completion: Promise<void>): void;
  /** Synchronous authority loss: retired flags, tracker teardown, map cleanup. */
  revoke(): void;
  /** Abort owned work (operation and generation abort controllers). */
  abort(): void;
  /** Optional graceful close RPC — never awaited for reason "shutdown". */
  optionalClose(): Promise<void>;
  /** Close the transport; must not throw. */
  closeTransport(): void;
  /** Authoritative OS tree kill; started synchronously for "shutdown". */
  kill(): Promise<void>;
  /** Settles when the root process is gone; its descendants may live on until `kill` settles. */
  exited?: Promise<unknown>;
  /** Track the completion until it settles — outside the active map. */
  track(completion: Promise<void>): void;
  log: Log;
};

/** A normal exit takes its process tree along within this time. */
const LEFTOVER_GRACE_MS = 200;

/** Runs the tree kill and says so when it is leftover child processes that hold it up. */
function killTree({ kill, exited, log }: RetirementPorts): Promise<void> {
  const termination = kill();
  if (exited === undefined) return termination;
  let settled = false;
  let timer: NodeJS.Timeout | undefined;
  let waitingSince: number | undefined;
  const rootGone = (): void => {
    if (settled) return;
    const exitedAt = Date.now();
    timer = setTimeout(() => {
      waitingSince = exitedAt;
      log.info("agent process is gone, waiting for its leftover child processes");
    }, LEFTOVER_GRACE_MS);
    timer.unref();
  };
  void exited.then(rootGone, rootGone);
  const finish = (gone: boolean) => (): void => {
    settled = true;
    clearTimeout(timer);
    if (gone && waitingSince !== undefined) log.info(`leftover child processes gone after ${Date.now() - waitingSince}ms`);
  };
  void termination.then(finish(true), finish(false));
  return termination;
}

const flush = () => new Promise<void>((resolve) => setImmediate(resolve));

export function retireOwned(reason: RetirementReason, ports: RetirementPorts): Promise<void> {
  let resolve!: () => void;
  let reject!: (error: unknown) => void;
  const completion = new Promise<void>((yes, no) => { resolve = yes; reject = no; });
  ports.publish(completion);
  ports.track(completion);
  // Synchronous prefix: authority is gone before any abort callback can
  // reenter retirement.
  ports.revoke();
  ports.abort();
  void (async () => {
    if (reason === "shutdown") {
      // No flush, no optional close — kill initiation is synchronous
      // with retirement, so shutdown returns only after every tree kill
      // has started. The flush AFTER initiation lets the already-cancelled
      // pending interactions finish writing before the transport drops.
      const termination = killTree(ports);
      // Observe a rejection in the same tick as initiation — the flush await
      // below must never leave a synchronously rejected kill unhandled.
      const observed = termination.then(
        () => undefined,
        (error: unknown) => {
          ports.log.error(`ownedRetirement: kill failed: ${String(error)}`);
        },
      );
      await flush();
      ports.closeTransport();
      await observed;
      return;
    }
    try { await ports.optionalClose(); } catch (error) { ports.log.warn(`ownedRetirement: close failed: ${String(error)}`); }
    ports.closeTransport();
    try { await killTree(ports); } catch (error) { ports.log.error(`ownedRetirement: kill failed: ${String(error)}`); }
  })().then(resolve, reject);
  return completion;
}
