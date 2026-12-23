// 8B (M-4): direct transition tests for the pure stop-flow state machine.
// The old three variables allowed combinations that the union type now
// rejects; the @ts-expect-error block is the compile-time proof.

import assert from "node:assert/strict";
import {
  beginStop,
  cancelStopConfirmation,
  confirmStop,
  finishStop,
  isStopIdle,
  isStoppingChat,
  noStopFlow,
  pendingStopChatIdOf,
  stopNeedsConfirmation,
  stopOrderOf,
  stoppingChatIdOf,
  type StopFlow,
} from "../src/server/stopFlowState.js";

const order = ["chat-a", "chat-b", "chat-c"] as const;

function confirm(chatId: string): StopFlow {
  return { phase: "confirming", chatId, order: [...order] };
}

function stopping(chatId: string, captured: readonly string[] | undefined = order): StopFlow {
  return { phase: "stopping", chatId, order: captured };
}

function both(confirmingChatId: string, stoppingChatId: string): StopFlow {
  return { phase: "confirming-and-stopping", confirmingChatId, stoppingChatId, order: [...order] };
}

describe("stopFlowState (8B)", () => {
  it("starts with no stop work", () => {
    const flow = noStopFlow();
    assert.equal(flow.phase, "none");
    assert.equal(pendingStopChatIdOf(flow), undefined);
    assert.equal(stoppingChatIdOf(flow), undefined);
    assert.equal(stopOrderOf(flow), undefined);
    assert.equal(isStopIdle(flow), true);
    assert.equal(isStoppingChat(flow, "chat-a"), false);
  });

  it("beginStop enters stopping from none and replaces a previous stopping chat", () => {
    const first = beginStop(noStopFlow(), "chat-a", order);
    assert.deepEqual(first, { phase: "stopping", chatId: "chat-a", order });
    assert.equal(isStoppingChat(first, "chat-a"), true);
    assert.equal(isStoppingChat(first, "chat-b"), false);
    assert.equal(pendingStopChatIdOf(first), undefined);

    const second = beginStop(first, "chat-b", ["chat-b", "chat-a"]);
    assert.deepEqual(second, { phase: "stopping", chatId: "chat-b", order: ["chat-b", "chat-a"] });
  });

  it("beginStop while a decision pends keeps both chats, same or different", () => {
    const pending = confirm("chat-a");
    const same = beginStop(pending, "chat-a", order);
    assert.deepEqual(same, { phase: "confirming-and-stopping", confirmingChatId: "chat-a", stoppingChatId: "chat-a", order });
    assert.equal(pendingStopChatIdOf(same), "chat-a");
    assert.equal(stoppingChatIdOf(same), "chat-a");
    assert.equal(isStopIdle(same), false);

    const different = beginStop(pending, "chat-b", ["chat-b", "chat-a"]);
    assert.deepEqual(different, { phase: "confirming-and-stopping", confirmingChatId: "chat-a", stoppingChatId: "chat-b", order: ["chat-b", "chat-a"] });
    assert.equal(pendingStopChatIdOf(different), "chat-a");
    assert.equal(stoppingChatIdOf(different), "chat-b");

    const reStopped = beginStop(different, "chat-c", ["chat-c"]);
    assert.equal(reStopped.phase, "confirming-and-stopping");
    assert.equal(pendingStopChatIdOf(reStopped), "chat-a", "the pending confirmation survives");
    assert.equal(stoppingChatIdOf(reStopped), "chat-c", "the newest stop owns the order");
    assert.deepEqual(stopOrderOf(reStopped), ["chat-c"]);
  });

  it("confirmStop clears the pending chat and captures a fresh order from any phase", () => {
    for (const flow of [noStopFlow(), confirm("chat-a"), stopping("chat-b"), both("chat-a", "chat-b")]) {
      const next = confirmStop(flow, "chat-b", ["chat-b", "chat-c"]);
      assert.deepEqual(next, { phase: "stopping", chatId: "chat-b", order: ["chat-b", "chat-c"] });
      assert.equal(pendingStopChatIdOf(next), undefined);
      assert.equal(stoppingChatIdOf(next), "chat-b");
    }
  });

  it("cancelStopConfirmation withdraws the decision but never the in-flight stop", () => {
    assert.equal(cancelStopConfirmation(noStopFlow()).phase, "none");
    assert.equal(cancelStopConfirmation(confirm("chat-a")).phase, "none");

    const cleared = cancelStopConfirmation(stopping("chat-b"));
    assert.deepEqual(cleared, { phase: "stopping", chatId: "chat-b", order: undefined });
    assert.equal(isStoppingChat(cleared, "chat-b"), true);
    assert.equal(stopOrderOf(cleared), undefined);
    assert.equal(cancelStopConfirmation(cleared), cleared, "an already-cleared order is a no-op");

    const lostOrder = cancelStopConfirmation(both("chat-a", "chat-b"));
    assert.deepEqual(lostOrder, { phase: "stopping", chatId: "chat-b", order: undefined });
    assert.equal(pendingStopChatIdOf(lostOrder), undefined);
    assert.equal(stoppingChatIdOf(lostOrder), "chat-b");
  });

  it("stopNeedsConfirmation clears the stopping chat and keeps the captured order", () => {
    const fromStopping = stopNeedsConfirmation(stopping("chat-b", ["chat-b", "chat-c"]), "chat-b");
    assert.deepEqual(fromStopping, { phase: "confirming", chatId: "chat-b", order: ["chat-b", "chat-c"] });
    assert.equal(pendingStopChatIdOf(fromStopping), "chat-b");
    assert.equal(stoppingChatIdOf(fromStopping), undefined);

    const fromBoth = stopNeedsConfirmation(both("chat-a", "chat-b"), "chat-b");
    assert.deepEqual(fromBoth, { phase: "confirming", chatId: "chat-b", order });
    assert.equal(pendingStopChatIdOf(fromBoth), "chat-b");
    assert.equal(stoppingChatIdOf(fromBoth), undefined);

    const fromConfirming = stopNeedsConfirmation(confirm("chat-a"), "chat-b");
    assert.deepEqual(fromConfirming, { phase: "confirming", chatId: "chat-b", order });
  });

  it("finishStop clears every projection at once", () => {
    const finished = finishStop(both("chat-a", "chat-a"), "chat-a");
    assert.equal(finished.phase, "none");
    assert.equal(pendingStopChatIdOf(finished), undefined);
    assert.equal(stoppingChatIdOf(finished), undefined);
    assert.equal(stopOrderOf(finished), undefined);
    assert.equal(isStopIdle(finished), true);
  });

  it("finishStop keeps another chat's confirmation and stop", () => {
    const different = finishStop(both("chat-a", "chat-b"), "chat-b");
    assert.deepEqual(different, { phase: "confirming", chatId: "chat-a", order });
    assert.equal(pendingStopChatIdOf(different), "chat-a");
    assert.equal(stoppingChatIdOf(different), undefined);
    assert.equal(isStoppingChat(different, "chat-b"), false);

    const unrelated = finishStop(confirm("chat-a"), "chat-b");
    assert.deepEqual(unrelated, confirm("chat-a"), "another chat's confirmation survives");

    const stoppedOther = finishStop(stopping("chat-b"), "chat-a");
    assert.deepEqual(stoppedOther, stopping("chat-b"), "another chat's in-flight stop survives");

    const confirmedOther = finishStop(both("chat-a", "chat-b"), "chat-a");
    assert.deepEqual(confirmedOther, { phase: "stopping", chatId: "chat-b", order });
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
