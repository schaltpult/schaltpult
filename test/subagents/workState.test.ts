// 19-05 (WORK-01/02/03): the spec §6 truth table, verbatim — one row per line
// — plus negative-transition rows (no fabricated transitions from unrelated
// traffic) and the watchdog contract (child traffic is progress for the root
// turn under a child-scoped key, emitted only at accepted-frame choke points;
// WORK-03 as revised by 32-01/32-02).

import assert from "node:assert/strict";
import { adaptSubagentUpdate, type Patch, type StateView, type SubagentUpdateWire } from "../../src/protocol/subagentWire.js";
import { interpretWorkState, UNCONFIRMED } from "../../src/subagents/workState.js";
import { applyAssociation, createTreeState } from "../../src/subagents/associations.js";
import { makeTreeFixture, waitFor } from "../support/sessionTreeHarness.js";
import { createMockAgent } from "../mocks/agent.js";
import type {
  ProgressSignal,
  TurnHealth,
  TurnWatchdog,
  WatchdogIdentity,
  WatchdogTurnState,
} from "../../src/host/turnWatchdog.js";

const SET = (value: StateView) => ({ kind: "set" as const, value });
const UNCHANGED = { kind: "unchanged" as const };
const CLEAR = { kind: "clear" as const };

const wire = (state: unknown): Extract<Patch<StateView>, { kind: "set" }> => {
  const patch = adaptSubagentUpdate({ sessionUpdate: "subagent_update", sessionId: "x", state } as SubagentUpdateWire).state;
  if (patch.kind !== "set") throw new Error("test wire: expected a set patch");
  return patch as Extract<Patch<StateView>, { kind: "set" }>;
};

const settleTicks = async (): Promise<void> => {
  await new Promise((resolve) => setImmediate(resolve));
  await new Promise((resolve) => setImmediate(resolve));
};

/** Armed-model fake: the real watchdog ignores progress unless armed. */
function fakeWatchdogRecorder(): { watchdog: TurnWatchdog; signals: ProgressSignal[]; armed: boolean } {
  const recorder = {
    signals: [] as ProgressSignal[],
    armed: false,
    watchdog: undefined as unknown as TurnWatchdog,
  };
  recorder.watchdog = {
    configure() {},
    turnState(_identity: WatchdogIdentity, turn: WatchdogTurnState) {
      recorder.armed = turn.phase !== "idle";
    },
    progress(_identity: WatchdogIdentity, signal: ProgressSignal) {
      if (recorder.armed) recorder.signals.push(signal);
    },
    descendantWait() {},
    settle() { recorder.armed = false; },
    retire() { recorder.armed = false; },
    health(): TurnHealth { return { state: "healthy" }; },
    dispose() { recorder.armed = false; },
  };
  return recorder;
}

describe("subagents/workState (19-05)", () => {
  it("WORK-01 table: every spec §6 row maps to its distinct interpretation", () => {
    assert.deepEqual(interpretWorkState(undefined, wire({ state: "running" })), { kind: "running" });
    assert.deepEqual(interpretWorkState(undefined, wire({ state: "requires_action" })), { kind: "requires_action" });
    // idle without stop reason
    assert.deepEqual(interpretWorkState(undefined, wire({ state: "idle" })), { kind: "idle", stopReason: null, outcome: "normal" });
    // idle + stopReason error: details retained, not closed
    const errored = interpretWorkState(undefined, wire({ state: "idle", stopReason: "error", usage: { tokens: 3 } }));
    assert.deepEqual(errored, { kind: "idle", stopReason: "error", outcome: "error", usage: { tokens: 3 } });
    // known non-error stop reason
    const cancelled = interpretWorkState(undefined, wire({ state: "idle", stopReason: "cancelled" }));
    assert.ok(cancelled.kind === "idle" && cancelled.outcome === "normal");
    // idle with unrecognized stop reason: idle confirmed, outcome unrecognized, reason raw
    const unrecognizedStop = interpretWorkState(undefined, wire({ state: "idle", stopReason: "quantum_drift" }));
    assert.deepEqual(unrecognizedStop, { kind: "idle", stopReason: "quantum_drift", outcome: "unrecognized", rawStopReason: "quantum_drift" });
    // unknown: last-known preserved, not confirmed live
    const afterRunning = interpretWorkState({ kind: "running" }, wire({ state: "unknown" }));
    assert.equal(afterRunning.kind, "unknown");
    assert.deepEqual(afterRunning.lastKnown, { kind: "running" });
    // omitted preserves
    assert.deepEqual(interpretWorkState({ kind: "running" }, UNCHANGED), { kind: "running" });
    // clear → unconfirmed (not idle, not cancelled)
    assert.deepEqual(interpretWorkState({ kind: "running" }, CLEAR), { kind: "unconfirmed" });
    // unknown-discriminator: raw tag+payload preserved verbatim, never success/failure
    const custom = interpretWorkState(undefined, wire({ state: "spawning", progress: 0.5 }));
    assert.deepEqual(custom, { kind: "unrecognized", raw: { kind: "state", tag: "spawning", payload: { progress: 0.5 } } });
  });

  it("announcement whose state patch is unchanged with no prior value → unconfirmed, NOT running", () => {
    assert.deepEqual(interpretWorkState(undefined, UNCHANGED), UNCONFIRMED);
  });

  it("wiring: applyAssociation interprets the state patch stream (chunk of ops → workState field)", () => {
    let state = createTreeState();
    const apply = (fields: Record<string, unknown>) => {
      state = applyAssociation(
        state,
        adaptSubagentUpdate({ sessionUpdate: "subagent_update", sessionId: "c1", ...fields } as SubagentUpdateWire),
        { rootChatId: "chat-1", rootSessionId: "root", generation: 1, enclosingSessionId: "root" },
      ).state;
      return state.children.get("c1")!.workState;
    };
    assert.deepEqual(apply({}), { kind: "unconfirmed" }, "announcement without state never manufactures running");
    assert.deepEqual(apply({ state: { state: "running" } }), { kind: "running" });
    assert.deepEqual(apply({ state: { state: "spawning", eta: 5 } }), {
      kind: "unrecognized",
      raw: { kind: "state", tag: "spawning", payload: { eta: 5 } },
    }, "unrecognized payload survives verbatim through the association layer");
    assert.deepEqual(apply({ state: null }), { kind: "unconfirmed" });
  });

  it("WORK-03 (armed): accepted child frames emit child-scoped root-watchdog progress", async () => {
    const recorder = fakeWatchdogRecorder();
    const f = makeTreeFixture(createMockAgent({ prompt: () => new Promise(() => {}) }), "watchdog-root", {
      createWatchdog: () => recorder.watchdog,
    });
    try {
      await f.chat.start();
      const sent = f.chat.prompt("root turn"); // hanging — the root turn stays armed
      void sent.catch(() => {});
      await settleTicks();
      f.mock.announceSubagent("s1", "child-1", { state: { state: "running" } });
      await waitFor(() => f.chat.childNodes().length === 1, "child");
      f.mock.sendChildUpdate("child-1", {
        sessionUpdate: "agent_message_chunk",
        messageId: "c-m0",
        content: { type: "text", text: "child stream" },
      });
      await waitFor(
        () => f.chat.childNodes()[0]!.snapshot().items.length >= 1,
        "child stream processed",
      );
      const childId = f.chat.childNodes()[0]!.childId;
      assert.ok(
        recorder.signals.some((s) => s.key.startsWith(`${childId}:`)),
        "a child frame is root-turn progress under the host child-scoped key",
      );
    } finally {
      await f.dispose();
    }
  });

  it("WORK-03 (disarmed): child frames after settlement reach an inert watchdog", async () => {
    const recorder = fakeWatchdogRecorder();
    const f = makeTreeFixture(createMockAgent(), "watchdog-root", {
      createWatchdog: () => recorder.watchdog,
    });
    try {
      await f.chat.start();
      await f.chat.prompt("root turn"); // this mock settles the turn
      await waitFor(() => f.chat.state().turn.phase === "idle", "turn idle");
      f.mock.announceSubagent("s1", "child-1", { state: { state: "running" } });
      await waitFor(() => f.chat.childNodes().length === 1, "child");

      const before = recorder.signals.length;
      f.mock.sendChildUpdate("child-1", {
        sessionUpdate: "agent_message_chunk",
        messageId: "c-late",
        content: { type: "text", text: "child after settle" },
      });
      await waitFor(
        () => f.chat.childNodes()[0]!.snapshot().items.length >= 1,
        "child frame processed after settle",
      );
      assert.equal(recorder.signals.length, before, "a disarmed watchdog records no progress");
      assert.equal(recorder.armed, false, "an idle turnState disarms the watchdog");
    } finally {
      await f.dispose();
    }
  });
});

// --- review-fix regression (19-REVIEW WR-04) -----------------------------------

describe("subagents/workState review-fix regressions", () => {
  it("WR-04: reported usage is retained on idle frames without a stop reason and on unrecognized stop reasons", () => {
    const noReason = interpretWorkState(undefined, wire({ state: "idle", usage: { tokens: 7 } }));
    assert.deepEqual(noReason, { kind: "idle", stopReason: null, outcome: "normal", usage: { tokens: 7 } });
    const unrecognized = interpretWorkState(undefined, wire({ state: "idle", stopReason: "quantum_drift", usage: { tokens: 9 } }));
    assert.equal(unrecognized.kind, "idle");
    assert.ok(unrecognized.kind === "idle" && unrecognized.usage !== undefined && (unrecognized.usage as { tokens: number }).tokens === 9);
  });
});
