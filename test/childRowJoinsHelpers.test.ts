// The single work-state ownership helpers shared by the child-row join.
import assert from "node:assert/strict";
import { inactiveConfirmedOf, retainedWorkStateOf } from "../src/subagents/childRowJoins.js";
import { UNCONFIRMED, type WorkStateView } from "../src/subagents/workState.js";

const idle: WorkStateView = { kind: "idle", stopReason: "end_turn", outcome: "normal" };
const running: WorkStateView = { kind: "running" };

describe("child row joins: work-state ownership helpers", () => {
  it("retainedWorkStateOf prefers the node's retained state, then record, then unconfirmed", () => {
    assert.equal(retainedWorkStateOf({ workState: running }, { lastWorkState: () => idle }), idle);
    assert.equal(retainedWorkStateOf({ workState: running }, { lastWorkState: () => undefined }), running);
    assert.equal(retainedWorkStateOf({ workState: running }), running);
    assert.equal(retainedWorkStateOf(undefined, { lastWorkState: () => undefined }), UNCONFIRMED);
  });

  it("inactiveConfirmedOf is confirmed idle with no cancel/input, or historical/restored", () => {
    const base = { evidence: idle, cancelPending: false, needsInput: false, historical: false, restored: false };
    assert.equal(inactiveConfirmedOf(base), true);
    assert.equal(inactiveConfirmedOf({ ...base, evidence: running }), false);
    assert.equal(inactiveConfirmedOf({ ...base, cancelPending: true }), false);
    assert.equal(inactiveConfirmedOf({ ...base, needsInput: true }), false);
    assert.equal(inactiveConfirmedOf({ ...base, evidence: running, historical: true }), true);
    assert.equal(inactiveConfirmedOf({ ...base, evidence: running, restored: true }), true);
  });
});
