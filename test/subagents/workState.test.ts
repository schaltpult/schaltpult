// 19-05 (WORK-01/02/03): the spec §6 truth table, verbatim — one row per line
// — plus negative-transition rows (no fabricated transitions from unrelated
// traffic) and the watchdog contract (child traffic is progress for the root
// turn under a child-scoped key, emitted only at accepted-frame choke points;
// WORK-03 as revised by 32-01/32-02).

import assert from "node:assert/strict";
import { adaptSubagentUpdate, type Patch, type StateView, type SubagentUpdateWire } from "../../src/protocol/subagentWire.js";
import { interpretWorkState } from "../../src/subagents/workState.js";
import { applyAssociation, createTreeState } from "../../src/subagents/associations.js";

const SET = (value: StateView) => ({ kind: "set" as const, value });
const UNCHANGED = { kind: "unchanged" as const };
const CLEAR = { kind: "clear" as const };

const wire = (state: unknown): Extract<Patch<StateView>, { kind: "set" }> => {
  const patch = adaptSubagentUpdate({ sessionUpdate: "subagent_update", sessionId: "x", state } as SubagentUpdateWire).state;
  if (patch.kind !== "set") throw new Error("test wire: expected a set patch");
  return patch as Extract<Patch<StateView>, { kind: "set" }>;
};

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
