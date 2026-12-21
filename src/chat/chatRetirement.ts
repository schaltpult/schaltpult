// The retirement cluster out of createChatLifecycle. Owns the tracked
// retirements and the per-generation `session/close` marker; the lifecycle
// keeps handleCrash (which writes its lifecycle state).

import { chatDebug, chatNow } from "./chatDebug.js";
import type { ChatAggregateDeps, ChatConnection, GenerationOwner } from "./chatTypes.js";
import type { createTimelineReducer } from "../timeline/reducer.js";
import type { TurnWatchdog } from "../host/turnWatchdog.js";
import type { SubagentTree } from "../subagents/subagentTree.js";
import type { SpawnedAgent } from "../connection/spawnTypes.js";
import { retireOwned, type RetirementReason } from "../host/ownedRetirement.js";
import { prefixLog } from "../util/log.js";
import type { ChatHealth } from "./chatHealth.js";

export type ChatRetirementCtx = {
  readonly deps: ChatAggregateDeps;
  readonly reducer: Pick<
    ReturnType<typeof createTimelineReducer>,
    "settleEcho" | "invalidatePresentation"
  >;
  readonly watchdog: TurnWatchdog | null;
  readonly subagents: Pick<SubagentTree, "invalidateForRecovery">;
  readonly health: Pick<ChatHealth, "endStallEpisode">;
};

export type ChatRetirement = {
  retire(owner: GenerationOwner, reason?: RetirementReason): Promise<void>;
  retirePendingAttempt(owner: GenerationOwner, process: SpawnedAgent, connection: ChatConnection): Promise<void>;
  /** Snapshot of the tracked retirement promises for teardown. */
  settled(): readonly Promise<void>[];
  /** Whether this owner's retirement sent `session/close` (debug line only). */
  closeSent(owner: GenerationOwner): boolean;
};

const flush = () => new Promise<void>((resolve) => setImmediate(resolve));
export function createRetirement(ctx: ChatRetirementCtx): ChatRetirement {
  const { deps, reducer, watchdog, subagents } = ctx;
  const { endStallEpisode } = ctx.health;
  const retirements = new Set<Promise<void>>();
  /** Generations whose retirement sent `session/close` (debug line only). */
  const sessionCloseSent = new WeakSet<GenerationOwner>();

  function retire(owner: GenerationOwner, reason: RetirementReason = "interactive-close"): Promise<void> {
    if (owner.retirement) return owner.retirement;
    // Retirement settles pinned request-only contexts too
    // (the transport dies) — exactly once, through the same settle path.
    subagents.invalidateForRecovery(owner);
    const op = owner.operation; owner.operation = undefined;
    const tag = `[chat=${owner.identity.chatId} generation=${owner.identity.generation}]`;
    const retireStartedAt = chatNow(deps);
    chatDebug(deps, owner.identity, `generation retiring (reason=${reason}, sessionBound=${owner.sessionId !== undefined})`);
    const completion = retireOwned(reason, {
      // Publish before revocation: a retire callback reentering close()
      // joins THIS completion instead of starting a second retirement.
      publish: (c) => { owner.retirement = c; },
      revoke() {
        owner.retired = true;
        owner.pendingUpdates = [];
        // V9: the early-update buffer dies with its generation.
        owner.pendingEcho = undefined;
        // Echo ownership ends with its turn — a retired generation's
        // unclaimed echo must not be claimable by later user chunks on a
        // successor connection (the row itself stays, the claim window dies).
        reducer.settleEcho();
        // A retired generation's queued presentation is inert —
        // no late scheduled callback may emit after revocation.
        reducer.invalidatePresentation();
        deps.onGenerationRetire?.(owner.identity);
        for (const card of owner.interactions) {
          chatDebug(deps, owner.identity, `interaction settled (kind=${card.kind}, interactionId=${card.interactionId}, outcome=retired)`);
        }
        owner.tracker.teardown();
        endStallEpisode(); // The outage ends the episode
        watchdog?.retire(); // The owning generation's budget/health die here
      },
      abort() {
        op?.controller.abort();
        owner.cancellation.abort();
      },
      async optionalClose() {
        // Session/close only when THIS connection advertised
        // it and a session id exists; otherwise terminate with a visible skip
        // notice — never a silent no-op, never inferred from a sibling.
        await flush();
        if (!owner.connection || owner.sessionId === undefined) return;
        if (owner.capabilities?.sessionClose !== true) {
          deps.log.debug(`${tag} chatAggregate: session/close not advertised — terminating process without close`);
          return;
        }
        let timer: NodeJS.Timeout | undefined;
        sessionCloseSent.add(owner);
        try {
          await Promise.race([
            owner.connection.peer.closeSession(owner.sessionId),
            new Promise<void>((resolve) => {
              timer = setTimeout(() => {
                chatDebug(deps, owner.identity, "session/close not answered within 5000ms, terminating process");
                resolve();
              }, 5000);
            }),
          ]);
        } catch (error) {
          // A -32002 on session/close never reaches this
          // catch — the SDK client resolves it as success itself
          // (jsonrpc.js treatSessionNotFoundAsSuccess), so an error here is
          // always a real close failure.
          throw error; // ownedRetirement keeps its real-failure log
        } finally {
          if (timer !== undefined) clearTimeout(timer);
        }
      },
      closeTransport() {
        try { owner.connection?.close(); } catch { /* already closed */ }
      },
      // A failed kill must never reject the closing promise — close
      // always settles so the UI can complete its survivor-focus transition.
      kill: () => owner.process?.kill() ?? Promise.resolve(),
      ...(owner.process !== undefined ? { exited: owner.process.exited } : {}),
      track: (c) => {
        retirements.add(c);
        void c.then(() => retirements.delete(c), () => retirements.delete(c));
      },
      log: prefixLog(deps.log, `${tag} chatAggregate`),
    });
    const retiredLine = (outcome: string) => () =>
      chatDebug(deps, owner.identity, `generation retired (reason=${reason}, ${outcome}) in ${chatNow(deps) - retireStartedAt}ms`);
    void completion.then(retiredLine("ok"), retiredLine("failed"));
    return completion;
  }

  /**
   * V8: retire one negotiation attempt's process and transport without
   * revoking the chat generation. The attempt never reached a session, so no
   * close RPC runs; the OS tree kill stays the same owned-retirement path.
   */
  function retirePendingAttempt(
    owner: GenerationOwner,
    process: SpawnedAgent,
    connection: ChatConnection,
  ): Promise<void> {
    if (owner.process === process) owner.process = undefined;
    if (owner.connection === connection) owner.connection = undefined;
    return retireOwned("interactive-close", {
      publish: () => {},
      revoke: () => {},
      abort: () => {},
      optionalClose: async () => {},
      closeTransport() {
        try { connection.close(); } catch { /* already closed */ }
      },
      kill: () => process.kill(),
      exited: process.exited,
      track: (completion) => {
        retirements.add(completion);
        void completion.then(() => retirements.delete(completion), () => retirements.delete(completion));
      },
      log: prefixLog(deps.log, "chatAggregate"),
    });
  }

  return {
    retire,
    retirePendingAttempt,
    settled: () => [...retirements],
    closeSent: (owner) => sessionCloseSent.has(owner),
  };
}
