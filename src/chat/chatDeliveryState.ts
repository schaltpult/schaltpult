// 8A: the prompt-delivery lifecycle as a pure discriminated union.
// No I/O, timers or callbacks run here — every transition returns the next
// state (or the same reference when the event does not apply). The aggregate
// keeps the side effects: sends, notices, queue mutations and callbacks.
//
// Presentation phases and v1/v2 differences are variants, so a `sent` row
// without an item or a cancel handle without a delivery cannot be built.

import type { QueuedPromptItem } from "./promptQueue.js";

/** The in-flight delivery's held-prompt cancel handle. The aggregate owns the
 * AbortController; the state only carries the handle while a handoff exists. */
export type DeliveryCancelHandle = { readonly id: string; cancel(): void };

export type DeliveryProtocolVersion = 1 | 2;

/** Projection variant of the one handoff row. v1 clears it at promptSent;
 * v2 keeps it through insertion, first "delivering" then "sent". */
export type DeliveryWire = "v1-handoff" | "v2-delivering" | "v2-sent";

/** `restored`: this batch of held v2 prompts already gave one draft back. */
export type ChatDeliveryState =
  | { readonly phase: "idle"; readonly restored: boolean }
  | {
      readonly phase: "handoff";
      readonly item: QueuedPromptItem;
      readonly wire: DeliveryWire;
      readonly cancel?: DeliveryCancelHandle;
      readonly restored: boolean;
    };

export type DeliveryRow = {
  readonly item: QueuedPromptItem;
  readonly state: "delivering" | "sent";
};

export function idleDelivery(): ChatDeliveryState {
  return { phase: "idle", restored: false };
}

export function deliveryRowOf(state: ChatDeliveryState): DeliveryRow | undefined {
  if (state.phase !== "handoff") return undefined;
  return { item: state.item, state: state.wire === "v2-sent" ? "sent" : "delivering" };
}

export function deliveryCancelOf(state: ChatDeliveryState): DeliveryCancelHandle | undefined {
  return state.phase === "handoff" ? state.cancel : undefined;
}

/** v1 only projects a handoff for an item with an owner; v2 projects every
 * delivery until insertion. */
export function beginDelivery(
  state: ChatDeliveryState,
  item: QueuedPromptItem,
  version: "v1" | "v2",
  cancel?: DeliveryCancelHandle,
): ChatDeliveryState {
  if (version === "v1" && item.owner === undefined) return state;
  return {
    phase: "handoff",
    item,
    wire: version === "v1" ? "v1-handoff" : "v2-delivering",
    ...(cancel !== undefined ? { cancel } : {}),
    restored: state.restored,
  };
}

/** v2 `onSent`: the row is on the wire, waiting for insertion. */
export function markDeliverySent(state: ChatDeliveryState, item: QueuedPromptItem): ChatDeliveryState {
  if (state.phase !== "handoff" || state.item !== item || state.wire !== "v2-delivering") return state;
  return { ...state, wire: "v2-sent" };
}

/** The delivery of `item` left the handoff phase (settled, held or failed). */
export function clearHandoff(state: ChatDeliveryState, item: QueuedPromptItem): ChatDeliveryState {
  if (state.phase !== "handoff" || state.item !== item) return state;
  return { phase: "idle", restored: state.restored };
}

/** v1 clears the handoff when its prompt is on the wire; v2 keeps it until
 * insertion. The protocol is read from the owning generation at event time. */
export function promptSent(state: ChatDeliveryState, version: DeliveryProtocolVersion | undefined): ChatDeliveryState {
  if (state.phase !== "handoff" || version === 2) return state;
  return { phase: "idle", restored: state.restored };
}

/** Stop cancels the cancel handle but keeps the in-flight handoff. */
export function clearDeliveryCancel(state: ChatDeliveryState): ChatDeliveryState {
  if (state.phase !== "handoff" || state.cancel === undefined) return state;
  const { cancel: _cancel, ...rest } = state;
  return rest;
}

/** The attempt's `finally`: clear only this delivery's cancel handle. */
export function clearCancelFor(state: ChatDeliveryState, itemId: string): ChatDeliveryState {
  return state.phase === "handoff" && state.cancel?.id === itemId
    ? clearDeliveryCancel(state)
    : state;
}

/** A v2 ownerless cancellation restored the batch's single draft. */
export function markCancelledRestored(state: ChatDeliveryState): ChatDeliveryState {
  return { ...state, restored: true };
}

/** A fresh submission starts a new held batch. */
export function resetDeliveryRestore(state: ChatDeliveryState): ChatDeliveryState {
  return state.restored ? { ...state, restored: false } : state;
}
