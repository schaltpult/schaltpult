// The delivery state cell: one reference-compared mutable value with a single
// change callback. Pure wiring around the delivery union's transitions.

import { idleDelivery, type ChatDeliveryState } from "./chatDeliveryState.js";

export type DeliveryCell = {
  get(): ChatDeliveryState;
  /** Apply `fn`; calls `onChange` only when the state reference changes. */
  transition(fn: (current: ChatDeliveryState) => ChatDeliveryState): boolean;
  /** Replace without notifying — for callers that emit their own notification. */
  set(next: ChatDeliveryState): void;
};

export function createDeliveryCell(onChange: () => void): DeliveryCell {
  let state: ChatDeliveryState = idleDelivery();
  return {
    get: () => state,
    transition(fn) {
      const next = fn(state);
      if (next === state) return false;
      state = next;
      onChange();
      return true;
    },
    set(next) {
      state = next;
    },
  };
}
