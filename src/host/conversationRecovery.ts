// Confirmed named-conversation
// recovery. A visible Restart action is reachable while a chat's turn is
// running or cancelling — including when cancellation NEVER settles — without
// a timer and without labeling silence as failure.
//
// Locked policy (phase 08 CONTEXT):
// - Confirmation is host-owned: the chat AND its immutable connection
//   generation are captured at request time and revalidated at confirm; a
//   stale confirmation can never kill a replacement generation.
// - Confirm retires only its captured generation and restores through the
//   REPLACEMENT connection's advertised load/resume (aggregate.reconnect);
//   it never waits on cancelTurn/prompt settlement. When restoration is not
//   advertised the binding names the explicit fresh-session choice — a new
//   session always requires an explicit user send, never automatic replay.
// - Rejecting/cancelling the confirmation has no effects.
//
// Pure host module: no vscode imports; the composition root injects ports.

import type { Log } from "../util/log.js";
import type { ChatAggregate } from "../chat/chatTypes.js";
import type { ChatRegistryEntry } from "../chat/chatRegistry.js";

export type RecoveryObservation = {
  agentName: string;
  cwd: string;
  /** Immutable connection-generation of the owning aggregate right now. */
  generation: number;
  /** Eligible recovery states: a live turn, running or awaiting a
   * cancellation that may never settle. Everything else is ineligible. */
  turn: "running" | "cancelRequested" | "other";
};

export type RecoveryPorts = {
  chatIds(): readonly string[];
  /** Read-only observation; undefined = not a live member. */
  observe(chatId: string): RecoveryObservation | undefined;
  /** Display title for confirmation copy — conversation identity only. */
  displayTitle(chatId: string): string;
  /** Retire the captured generation and restore via the replacement
   * connection's advertised load/resume. Must NOT wait for the cancelled
   * prompt; the existing 3s/5s teardown policy owns the process. */
  restart(chatId: string): Promise<void>;
  log: Log;
};

export type RestartOutcome = "started" | "stale";

/** Read-only observation of one live registry entry. Defensive: a chat without
 * an installed generation identity or state is not recoverable. */
export function observeRecoverableChat(entry: ChatRegistryEntry | undefined): RecoveryObservation | undefined {
  const chat = entry?.chat as Partial<ChatAggregate> | undefined;
  const identity = chat?.connectionIdentity !== undefined ? chat.connectionIdentity() : undefined;
  const state = chat?.state !== undefined ? chat.state() : undefined;
  if (entry === undefined || chat === undefined || identity === undefined || state === undefined) return undefined;
  const phase = state.turn.phase;
  return {
    agentName: entry.agentName,
    cwd: entry.cwd,
    generation: identity.generation,
    turn: phase === "running" || phase === "cancelRequested" ? phase : "other",
  };
}

export type ConversationRecovery = {
  /** Is an explicit Restart reachable for this chat right now? */
  restartOffered(chatId: string): boolean;
  /** Arm the host-owned confirmation lease (captures chat + generation). */
  requestRestart(chatId: string): "armed" | "ineligible";
  /** Consume the lease; revalidates liveness, generation and eligibility. */
  confirmRestart(chatId: string): Promise<RestartOutcome>;
  /** Disarm the lease — no effects of any kind. */
  cancelRestart(chatId: string): void;
  /** The armed lease (inspection for projections/validators). */
  pendingRestart(): { chatId: string; generation: number } | undefined;
  /** Every later call is inert. */
  dispose(): void;
};

export function createConversationRecovery(ports: RecoveryPorts): ConversationRecovery {
  let lease: { chatId: string; generation: number } | undefined;
  let disposed = false;

  const eligible = (chatId: string): RecoveryObservation | undefined => {
    if (disposed) return undefined;
    const obs = ports.observe(chatId);
    if (obs === undefined) return undefined;
    if (obs.turn !== "running" && obs.turn !== "cancelRequested") return undefined;
    return obs;
  };

  return {
    restartOffered(chatId) {
      return eligible(chatId) !== undefined;
    },
    requestRestart(chatId) {
      const obs = eligible(chatId);
      if (obs === undefined) {
        // Arming is refused for idle/unknown chats; a prior foreign lease is
        // NOT cleared by a refused request.
        return "ineligible";
      }
      lease = { chatId, generation: obs.generation };
      ports.log.debug(`recovery: restart confirmation armed for ${chatId} (generation ${obs.generation})`);
      return "armed";
    },
    async confirmRestart(chatId) {
      const armed = lease;
      if (disposed || armed === undefined || armed.chatId !== chatId) return "stale";
      lease = undefined; // consumed exactly once, before any await
      const obs = ports.observe(chatId);
      if (obs === undefined || obs.generation !== armed.generation) {
        ports.log.warn(`recovery: stale restart confirmation for ${chatId} — the captured generation is gone`);
        return "stale";
      }
      if (obs.turn !== "running" && obs.turn !== "cancelRequested") {
        ports.log.warn(`recovery: restart confirmation for ${chatId} is no longer eligible`);
        return "stale";
      }
      try {
        await ports.restart(chatId);
      } catch (error) {
        // The retirement itself failed — surfaced honestly, never retried
        // automatically and never a prompt replay.
        ports.log.error(`recovery: restart failed for ${chatId}: ${String(error)}`);
        return "stale";
      }
      ports.log.info(`recovery: restart confirmed for ${chatId} (generation ${armed.generation} retired)`);
      return "started";
    },
    cancelRestart(chatId) {
      if (lease !== undefined && lease.chatId === chatId) {
        lease = undefined; // rejecting has no effects beyond disarming
        ports.log.debug(`recovery: restart confirmation dismissed for ${chatId}`);
      }
    },
    pendingRestart() {
      return lease === undefined ? undefined : { ...lease };
    },
    dispose() {
      disposed = true;
      lease = undefined;
    },
  };
}
