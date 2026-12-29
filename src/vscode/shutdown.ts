// The extension's bounded shutdown: one published completion (reentrant
// deactivate joins), synchronous kill-all, a shared 3 s budget, discovery and
// chat retirement, and the versioned store flushes. The completion is
// published before any effect runs.

import { createShutdownDeadline, type ProcessOwnership } from "../host/processOwnership.js";
import type { Log } from "../util/log.js";
import {
  beginShutdownStores,
  finishShutdownStores,
  flushStores,
  type VersionedStores,
} from "./versionedStores.js";

type ShutdownCtx = {
  readonly ownership: ProcessOwnership;
  readonly discovery: { dispose(): Promise<unknown> };
  readonly registry: { shutdownAll(options: { kind: "await-retirement" }): Promise<unknown> };
  readonly stores: VersionedStores;
  readonly log: Log;
};

/** The one published shutdown completion (reentrant deactivate joins). */
let shutdownCompletion: Promise<void> | undefined;

/** Fresh activation publishes its own shutdown completion. */
export function resetShutdownCompletion(): void {
  shutdownCompletion = undefined;
}

export function createShutdown(ctx: ShutdownCtx): () => Promise<void> {
  const { ownership, discovery, registry, stores, log } = ctx;
  return () => {
    // Publish before effects so a reentrant deactivate joins this
    // completion instead of starting a second shutdown.
    if (shutdownCompletion !== undefined) return shutdownCompletion;
    let resolveCompletion!: () => void;
    shutdownCompletion = new Promise<void>((resolve) => {
      resolveCompletion = resolve;
    });
    // First: closing the chats empties their queues and drafts.
    beginShutdownStores(stores);
    // Ordinary retirement starts synchronously for EVERY acquired
    // owner — including owners already detached from the chat/discovery maps
    // and owners whose retirement is waiting on an optional close RPC.
    ownership.killAll();
    const deadline = createShutdownDeadline({
      budgetMs: 3000,
      force: () => ownership.forceAll(),
      log,
    });
    const drain = async () => {
      while (ownership.size() > 0) {
        const settled = ownership.settled();
        if (await Promise.race([settled.then(() => false), deadline.completion.then(() => true)])) return;
      }
    };
    // Discovery kills start in dispose()'s prefix and are
    // tracked to completion; chats close under the "shutdown" retirement
    // reason (kill already started above; optional close RPC skipped).
    const discoveryDone = discovery.dispose().catch((error) =>
      log.error(`discoveryListing: dispose failed: ${String(error)}`));
    // Every versioned store flush awaits its REAL durable write; the
    // flushes join the SAME total deadline below. Failures surface through
    // the log only (no env values).
    const storeFlushes = flushStores(stores, (error) =>
      log.error(`workspaceState flush failed: ${String(error)}`));
    // One effective production total deadline: the registry
    // awaits real retirement and creates no second timer race.
    const all = Promise.all([
      discoveryDone,
      registry.shutdownAll({ kind: "await-retirement" }),
      storeFlushes,
      drain(),
    ]).then(async () => {
      // Chats still record activity while they close, after the flush above;
      // a clean store writes nothing.
      await finishShutdownStores(stores, (error) =>
        log.error(`workspaceState flush failed: ${String(error)}`));
    });
    void Promise.race([all, deadline.completion]).then(
      () => {
        deadline.cancel(); // early ordinary completion releases the budget timer
        resolveCompletion();
      },
      (error: unknown) => {
        deadline.cancel();
        log.error(`shutdown: ordinary work failed: ${String(error)}`);
        resolveCompletion();
      },
    );
    return shutdownCompletion;
  };
}
