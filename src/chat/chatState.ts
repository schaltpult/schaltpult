// The one projection of the chat state both the publication seam and
// `ChatAggregate.state()` derive from. Pure: type-only imports.

import type { LifecycleState } from "../connection/lifecycle.js";
import type { SessionBinding } from "../connection/sessionBinding.js";
import type { TurnIdentity, TurnState } from "../domain/turn.js";
import type { AuthAccountView, BackgroundItemView, QuotaView } from "../wire/protocol.js";

export type ChatStateProjectionInput = {
  lifecycle: LifecycleState;
  turn: TurnState;
  binding: SessionBinding;
  turnIdentity: TurnIdentity;
  /** v2: the latest reported background work; empty = none/not reported. */
  background: readonly BackgroundItemView[];
  /** Host fact: send-now is offered (live v2 connection and busy for send). */
  sendNowOffered: boolean;
  /** Host fact: the Send now control starts pressed (busy-send default). */
  sendNowDefault: boolean;
  /** Host fact: the whole chat can be forked now; undefined = never reported. */
  forkOffered?: boolean;
  /** Host fact: see `account()`. */
  account?: AuthAccountView | null;
  /** Host fact: the usage limits of the account. */
  quota?: QuotaView | null;
};

export type ChatStateProjection = {
  lifecycle: LifecycleState;
  turn: TurnState;
  binding: SessionBinding;
  turnIdentity: TurnIdentity;
  background: readonly BackgroundItemView[];
  sendNowOffered: boolean;
  sendNowDefault: boolean;
  forkOffered?: boolean;
  account?: AuthAccountView | null;
  quota?: QuotaView | null;
};

/** Fields both publications share, with undefined host facts omitted. */
export function chatStateProjection(input: ChatStateProjectionInput): ChatStateProjection {
  return {
    lifecycle: input.lifecycle,
    turn: input.turn,
    binding: input.binding,
    turnIdentity: input.turnIdentity,
    background: input.background,
    sendNowOffered: input.sendNowOffered,
    sendNowDefault: input.sendNowDefault,
    ...(input.forkOffered !== undefined ? { forkOffered: input.forkOffered } : {}),
    ...(input.account !== undefined ? { account: input.account } : {}),
    ...(input.quota !== undefined ? { quota: input.quota } : {}),
  };
}
