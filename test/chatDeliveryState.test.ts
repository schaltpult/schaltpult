// 8A (M-1): direct transition tests for the pure delivery state machine.
// The illegal combinations from the old six variables are compile errors, not
// runtime states; the @ts-expect-error cases below are the proof.

import assert from "node:assert/strict";
import {
  beginDelivery,
  clearCancelFor,
  clearDeliveryCancel,
  clearDeferredRestore,
  clearHandoff,
  deferredRestoreOf,
  deliveryCancelOf,
  deliveryRowOf,
  idleDelivery,
  markCancelledRestored,
  markDeliverySent,
  promptSent,
  resetDeliveryRestore,
  restoredFlagOf,
  type ChatDeliveryState,
  type DeliveryCancelHandle,
  type DeliveryRestore,
} from "../src/chat/chatDeliveryState.js";
import type { QueuedPromptItem } from "../src/chat/promptQueue.js";

function item(id: string, actionId?: string): QueuedPromptItem {
  return { id, ...(actionId !== undefined ? { actionId } : {}), text: `text-${id}`, attachments: [] };
}

function cancelHandle(id: string): DeliveryCancelHandle & { calls: number } {
  const handle = {
    id,
    calls: 0,
    cancel() {
      handle.calls += 1;
    },
  };
  return handle;
}

function assertIdle(state: ChatDeliveryState): void {
  assert.equal(state.phase, "idle");
  assert.equal(deliveryRowOf(state), undefined);
  assert.equal(deliveryCancelOf(state), undefined);
}

describe("chatDeliveryState (8A)", () => {
  it("starts idle with a fresh restore ledger", () => {
    const state = idleDelivery();
    assertIdle(state);
    assert.equal(restoredFlagOf(state), false);
    assert.equal(deferredRestoreOf(state), undefined);
  });

  it("beginDelivery projects v2 every delivery and v1 only owner-carrying items", () => {
    const ownerless = item("q1");
    const owned = item("q2", "action-2");
    const fresh = idleDelivery();

    const v2 = beginDelivery(fresh, ownerless, "v2");
    assert.equal(v2.phase, "handoff");
    assert.equal(deliveryRowOf(v2)?.item, ownerless);
    assert.equal(deliveryRowOf(v2)?.state, "delivering");

    assert.equal(beginDelivery(fresh, ownerless, "v1"), fresh, "v1 ownerless has no handoff row");
    const v1 = beginDelivery(fresh, owned, "v1");
    assert.equal(v1.phase, "handoff");
    assert.equal(deliveryRowOf(v1)?.state, "delivering");

    const v2Owned = beginDelivery(fresh, owned, "v2");
    assert.equal(v2Owned.phase, "handoff");
    assert.equal(deliveryRowOf(v2Owned)?.state, "delivering");
  });

  it("beginDelivery carries the cancel handle and preserves the restore ledger", () => {
    const handle = cancelHandle("q1");
    const restored = markCancelledRestored(idleDelivery());
    const state = beginDelivery(restored, item("q1"), "v2", handle);
    assert.equal(deliveryCancelOf(state), handle);
    assert.equal(restoredFlagOf(state), true);
    assert.equal(deliveryRowOf(state)?.state, "delivering");
  });

  it("markDeliverySent only moves a matching v2 delivering row", () => {
    const target = item("q1");
    const other = item("q2");
    const delivering = beginDelivery(idleDelivery(), target, "v2");

    const sent = markDeliverySent(delivering, target);
    assert.equal(sent.phase, "handoff");
    assert.equal(deliveryRowOf(sent)?.state, "sent");
    assert.equal(markDeliverySent(sent, target), sent, "already sent is a no-op");
    assert.equal(markDeliverySent(delivering, other), delivering, "another item is a no-op");
    const v1Owned = beginDelivery(idleDelivery(), item("q3", "action-3"), "v1");
    assert.equal(markDeliverySent(v1Owned, deliveryRowOf(v1Owned)!.item), v1Owned, "v1 never marks sent");
  });

  it("promptSent clears v1/unknown owners and keeps v2 handoffs", () => {
    const target = item("q1");
    const v1 = beginDelivery(idleDelivery(), target, "v1");
    const v2 = beginDelivery(idleDelivery(), target, "v2");

    const cleared = promptSent(v1, 1);
    assertIdle(cleared);
    assertIdle(promptSent(v1, undefined));
    assert.equal(promptSent(v2, 2), v2, "v2 keeps the row until insertion");
    assert.equal(promptSent(v2, 1).phase, "idle", "the live owner's protocol is authoritative");
    assert.equal(promptSent(cleared, 1), cleared);
  });

  it("clearHandoff only clears the matching item and preserves the restore ledger", () => {
    const target = item("q1");
    const other = item("q2");
    const state = beginDelivery(markCancelledRestored(idleDelivery()), target, "v2");
    assert.equal(clearHandoff(state, other), state);
    const cleared = clearHandoff(state, target);
    assertIdle(cleared);
    assert.equal(restoredFlagOf(cleared), true);
    const idle = idleDelivery();
    assert.equal(clearHandoff(idle, target), idle);
  });

  it("clears the cancel handle on Stop and only the matching attempt finally", () => {
    const handle = cancelHandle("q1");
    const state = beginDelivery(idleDelivery(), item("q1"), "v2", handle);
    const stopped = clearDeliveryCancel(state);
    assert.equal(deliveryCancelOf(stopped), undefined);
    assert.equal(deliveryRowOf(stopped)?.item.id, "q1", "the in-flight handoff stays");
    assert.equal(clearDeliveryCancel(stopped), stopped, "no handle is a no-op");

    const other = beginDelivery(idleDelivery(), item("q2"), "v2", cancelHandle("q2"));
    assert.equal(clearCancelFor(other, "q1"), other, "another id is a no-op");
    assert.equal(deliveryCancelOf(clearCancelFor(other, "q2")), undefined);
    assertIdle(clearDeliveryCancel(idleDelivery()));
    assertIdle(clearCancelFor(idleDelivery(), "q1"));
  });

  it("models the restore ledger as one exclusive value", () => {
    const pending = item("q-deferred", "action-d");
    const fresh = idleDelivery();
    assert.equal(deferredRestoreOf(fresh), undefined);
    assert.equal(restoredFlagOf(fresh), false);

    const deferred: ChatDeliveryState = {
      ...beginDelivery(fresh, item("in-flight"), "v2"),
      restore: { kind: "deferred", item: pending },
    };
    assert.equal(deferredRestoreOf(deferred), pending);
    assert.equal(restoredFlagOf(deferred), false);

    const restored = markCancelledRestored(deferred);
    assert.equal(restoredFlagOf(restored), true);
    assert.equal(deferredRestoreOf(restored), undefined, "restored drops the deferred item");

    const cleared = clearDeferredRestore(deferred);
    assert.equal(deferredRestoreOf(cleared), undefined);
    assert.equal(restoredFlagOf(cleared), false);
    assert.equal(clearDeferredRestore(restored), restored, "only a deferred ledger changes");

    const reset = resetDeliveryRestore(restored);
    assert.equal(restoredFlagOf(reset), false);
    assert.equal(deferredRestoreOf(reset), undefined);
    const withHandoff = beginDelivery(restored, item("q1"), "v2");
    assert.equal(restoredFlagOf(resetDeliveryRestore(withHandoff)), false);
    assert.equal(deliveryRowOf(resetDeliveryRestore(withHandoff))?.item.id, "q1", "the handoff survives the reset");
  });

  it("runs the full v2 handoff lifecycle back to idle", () => {
    const target = item("q1");
    const handle = cancelHandle("q1");
    let state = beginDelivery(idleDelivery(), target, "v2", handle);
    assert.equal(deliveryRowOf(state)?.state, "delivering");
    state = markDeliverySent(state, target);
    assert.equal(deliveryRowOf(state)?.state, "sent");
    assert.equal(deliveryCancelOf(state), handle);
    state = clearCancelFor(state, target.id);
    assert.equal(deliveryCancelOf(state), undefined);
    state = clearHandoff(state, target);
    assertIdle(state);
    assert.equal(restoredFlagOf(state), false);
  });
});

// Compile-time proof that the old illegal combinations no longer type-check.
// Each block is type-only; the function is never called.
function illegalCombinations(): void {
  const target = item("q1");
  // @ts-expect-error — "sent" is a wire variant, never a standalone phase.
  const sentWithoutDelivery: ChatDeliveryState = { phase: "sent", item: target, restore: { kind: "fresh" } };
  // @ts-expect-error — a cancel handle cannot exist without a handoff item.
  const cancelWithoutDelivery: ChatDeliveryState = { phase: "idle", restore: { kind: "fresh" }, cancel: cancelHandle("q1") };
  // @ts-expect-error — a handoff must carry its item.
  const handoffWithoutItem: ChatDeliveryState = { phase: "handoff", wire: "v2-delivering", restore: { kind: "fresh" } };
  // @ts-expect-error — an idle state cannot carry a handoff item.
  const idleWithItem: ChatDeliveryState = { phase: "idle", restore: { kind: "fresh" }, item: target };
  // @ts-expect-error — "restored" and "deferred" are exclusive ledger variants.
  const bothLedgers: DeliveryRestore = { kind: "restored", item: target };
  // @ts-expect-error — a deferred restore must name its item.
  const deferredWithoutItem: DeliveryRestore = { kind: "deferred" };
  // @ts-expect-error — only a v2 handoff may project "sent".
  const heldWire: ChatDeliveryState = { phase: "handoff", item: target, wire: "sent", restore: { kind: "fresh" } };
  void sentWithoutDelivery;
  void cancelWithoutDelivery;
  void handoffWithoutItem;
  void idleWithItem;
  void bothLedgers;
  void deferredWithoutItem;
  void heldWire;
}
void illegalCombinations;
