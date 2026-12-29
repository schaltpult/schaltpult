// Focused tests for the shared watchdog fixture helpers.

import assert from "node:assert/strict";
import { createTurnWatchdog, type ProgressSignal, type TurnHealth } from "../src/host/turnWatchdog.js";
import { manualPorts } from "./support/manualTimer.js";
import {
  announceChild,
  chunk,
  flushFrames,
  frame,
  inertWatchdog,
  makeSubagentWatchdogFixture,
  stalledCount,
  startRunning,
  startWatchdogTurn,
  THRESHOLD_MS,
  wrapWatchdog,
} from "./support/watchdogFixture.js";

describe("support/watchdogFixture", () => {
  it("inertWatchdog is a complete no-op double that reports healthy", () => {
    const wd = inertWatchdog();
    wd.configure({ state: "disabled" });
    wd.turnState({ generation: 1, turnToken: 1 }, { phase: "running", pending: 0 });
    wd.progress({ generation: 1, turnToken: 1 }, { kind: "message", key: "agent:m1" });
    wd.descendantWait({ generation: 1 }, true);
    wd.settle();
    wd.retire();
    wd.dispose();
    assert.deepEqual(wd.health(), { state: "healthy" });
  });

  it("wrapWatchdog forwards every member and observes progress and dispose", () => {
    const ports = manualPorts();
    const health: TurnHealth[] = [];
    const wd = createTurnWatchdog(ports, (h) => health.push(h));
    const seen: ProgressSignal[] = [];
    let disposed = 0;
    const wrapped = wrapWatchdog(wd, {
      onProgress: (record) => seen.push(record.signal),
      onDispose: () => { disposed += 1; },
    });
    startWatchdogTurn(wrapped);
    wrapped.progress({ generation: 1, turnToken: 1 }, { kind: "message", key: "agent:m1" });
    assert.deepEqual(seen, [{ kind: "message", key: "agent:m1" }]);
    ports.advance(THRESHOLD_MS);
    assert.equal(stalledCount(health), 1);
    assert.equal(wrapped.health().state, "possibly-stalled");
    wrapped.dispose();
    assert.equal(disposed, 1);
    assert.deepEqual(ports.scheduled, [], "dispose leaves no timer behind");
  });

  it("builds a child chunk update and a dragnet frame", () => {
    assert.deepEqual(chunk("hi"), {
      sessionUpdate: "agent_message_chunk", messageId: "m1", content: { type: "text", text: "hi" },
    });
    assert.equal((chunk("hi", "m2") as { messageId?: string }).messageId, "m2");
    assert.deepEqual(frame({ sessionUpdate: "mystery" }), { sessionUpdate: "mystery" });
  });

  it("makeSubagentWatchdogFixture runs a hanging turn, routes child progress and disposes", async () => {
    const fx = makeSubagentWatchdogFixture();
    try {
      await startRunning(fx.f);
      await announceChild(fx.f);
      fx.ports.advance(250_000);
      fx.f.mock.sendChildUpdate("child-1", chunk("child progress"));
      await flushFrames();
      assert.equal(stalledCount(fx.health), 0);
      fx.ports.advance(THRESHOLD_MS - 1_000);
      assert.equal(stalledCount(fx.health), 0, "child progress bought a fresh budget");
      fx.ports.advance(1_000);
      assert.equal(stalledCount(fx.health), 1);
      assert.equal(fx.signals.length > 0, true);
    } finally {
      await fx.f.dispose();
    }
  });
});
