// V2 (D7): the foreground-state turn. `idle` is the single settle path for
// both protocol versions; repeats are idempotent (no second settle/notice).
// `promptResponse` must be exactly `foregroundState idle` with its stopReason.

import assert from "node:assert/strict";
import { turnEvent, type TurnEvent } from "../src/chat/turnState.js";
import type { TurnState } from "../src/domain/turn.js";

const idle: TurnState = { phase: "idle" };
const running = (): TurnState => turnEvent(idle, { type: "promptSent" }).state;
const waiting = (): TurnState => turnEvent(running(), { type: "requestPending" }).state;

describe("turnEvent foreground state", () => {
  it("running starts a turn from idle and is a no-op while already running", () => {
    const start = turnEvent(idle, { type: "foregroundState", state: "running" });
    assert.deepEqual(start.state, { phase: "running" });
    assert.equal(start.effects.accepted, true);
    const repeat = turnEvent(start.state, { type: "foregroundState", state: "running" });
    assert.deepEqual(repeat.state, start.state);
    assert.equal(repeat.effects.accepted, false, "repeated snapshot changes nothing");
  });

  it("requires_action maps to waiting and repeats are idempotent", () => {
    const fromRunning = turnEvent(running(), { type: "foregroundState", state: "requires_action" });
    assert.equal(fromRunning.state.phase, "waiting");
    assert.equal(fromRunning.effects.accepted, true);
    const repeat = turnEvent(fromRunning.state, { type: "foregroundState", state: "requires_action" });
    assert.equal(repeat.state.phase, "waiting");
    assert.equal(repeat.effects.accepted, false, "a repeat does not count extra work");
    const fromIdle = turnEvent(idle, { type: "foregroundState", state: "requires_action" });
    assert.equal(fromIdle.state.phase, "waiting");
  });

  it("running resumes from waiting (progress resumed) but never undoes a user cancel", () => {
    const resumed = turnEvent(waiting(), { type: "foregroundState", state: "running" });
    assert.deepEqual(resumed.state, { phase: "running" });
    const cancelled = turnEvent(running(), { type: "stopRequested" }).state;
    const late = turnEvent(cancelled, { type: "foregroundState", state: "running" });
    assert.equal(late.state.phase, "cancelRequested", "a progress snapshot cannot clear a cancel");
    assert.equal(late.effects.accepted, false);
  });

  it("idle settles from every non-idle phase and reports cancellation only on the cancelled reason", () => {
    const phases: TurnState[] = [
      running(),
      waiting(),
      { phase: "cancelRequested", pending: 1 },
      { phase: "cancelRequested", pending: 0 },
    ];
    for (const state of phases) {
      const settled = turnEvent(state, { type: "foregroundState", state: "idle", stopReason: "end_turn" });
      assert.deepEqual(settled.state, idle);
      assert.equal(settled.effects.accepted, true);
      assert.equal(settled.effects.turnCancelled, false);
    }
    const cancelled = turnEvent({ phase: "cancelRequested", pending: 0 }, { type: "foregroundState", state: "idle", stopReason: "cancelled" });
    assert.deepEqual(cancelled.state, idle);
    assert.equal(cancelled.effects.turnCancelled, true);
  });

  it("idle while already idle is a no-op (no second settle, no second notice)", () => {
    const first = turnEvent(running(), { type: "foregroundState", state: "idle", stopReason: "refusal" });
    assert.equal(first.effects.accepted, true);
    const second = turnEvent(first.state, { type: "foregroundState", state: "idle", stopReason: "refusal" });
    assert.deepEqual(second.state, idle);
    assert.equal(second.effects.accepted, false);
    assert.equal(second.effects.turnCancelled, false);
    assert.equal(second.effects.sendCancel, false);
    assert.equal(second.effects.markToolsCancelRequested, false);
  });

  it("an unknown foreground state is not a transition", () => {
    const result = turnEvent(running(), { type: "foregroundState", state: "future_state" });
    assert.deepEqual(result.state, { phase: "running" });
    assert.equal(result.effects.accepted, false);
  });

  it("stop then idle(cancelled) is the cancellation confirmation path", () => {
    const stopped = turnEvent(running(), { type: "stopRequested" });
    assert.equal(stopped.state.phase, "cancelRequested");
    assert.equal(stopped.effects.sendCancel, true);
    const settled = turnEvent(stopped.state, { type: "foregroundState", state: "idle", stopReason: "cancelled" });
    assert.deepEqual(settled.state, idle);
    assert.equal(settled.effects.turnCancelled, true);
    assert.equal(settled.effects.sendCancel, false, "confirmation never sends a second cancel");
  });

  it("promptResponse is exactly foregroundState idle for every phase and reason", () => {
    const states: TurnState[] = [idle, running(), waiting(), { phase: "cancelRequested", pending: 2 }];
    const reasons = [undefined, "end_turn", "cancelled", "error", "refusal"];
    for (const state of states) {
      for (const stopReason of reasons) {
        const response: TurnEvent = { type: "promptResponse", ...(stopReason !== undefined ? { stopReason } : {}) };
        const foreground: TurnEvent = { type: "foregroundState", state: "idle", ...(stopReason !== undefined ? { stopReason } : {}) };
        assert.deepEqual(turnEvent(state, response), turnEvent(state, foreground));
      }
    }
  });
});
