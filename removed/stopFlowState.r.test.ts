// Extracted from ./stopFlowState.test.ts by scripts/extract-r-tests.mjs — R-bucket tests only.
// Review, then: node scripts/test-tiers.mjs archive --bucket R
// 8B (M-4): direct transition tests for the pure stop-flow state machine.
// The old three variables allowed combinations that the union type now
// rejects; the @ts-expect-error block is the compile-time proof.

import assert from "node:assert/strict";
import { beginStop, cancelStopConfirmation, confirmStop, finishStop, isStopIdle, noStopFlow, pendingStopChatIdOf, stopNeedsConfirmation, stopOrderOf, type StopFlow } from "../src/server/stopFlowState.js";

const order = ["chat-a", "chat-b", "chat-c"] as const;

describe("stopFlowState (8B)", () => {

  it("keeps the documented dead inputs total without changing the successor", () => {
    // A decision outcome is synchronous: it is produced by the stop that just
    // captured an order, so these two inputs never occur in production. The
    // empty order names the same absent successor the old undefined did.
    assert.deepEqual(stopNeedsConfirmation(noStopFlow(), "chat-a"), { phase: "confirming", chatId: "chat-a", order: [] });
    assert.deepEqual(
      stopNeedsConfirmation({ phase: "stopping", chatId: "chat-a", order: undefined }, "chat-a"),
      { phase: "confirming", chatId: "chat-a", order: [] },
    );
  });

  it("runs the old cross-tab sequence through the union", () => {
    // chat/stop A -> decision; close-stop A; second stop B while A confirms.
    let flow = beginStop(noStopFlow(), "chat-a", ["chat-a", "chat-b"]);
    flow = stopNeedsConfirmation(flow, "chat-a");
    assert.equal(pendingStopChatIdOf(flow), "chat-a");
    flow = beginStop(flow, "chat-b", ["chat-a", "chat-b"]);
    assert.deepEqual(flow, { phase: "confirming-and-stopping", confirmingChatId: "chat-a", stoppingChatId: "chat-b", order: ["chat-a", "chat-b"] });
    // The B stop answers "decision" for B: the pending confirmation moves to B.
    flow = stopNeedsConfirmation(flow, "chat-b");
    assert.deepEqual(flow, { phase: "confirming", chatId: "chat-b", order: ["chat-a", "chat-b"] });
    // Keep withdraws B; the next stop captures a fresh order.
    flow = cancelStopConfirmation(flow);
    assert.equal(flow.phase, "none");
    flow = beginStop(flow, "chat-b", ["chat-b", "chat-a"]);
    flow = confirmStop(flow, "chat-b", ["chat-b", "chat-a"]);
    assert.deepEqual(flow, { phase: "stopping", chatId: "chat-b", order: ["chat-b", "chat-a"] });
    // A cancel while closing keeps the stopping chat and drops only the order.
    flow = cancelStopConfirmation(flow);
    assert.deepEqual(flow, { phase: "stopping", chatId: "chat-b", order: undefined });
    assert.equal(stopOrderOf(flow), undefined);
    flow = finishStop();
    assert.equal(isStopIdle(flow), true);
  });
});

// Compile-time proof that the old variable combinations the union deliberately
// removes no longer type-check. Each binding is type-only; nothing runs.
function illegalCombinations(): void {
  // @ts-expect-error — "none" carries no order (the old P=u,S=u,O set state).
  const noneWithOrder: StopFlow = { phase: "none", order: [] };
  // @ts-expect-error — "none" carries no chat or stopping chat.
  const noneWithChat: StopFlow = { phase: "none", chatId: "chat-a" };
  // @ts-expect-error — a confirmation must name its chat.
  const confirmingWithoutChat: StopFlow = { phase: "confirming", order: [] };
  // @ts-expect-error — a decision always captured an order; it cannot be cleared.
  const confirmingWithoutOrder: StopFlow = { phase: "confirming", chatId: "chat-a" };
  // @ts-expect-error — undefined order is only a stopping-without-order state.
  const confirmingClearedOrder: StopFlow = { phase: "confirming", chatId: "chat-a", order: undefined };
  // @ts-expect-error — stopping always names the chat it retires.
  const stoppingWithoutChat: StopFlow = { phase: "stopping", order: [] };
  // @ts-expect-error — a confirmation and an in-flight stop are one phase, so
  // the old single-chat plus order shape cannot be built silently.
  const confirmingWithStoppingField: StopFlow = { phase: "confirming", chatId: "chat-a", order: [], stoppingChatId: "chat-b" };
  // @ts-expect-error — the combined phase names both chats.
  const bothWithoutStopping: StopFlow = { phase: "confirming-and-stopping", confirmingChatId: "chat-a", order: [] };
  // @ts-expect-error — the combined phase cannot have a cleared order.
  const bothWithClearedOrder: StopFlow = { phase: "confirming-and-stopping", confirmingChatId: "chat-a", stoppingChatId: "chat-b", order: undefined };
  // @ts-expect-error — the old single chatId field cannot alias both identities.
  const bothWithOneChat: StopFlow = { phase: "confirming-and-stopping", chatId: "chat-a", order: [] };
  // @ts-expect-error — a stopping state cannot also carry a confirming chat.
  const stoppingWithConfirming: StopFlow = { phase: "stopping", chatId: "chat-a", order: [], confirmingChatId: "chat-b" };
  void noneWithOrder;
  void noneWithChat;
  void confirmingWithoutChat;
  void confirmingWithoutOrder;
  void confirmingClearedOrder;
  void stoppingWithoutChat;
  void confirmingWithStoppingField;
  void bothWithoutStopping;
  void bothWithClearedOrder;
  void bothWithOneChat;
  void stoppingWithConfirming;
}
void illegalCombinations;
