// N-6: the health and stall messaging out of createChatAggregate. One factory
// owns the watchdog and everything that follows its health: the readable
// health, the user's dismissal of a stall episode, the sticky "stalled" bar
// message, and the two other sticky bar messages that live for as long as a
// condition lasts (the crash message and the recovery card's headline). The
// aggregate supplies the live turn identity, the binding and the running agent
// definition through the typed ctx. Moved bodies are the pre-extraction text;
// only closure access became module state or `ctx.*`. No module-scope mutable
// state anywhere in this family.

import type { AgentDefinition } from "../connection/spawnTypes.js";
import type { SessionBinding } from "../connection/sessionBinding.js";
import type { TurnHealth, TurnWatchdog } from "../host/turnWatchdog.js";
import { recoveryKindOf } from "../host/recoveryProjection.js";
import { CARD_STALLED, recoveryCardKey, stalledKey, syncRecoveryMessage } from "../messages/cardMessages.js";
import { chatScope } from "./agentMessages.js";
import type { ChatAggregateDeps } from "./chatTypes.js";
import type { TurnIdentity } from "../domain/turn.js";

/** Every aggregate fact the moved bodies read. */
export type ChatHealthCtx = {
  readonly chatId: string;
  readonly cwd: string;
  readonly deps: ChatAggregateDeps;
  /** The live turn's identity (absent while no live generation owns a turn). */
  liveTurnIdentity(): TurnIdentity;
  isDisposed(): boolean;
  binding(): SessionBinding;
  /** The agent definition the CURRENT process launched with. */
  agentDefinition(): AgentDefinition;
};

export type ChatHealth = {
  /** The turn watchdog of this chat, or null when the host composes none. */
  readonly watchdog: TurnWatchdog | null;
  turnHealth(): TurnHealth;
  healthDismissed(): boolean;
  /** The only dismissal authority. A stale or healthy target is a
   * silent no-op; the fact is idempotent. */
  dismissHealth(expected?: { generation: number; turnToken: number }): "dismissed" | "no-stall" | "stale";
  /** The stall episode ends (settle, new turn, retirement, close): the readable
   * health drops to healthy and a dismissal ends with it. */
  endStallEpisode(): void;
  raiseCrashMessage(rowId: string, stderr: string): void;
  clearCrashMessage(): void;
  clearRecoveryCardMessage(): void;
  syncRecoveryCardMessage(): void;
};

export function createChatHealth(ctx: ChatHealthCtx): ChatHealth {
  const { chatId, deps } = ctx;
  let watchdogHealth: TurnHealth = { state: "healthy" };
  /** The user dismissed this chat's current stall episode. */
  let healthDismissed = false;
  // The stalled warning's sticky bar message (4D). One stall of one turn is one
  // episode, numbered from the clock when the stall begins (and always above the
  // previous one), so a dismissal saved by an earlier run can never hide a later
  // stall (turn tokens restart at 1 with every process).
  let stallEpisode: number | undefined;
  let lastStallEpisode = 0;
  function withdrawStalledMessage(): void {
    if (stallEpisode === undefined) return;
    stallEpisode = undefined;
    deps.messages?.clear(stalledKey(chatId));
  }
  function syncStalledMessage(): void {
    const port = deps.messages;
    if (port === undefined || watchdogHealth.state !== "possibly-stalled" || healthDismissed) return;
    const first = stallEpisode === undefined;
    if (stallEpisode === undefined) stallEpisode = lastStallEpisode = Math.max(Date.now(), lastStallEpisode + 1);
    // A refreshed count replaces the sentence in place without a new announcement.
    port.raise("turn.stalled", chatScope(chatId), {
      secondsSinceProgress: watchdogHealth.secondsSinceProgress,
      thresholdSeconds: watchdogHealth.thresholdSeconds,
    }, {
      key: stalledKey(chatId),
      episode: stallEpisode,
      anchor: { kind: "card", cardId: CARD_STALLED },
      idempotent: true,
      silent: !first,
      // The bar's ✕ marks the same episode dismissed as the card's × does.
      onDismiss: () => { dismissHealth(); },
    });
  }
  function clearHealthDismissal(): void {
    withdrawStalledMessage(); // every end of an episode lands here
    if (!healthDismissed) return;
    healthDismissed = false;
    deps.onHealthDismissal?.(false);
  }
  const watchdog = deps.createWatchdog?.({
    onHealthChange: (health) => {
      // The new health must be readable by a dismissal projection before the
      // cleared fact is announced.
      watchdogHealth = health;
      // The aggregate clears first so projections see the cleared fact before
      // the healthy frame that ends the episode.
      if (health.state === "healthy") clearHealthDismissal();
      else syncStalledMessage();
      deps.onTurnHealth?.(health);
    },
  }) ?? null;
  /** The only dismissal authority. A stale or healthy target is a
   * silent no-op; the fact is idempotent. */
  function dismissHealth(expected?: { generation: number; turnToken: number }): "dismissed" | "no-stall" | "stale" {
    if (watchdogHealth.state !== "possibly-stalled") return "no-stall";
    const identity = ctx.liveTurnIdentity();
    if (identity.status !== "active") return "stale";
    if (expected !== undefined
      && (expected.generation !== identity.generation || expected.turnToken !== identity.turnToken)) {
      return "stale";
    }
    if (healthDismissed) return "dismissed";
    healthDismissed = true;
    deps.onHealthDismissal?.(true);
    // The bar's message goes with the card: save the episode as dismissed (or at least withdraw it).
    if (stallEpisode !== undefined) {
      const port = deps.messages;
      if (port?.dismiss?.(stalledKey(chatId), stallEpisode) !== true) port?.clear(stalledKey(chatId));
    }
    return "dismissed";
  }
  function endStallEpisode(): void {
    watchdogHealth = { state: "healthy" };
    clearHealthDismissal();
  }
  /** The sticky recovery message of a crash; withdrawn when the chat reconnects or closes. */
  let crashMessageKey: string | undefined;
  function raiseCrashMessage(rowId: string, stderr: string): void {
    const port = deps.messages;
    if (port === undefined) return;
    const detail = stderr === "" ? undefined : stderr;
    const diagnosticRef = detail === undefined ? undefined : port.diagnose?.("agent.crashed", detail, chatId);
    const key = `agent.crashed:${chatId}`;
    port.raise("agent.crashed", chatScope(chatId), undefined, {
      key,
      anchor: { kind: "timeline", rowId },
      ...(detail !== undefined ? { detail } : {}),
      ...(diagnosticRef !== undefined ? { diagnosticRef } : {}),
    });
    crashMessageKey = key;
  }
  function clearCrashMessage(): void {
    if (crashMessageKey === undefined) return;
    const key = crashMessageKey;
    crashMessageKey = undefined;
    deps.messages?.clear(key);
  }
  /** The recovery card's headline as a sticky bar message while the binding needs recovery (4D). */
  let recoveryMessageUp = false;
  function clearRecoveryCardMessage(): void {
    if (!recoveryMessageUp) return;
    recoveryMessageUp = false;
    deps.messages?.clear(recoveryCardKey(chatId));
  }
  function syncRecoveryCardMessage(): void {
    const port = deps.messages;
    if (port === undefined || ctx.isDisposed()) return;
    const kind = recoveryKindOf(ctx.binding());
    if (kind === "none") {
      clearRecoveryCardMessage();
      return;
    }
    recoveryMessageUp = true;
    syncRecoveryMessage(port, chatId, {
      kind,
      agent: ctx.agentDefinition().displayName || deps.agentName || "",
      cwd: ctx.cwd,
    });
  }
  return {
    watchdog,
    turnHealth: () => watchdogHealth,
    healthDismissed: () => healthDismissed,
    dismissHealth,
    endStallEpisode,
    raiseCrashMessage,
    clearCrashMessage,
    clearRecoveryCardMessage,
    syncRecoveryCardMessage,
  };
}
