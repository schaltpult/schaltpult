// Extracted from ./chatDeliveryState.test.ts by scripts/extract-r-tests.mjs — R-bucket tests only.
// Review, then: node scripts/test-tiers.mjs archive --bucket R
// 8A (M-1): direct transition tests for the pure delivery state machine.
// The illegal combinations from the old six variables are compile errors, not
// runtime states; the @ts-expect-error cases below are the proof.

import assert from "node:assert/strict";
import { deferDeliveryRestore, deferredRestoreOf, idleDelivery, restoredFlagOf, stopDeliveryRestore, type ChatDeliveryState, type DeliveryCancelHandle, type DeliveryRestore } from "../src/chat/chatDeliveryState.js";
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

describe("chatDeliveryState (8A)", () => {

  it("keeps the stale idle-deferred ledger exactly as the old booleans did", () => {
    const stale = item("stale");
    const deferred = deferDeliveryRestore(idleDelivery(), stale);
    const withOwnerless = stopDeliveryRestore(deferred, [item("q1")]);
    assert.equal(restoredFlagOf(withOwnerless.state), true, "an ownerless item flips the latch");
    assert.equal(deferredRestoreOf(withOwnerless.state), undefined);

    const withOwnedOnly = stopDeliveryRestore(deferred, [item("o", "action-o")]);
    assert.equal(restoredFlagOf(withOwnedOnly.state), false);
    assert.equal(deferredRestoreOf(withOwnedOnly.state), stale, "the old code left the deferred item untouched");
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
