// 8A: the prompt-delivery lifecycle as a pure discriminated union.
// No I/O, timers or callbacks run here — every transition returns the next
// state (or the same reference when the event does not apply). The aggregate
// keeps the side effects: sends, notices, queue mutations and callbacks.
//
// Presentation phases and v1/v2 differences are variants, so a `sent` row
// without an item or a cancel handle without a delivery cannot be built.
// The v2 held-batch draft-restore ledger is a nested union: `restored` (the
// one-draft-per-batch latch) and `deferred` (a Stop waits to learn whether
// the in-flight prompt was inserted) are mutually exclusive.

import type { QueuedPromptItem } from "./promptQueue.js";

/** The in-flight delivery's held-prompt cancel handle. The aggregate owns the
 * AbortController; the state only carries the handle while a handoff exists. */
export type DeliveryCancelHandle = { readonly id: string; cancel(): void };

export type DeliveryProtocolVersion = 1 | 2;

/** Projection variant of the one handoff row. v1 clears it at promptSent;
 * v2 keeps it through insertion, first "delivering" then "sent". */
export type DeliveryWire = "v1-handoff" | "v2-delivering" | "v2-sent";

/** v2 (V9 D6b): the held-batch draft restore ledger. */
export type DeliveryRestore =
  /** No draft restored yet and no deferred restore pending. */
  | { readonly kind: "fresh" }
  /** The batch already restored exactly one draft. */
  | { readonly kind: "restored" }
  /** A Stop cancelled the queue while an ownerless prompt was in flight; the
   * item is restored only if that prompt turns out to have been inserted. */
  | { readonly kind: "deferred"; readonly item: QueuedPromptItem };

export type ChatDeliveryState =
  | { readonly phase: "idle"; readonly restore: DeliveryRestore }
  | {
      readonly phase: "handoff";
      readonly item: QueuedPromptItem;
      readonly wire: DeliveryWire;
      readonly cancel?: DeliveryCancelHandle;
      readonly restore: DeliveryRestore;
    };

export type DeliveryRow = {
  readonly item: QueuedPromptItem;
  readonly state: "delivering" | "sent";
};

export function idleDelivery(): ChatDeliveryState {
  return { phase: "idle", restore: { kind: "fresh" } };
}

export function deliveryRowOf(state: ChatDeliveryState): DeliveryRow | undefined {
  if (state.phase !== "handoff") return undefined;
  return { item: state.item, state: state.wire === "v2-sent" ? "sent" : "delivering" };
}

export function deliveryCancelOf(state: ChatDeliveryState): DeliveryCancelHandle | undefined {
  return state.phase === "handoff" ? state.cancel : undefined;
}

/** The old `v2CancelledRestored` latch. */
export function restoredFlagOf(state: ChatDeliveryState): boolean {
  return state.restore.kind === "restored";
}

export function deferredRestoreOf(state: ChatDeliveryState): QueuedPromptItem | undefined {
  return state.restore.kind === "deferred" ? state.restore.item : undefined;
}

/** v1 only projects a handoff for an owner-carrying item; v2 projects every
 * delivery until insertion. */
export function beginDelivery(
  state: ChatDeliveryState,
  item: QueuedPromptItem,
  version: "v1" | "v2",
  cancel?: DeliveryCancelHandle,
): ChatDeliveryState {
  if (version === "v1" && item.actionId === undefined) return state;
  return {
    phase: "handoff",
    item,
    wire: version === "v1" ? "v1-handoff" : "v2-delivering",
    ...(cancel !== undefined ? { cancel } : {}),
    restore: state.restore,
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
  return { phase: "idle", restore: state.restore };
}

/** v1 clears the handoff when its prompt is on the wire; v2 keeps it until
 * insertion. The protocol is read from the owning generation at event time. */
export function promptSent(state: ChatDeliveryState, version: DeliveryProtocolVersion | undefined): ChatDeliveryState {
  if (state.phase !== "handoff" || version === 2) return state;
  return { phase: "idle", restore: state.restore };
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
  return withRestore(state, { kind: "restored" });
}

/** The deferred item was either restored or discarded. */
export function clearDeferredRestore(state: ChatDeliveryState): ChatDeliveryState {
  return state.restore.kind === "deferred" ? withRestore(state, { kind: "fresh" }) : state;
}

/** A fresh submission starts a new held batch. */
export function resetDeliveryRestore(state: ChatDeliveryState): ChatDeliveryState {
  return withRestore(state, { kind: "fresh" });
}

function withRestore(state: ChatDeliveryState, restore: DeliveryRestore): ChatDeliveryState {
  return { ...state, restore };
}
