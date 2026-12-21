// CHAT-08/CHAT-09 subset: turn machine (cancelRequested sub-state, single
// session/cancel per turn) and lifecycle machine (auth-required entered only
// via classification, D-14 manual-reconnect recovery). Pure transition
// functions — no state libraries (COMP-01).

import assert from "node:assert";
import { turnEvent } from "../src/chat/turnState.js";
import {
  lifecycleEvent,
  type LifecycleClassifiers,
  type LifecycleState,
} from "../src/connection/lifecycle.js";
import type { TurnState } from "../src/domain/turn.js";

function phase(s: TurnState): string {
  return s.phase;
}

const idle: TurnState = { phase: "idle" };

describe("turnEvent", () => {
  it("process death releases every turn phase without a cancellation confirmation", () => {
    const states: TurnState[] = [idle, { phase: "running" }, { phase: "waiting", pending: 2 }, { phase: "cancelRequested", pending: 2 }];
    for (const state of states) {
      const result = turnEvent(state, { type: "processExited" });
      assert.deepStrictEqual(result.state, idle);
      assert.strictEqual(result.effects.turnCancelled, false);
      assert.strictEqual(result.effects.sendCancel, false);
    }
  });

  it("idle --promptSent--> running --requestPending--> waiting --requestResolved--> running --promptResponse--> idle", () => {
    let s = turnEvent(idle, { type: "promptSent" });
    assert.strictEqual(phase(s.state), "running");
    s = turnEvent(s.state, { type: "requestPending" });
    assert.strictEqual(phase(s.state), "waiting");
    s = turnEvent(s.state, { type: "requestResolved" });
    assert.strictEqual(phase(s.state), "running");
    s = turnEvent(s.state, { type: "promptResponse", stopReason: "end_turn" });
    assert.strictEqual(phase(s.state), "idle");
    assert.strictEqual(s.effects.turnCancelled, false);
  });

  it("nested agent requests keep waiting until the last one resolves", () => {
    let s = turnEvent(turnEvent(idle, { type: "promptSent" }).state, { type: "requestPending" });
    s = turnEvent(s.state, { type: "requestPending" });
    assert.strictEqual(phase(s.state), "waiting");
    s = turnEvent(s.state, { type: "requestResolved" });
    assert.strictEqual(phase(s.state), "waiting");
    s = turnEvent(s.state, { type: "requestResolved" });
    assert.strictEqual(phase(s.state), "running");
  });

  it("Stop in running or waiting → cancelRequested, sending session/cancel exactly once", () => {
    const running = turnEvent(idle, { type: "promptSent" }).state;
    let s = turnEvent(running, { type: "stopRequested" });
    assert.strictEqual(phase(s.state), "cancelRequested");
    assert.strictEqual(s.effects.sendCancel, true, "first Stop sends session/cancel");
    assert.strictEqual(s.effects.markToolsCancelRequested, true, "protocol SHOULD: mark unfinished tools preemptively");
    s = turnEvent(s.state, { type: "stopRequested" });
    assert.strictEqual(phase(s.state), "cancelRequested", "second Stop transitions nowhere");
    assert.strictEqual(s.effects.sendCancel, false, "duplicate Stop sends no second cancel");
  });

  it("duplicate Stop from waiting is also a no-op", () => {
    const waiting = turnEvent(
      turnEvent(idle, { type: "promptSent" }).state,
      { type: "requestPending" },
    ).state;
    const s = turnEvent(waiting, { type: "stopRequested" });
    assert.strictEqual(s.effects.sendCancel, true);
    const s2 = turnEvent(s.state, { type: "stopRequested" });
    assert.strictEqual(s2.effects.sendCancel, false);
    assert.strictEqual(phase(s2.state), "cancelRequested");
  });

  it("turn settles only on the prompt response; tool updates accepted while cancelRequested", () => {
    const running = turnEvent(idle, { type: "promptSent" }).state;
    const cancelled = turnEvent(running, { type: "stopRequested" }).state;
    const upd = turnEvent(cancelled, { type: "toolUpdate" });
    assert.strictEqual(phase(upd.state), "cancelRequested", "tool update does not end the turn");
    assert.strictEqual(upd.effects.accepted, true, "tool update accepted (recorded)");
    const settled = turnEvent(upd.state, { type: "promptResponse", stopReason: "cancelled" });
    assert.strictEqual(phase(settled.state), "idle");
    assert.strictEqual(settled.effects.turnCancelled, true);
  });

  it("prompt response while cancelRequested does not claim cancellation without peer confirmation", () => {
    const running = turnEvent(idle, { type: "promptSent" }).state;
    const cancelled = turnEvent(running, { type: "stopRequested" }).state;
    const settled = turnEvent(cancelled, { type: "promptResponse" });
    assert.strictEqual(phase(settled.state), "idle");
    assert.strictEqual(settled.effects.turnCancelled, false, "cancel request is not confirmation");
  });

  it("tool updates and stop in idle are rejected", () => {
    const upd = turnEvent(idle, { type: "toolUpdate" });
    assert.strictEqual(upd.effects.accepted, false);
    const stop = turnEvent(idle, { type: "stopRequested" });
    assert.strictEqual(stop.effects.accepted, false);
    assert.strictEqual(stop.effects.sendCancel, false);
    assert.strictEqual(phase(stop.state), "idle");
  });
});

const authClassifiers: LifecycleClassifiers = {
  isAuthIntent: (e) => (e as { code?: number }).code === -32000,
};

function lc(phase: LifecycleState["phase"]): LifecycleState {
  return { phase } as LifecycleState;
}

describe("lifecycleEvent", () => {
  it("initial --spawnStarted--> connecting --connectionEstablished--> ready", () => {
    let s = lifecycleEvent(lc("initial"), { type: "spawnStarted" }, authClassifiers);
    assert.strictEqual(s.phase, "connecting");
    s = lifecycleEvent(s, { type: "connectionEstablished" }, authClassifiers);
    assert.strictEqual(s.phase, "ready");
  });

  it("error from ready is auth-required only via isAuthIntent classification, else error", () => {
    const ready = lc("ready");
    const auth = lifecycleEvent(ready, { type: "errorRaised", error: { code: -32000 } }, authClassifiers);
    assert.strictEqual(auth.phase, "auth-required", "D-14: classified state");
    const other = lifecycleEvent(ready, { type: "errorRaised", error: new Error("boom") }, authClassifiers);
    assert.strictEqual(other.phase, "error");
  });

  it("auth-required has no automatic retry; manualReconnect is the only recovery", () => {
    const auth = lifecycleEvent(lc("ready"), { type: "errorRaised", error: { code: -32000 } }, authClassifiers);
    const stillAuth = lifecycleEvent(auth, { type: "errorRaised", error: new Error("still") }, authClassifiers);
    assert.strictEqual(stillAuth.phase, "auth-required", "no auto-retry after auth classification (D-14)");
    const reconnect = lifecycleEvent(stillAuth, { type: "manualReconnect" }, authClassifiers);
    assert.strictEqual(reconnect.phase, "connecting");
  });

  it("process exit → crashed; close → closed; crashed can spawn again", () => {
    let s = lifecycleEvent(lc("connecting"), { type: "processExited" }, authClassifiers);
    assert.strictEqual(s.phase, "crashed");
    s = lifecycleEvent(lc("ready"), { type: "closed" }, authClassifiers);
    assert.strictEqual(s.phase, "closed");
    s = lifecycleEvent(lc("crashed"), { type: "spawnStarted" }, authClassifiers);
    assert.strictEqual(s.phase, "connecting");
  });
});
