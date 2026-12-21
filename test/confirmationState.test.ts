// 8C (M-5): direct transition tests for the pure confirmation state.
// The old four variables allowed combinations the unions now reject; the
// compile-time proof block at the end is the proof. The in-flight write keeps
// an optional plan on purpose: production reaches cancel/refused-replan while
// `removalInFlight` was true, so "removing with no plan" stays representable.

import assert from "node:assert/strict";
import {
  armNewSession,
  armRemovalPlan,
  armResync,
  beginRemoval,
  clearNewSession,
  clearRemovalPlan,
  clearResync,
  confirmableRemoval,
  finishRemoval,
  newSessionChatIdOf,
  noRecoveryConfirmations,
  noRemoval,
  resyncChatIdOf,
  type PendingRemoval,
  type RecoveryConfirmations,
  type RemovalState,
} from "../src/server/confirmationState.js";

function pending(name: string, revision = "rev-1"): PendingRemoval {
  return {
    plan: {
      name,
      scope: "project",
      projectId: "p1",
      entryRevision: revision,
      revision: "doc-1",
      affected: [{ projectId: "p1", chatIds: ["chat-a"] }],
      reveals: "global",
    },
    tuple: { command: "agent", args: [] },
  };
}

function planned(name: string, revision = "rev-1"): RemovalState {
  return armRemovalPlan(noRemoval(), pending(name, revision));
}

function removing(name: string | undefined, revision = "rev-1"): RemovalState {
  const started = beginRemoval(planned(name ?? "agent", revision));
  return name === undefined ? clearRemovalPlan(started) : started;
}

describe("confirmationState (8C)", () => {
  it("starts with no recovery confirmation and no removal", () => {
    const confirmations = noRecoveryConfirmations();
    assert.equal(newSessionChatIdOf(confirmations), undefined);
    assert.equal(resyncChatIdOf(confirmations), undefined);
    assert.deepEqual(confirmations, { newSession: undefined, resync: undefined });

    const removal = noRemoval();
    assert.equal(removal.phase, "none");
    assert.equal(confirmableRemoval(removal, "agent"), undefined);
  });

  it("keeps new-session and resync as two independent slots", () => {
    let confirmations: RecoveryConfirmations = noRecoveryConfirmations();
    confirmations = armNewSession(confirmations, "chat-a");
    assert.equal(newSessionChatIdOf(confirmations), "chat-a");
    assert.equal(resyncChatIdOf(confirmations), undefined);

    confirmations = armResync(confirmations, "chat-a");
    assert.equal(newSessionChatIdOf(confirmations), "chat-a", "same chat: both pending");
    assert.equal(resyncChatIdOf(confirmations), "chat-a");

    const clearedResync = clearResync(confirmations);
    assert.equal(newSessionChatIdOf(clearedResync), "chat-a", "clearing resync never touches new-session");
    assert.equal(resyncChatIdOf(clearedResync), undefined);

    const clearedNewSession = clearNewSession(confirmations);
    assert.equal(newSessionChatIdOf(clearedNewSession), undefined);
    assert.equal(resyncChatIdOf(clearedNewSession), "chat-a", "clearing new-session never touches resync");

    // Different chats are the cross-tab/switch order the old variables held.
    let different = armNewSession(noRecoveryConfirmations(), "chat-a");
    different = armResync(different, "chat-b");
    assert.equal(newSessionChatIdOf(different), "chat-a");
    assert.equal(resyncChatIdOf(different), "chat-b");
  });

  it("returns the same object when a recovery slot is re-armed or already clear", () => {
    const armed = armNewSession(noRecoveryConfirmations(), "chat-a");
    assert.equal(armNewSession(armed, "chat-a"), armed);
    const other = armNewSession(armed, "chat-b");
    assert.notEqual(other, armed);
    assert.equal(newSessionChatIdOf(other), "chat-b");
    assert.equal(clearNewSession(noRecoveryConfirmations()), noRecoveryConfirmations());
    assert.equal(clearResync(noRecoveryConfirmations()), noRecoveryConfirmations());
    const cleared = clearNewSession(armed);
    assert.notEqual(cleared, armed);
    assert.equal(clearNewSession(cleared), cleared, "an already-clear slot is a no-op");
  });

  it("arms a removal plan and only confirms the exact planned agent", () => {
    const none = noRemoval();
    const armed = armRemovalPlan(none, pending("agent"));
    assert.equal(armed.phase, "planned");
    assert.deepEqual(confirmableRemoval(armed, "agent"), pending("agent"));
    assert.equal(confirmableRemoval(armed, "other"), undefined);
    assert.equal(confirmableRemoval(none, "agent"), undefined);

    // A refused/cancelled plan is consumed.
    assert.equal(clearRemovalPlan(armed).phase, "none");
    assert.equal(clearRemovalPlan(none).phase, "none");

    // A plan while no write runs replaces the previous plan.
    const replanned = armRemovalPlan(armed, pending("agent", "rev-2"));
    assert.equal(replanned.phase, "planned");
    assert.equal(confirmableRemoval(replanned, "agent")?.plan.entryRevision, "rev-2");
  });

  it("beginRemoval starts the write and a second confirm becomes inert", () => {
    const state = beginRemoval(planned("agent"));
    assert.equal(state.phase, "removing");
    assert.equal(confirmableRemoval(state, "agent"), undefined, "the in-flight write is not confirmable");
    assert.equal(beginRemoval(noRemoval()).phase, "none");
    assert.equal(beginRemoval(state), state, "a running write is not restarted");
  });

  it("keeps an in-flight write alive when its plan is cancelled or replaced", () => {
    // Production: agent-remove-cancel while the confirm's write is parked.
    const cancelled = clearRemovalPlan(beginRemoval(planned("agent")));
    assert.deepEqual(cancelled, { phase: "removing", pending: undefined });
    assert.equal(confirmableRemoval(cancelled, "agent"), undefined);

    // Production: a fresh plan lands while the first write is still parked.
    const replaced = armRemovalPlan(beginRemoval(planned("agent")), pending("agent", "rev-2"));
    assert.equal(replaced.phase, "removing");
    assert.equal(replaced.phase === "removing" ? replaced.pending?.plan.entryRevision : undefined, "rev-2");

    // Clearing a running write's absent plan is a no-op.
    assert.equal(clearRemovalPlan(cancelled), cancelled);
  });

  it("finishRemoval consumes every ordinary outcome and keeps only a renewal", () => {
    assert.equal(finishRemoval(noRemoval(), false).phase, "none");
    assert.equal(finishRemoval(planned("agent"), false).phase, "none");
    assert.equal(finishRemoval(beginRemoval(planned("agent")), false).phase, "none");
    assert.equal(finishRemoval(cancelled(), false).phase, "none");

    // A renewal sets keepPending; the plan armed by the renewal stays.
    const renewed = finishRemoval(removing("agent", "rev-2"), true);
    assert.deepEqual(renewed, { phase: "planned", pending: pending("agent", "rev-2") });

    // The documented dead inputs stay total without inventing a plan.
    assert.equal(finishRemoval(noRemoval(), true).phase, "none");
    assert.equal(finishRemoval(removing(undefined), true).phase, "none");
    assert.equal(finishRemoval(planned("agent"), true).phase, "planned");
  });

  it("runs the golden removal sequence through the union", () => {
    // plan -> cancel -> confirm (inert).
    let state = planned("agent");
    state = clearRemovalPlan(state);
    assert.equal(confirmableRemoval(state, "agent"), undefined);

    // plan -> confirm (in flight) -> second confirm (inert) -> complete.
    state = planned("agent");
    const captured = confirmableRemoval(state, "agent");
    assert.ok(captured !== undefined);
    state = beginRemoval(state);
    assert.equal(confirmableRemoval(state, "agent"), undefined);
    state = finishRemoval(state, false);
    assert.equal(state.phase, "none");

    // plan -> confirm -> renewal (keepPending) -> confirm the fresh plan.
    state = planned("agent");
    state = beginRemoval(state);
    state = armRemovalPlan(state, pending("agent", "rev-2"));
    state = finishRemoval(state, true);
    assert.equal(confirmableRemoval(state, "agent")?.plan.entryRevision, "rev-2");

    // plan -> confirm -> cancel while parked -> completion still consumes none.
    state = beginRemoval(state);
    state = clearRemovalPlan(state);
    assert.deepEqual(state, { phase: "removing", pending: undefined });
    state = finishRemoval(state, false);
    assert.equal(state.phase, "none");
  });

  it("documents the old in-flight-without-plan combination as reachable", () => {
    // The old code allowed removalInFlight=true with pendingRemoval=undefined
    // (cancel or a refused replan while the write was parked). The union keeps
    // that reachable state, but only inside the explicit removing phase.
    const state = removing(undefined);
    assert.deepEqual(state, { phase: "removing", pending: undefined });
  });
});

function cancelled(): RemovalState {
  return clearRemovalPlan(beginRemoval(planned("agent")));
}

// Compile-time proof that the old flat combinations the unions remove no
// longer type-check. Each binding is type-only; nothing runs.
function illegalCombinations(): void {
  // @ts-expect-error — a planned removal must carry its plan.
  const plannedWithoutPlan: RemovalState = { phase: "planned" };
  // @ts-expect-error — an in-flight write must name the phase explicitly.
  const removingWithoutPlanKey: RemovalState = { phase: "removing" };
  // @ts-expect-error — there is no phase-less removal record.
  const phaseLess: RemovalState = { pending: pending("agent") };
  // @ts-expect-error — the old boolean is not a removal state.
  const inFlightBoolean: RemovalState = { phase: "none", removalInFlight: true };
  // @ts-expect-error — a recovery confirmation slot cannot hold the other kind.
  const wrongSlotKind: RecoveryConfirmations = { newSession: { kind: "resync", chatId: "chat-a" }, resync: undefined };
  // @ts-expect-error — the two confirmations cannot collapse into one slot.
  const collapsed: RecoveryConfirmations = { pending: { kind: "new-session", chatId: "chat-a" } };
  // @ts-expect-error — a confirmation kind is one of the two flows.
  const unknownKind: RecoveryConfirmations = { newSession: { kind: "removal", chatId: "chat-a" }, resync: undefined };
  // @ts-expect-error — a recovery confirmation always names its chat.
  const withoutChat: RecoveryConfirmations = { newSession: { kind: "new-session" }, resync: undefined };
  void plannedWithoutPlan;
  void removingWithoutPlanKey;
  void phaseLess;
  void inFlightBoolean;
  void wrongSlotKind;
  void collapsed;
  void unknownKind;
  void withoutChat;
}
void illegalCombinations;
