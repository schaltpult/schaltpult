// S09-F1: the one send-readiness gate table and the named rules each caller uses.
import assert from "node:assert/strict";
import {
  canDrainQueue,
  SEND_GATE_RULES,
  sendBlockReason,
  type SendGateInput,
} from "../src/chat/sendGate.js";
import type { SessionBinding } from "../src/connection/sessionBinding.js";

const established: SessionBinding = { state: "established", sessionId: "s1", intent: { kind: "first-send" } };
const failedOpenFirstSend: SessionBinding = { state: "failed-open", reason: "error", intent: { kind: "first-send" } };
const failedOpenRetained: SessionBinding = {
  state: "failed-open", sessionId: "s1", reason: "gone", intent: { kind: "reconnect-restore" },
};
const authRequired: SessionBinding = { state: "auth-required", sessionId: "s1", intent: { kind: "reconnect-restore" } };

function owner(protocolVersion: 1 | 2, sessionId: string | undefined = "s1") {
  return { sessionId, connection: { peer: { protocolVersion } } };
}

function input(overrides: Partial<SendGateInput> = {}): SendGateInput {
  return {
    owner: owner(1),
    owns: true,
    state: "ready",
    binding: established,
    turn: "idle",
    operation: undefined,
    rewinding: false,
    disposed: false,
    ...overrides,
  };
}

describe("send gate (S09-F1)", () => {
  it("returns the first blocking reason in the canonical order, and allows a ready idle owner", () => {
    assert.equal(sendBlockReason(input()), undefined);
    assert.equal(sendBlockReason(input({ state: "crashed" })), "crashed");
    // crashed outranks a missing owner; binding outranks a non-ready lifecycle.
    assert.equal(sendBlockReason(input({ state: "crashed", owner: undefined })), "crashed");
    assert.equal(sendBlockReason(input({ binding: failedOpenRetained, state: "connecting" })), "binding");
    assert.equal(sendBlockReason(input({ owner: undefined })), "not-started");
    assert.equal(sendBlockReason(input({ owns: false })), "not-started");
    assert.equal(sendBlockReason(input({ owner: { sessionId: "s1" } })), "not-started");
    assert.equal(sendBlockReason(input({ disposed: true })), "not-started");
    assert.equal(sendBlockReason(input({ binding: failedOpenRetained })), "binding");
    assert.equal(sendBlockReason(input({ state: "connecting" })), "not-ready");
    assert.equal(sendBlockReason(input({ turn: "running" })), "turn-busy");
    assert.equal(sendBlockReason(input({ operation: {} })), "operation");
    assert.equal(sendBlockReason(input({ rewinding: true })), "rewind");
    assert.equal(sendBlockReason(input({ turn: "running", operation: {}, rewinding: true })), "turn-busy");
    assert.equal(sendBlockReason(input({ operation: {}, rewinding: true })), "operation");
  });

  it("prompt rules keep the v1-only mid-turn refusal and allow a first-send lazy-create retry", () => {
    const rules = SEND_GATE_RULES.prompt;
    assert.equal(sendBlockReason(input({ owner: owner(2), turn: "running" }), rules), undefined);
    assert.equal(sendBlockReason(input({ owner: owner(1), turn: "running" }), rules), "turn-busy");
    // A failed-open first-send without a session id may lazy-create again on prompt.
    assert.equal(sendBlockReason(input({ owner: owner(1, undefined), binding: failedOpenFirstSend }), rules), undefined);
    // The drain rule holds that same binding.
    assert.equal(sendBlockReason(input({ owner: owner(1, undefined), binding: failedOpenFirstSend }), SEND_GATE_RULES.dispatch), "binding");
    assert.equal(sendBlockReason(input({ binding: authRequired }), rules), "binding");
    assert.equal(sendBlockReason(input({ disposed: true }), rules), undefined, "disposed is the ownership check's business");
  });

  it("dispatch rules leave the turn to the drain and hold every non-establishment binding", () => {
    const rules = SEND_GATE_RULES.dispatch;
    assert.equal(sendBlockReason(input({ owner: owner(2), turn: "running" }), rules), undefined);
    assert.equal(sendBlockReason(input({ owner: owner(1), turn: "running" }), rules), undefined);
    assert.equal(sendBlockReason(input({ binding: failedOpenRetained }), rules), "binding");
    assert.equal(sendBlockReason(input({ binding: authRequired }), rules), "binding");
    assert.equal(sendBlockReason(input({ disposed: true }), rules), "not-started");
  });

  it("busy rules count connecting and any active turn, but not initial, crashed or binding", () => {
    const rules = SEND_GATE_RULES.busy;
    assert.equal(sendBlockReason(input(), rules), undefined);
    assert.equal(sendBlockReason(input({ state: "initial" }), rules), undefined);
    assert.equal(sendBlockReason(input({ state: "crashed" }), rules), undefined);
    assert.equal(sendBlockReason(input({ state: "connecting" }), rules), "not-ready");
    assert.equal(sendBlockReason(input({ owner: owner(2), turn: "waiting" }), rules), "turn-busy");
    assert.equal(sendBlockReason(input({ operation: {} }), rules), "operation");
    assert.equal(sendBlockReason(input({ rewinding: true }), rules), "rewind");
    assert.equal(sendBlockReason(input({ owner: undefined, binding: failedOpenRetained, disposed: true }), rules), undefined);
  });

  it("scheduled rules need only a connection, a ready lifecycle and establishment", () => {
    const rules = SEND_GATE_RULES.scheduled;
    assert.equal(sendBlockReason(input(), rules), undefined);
    assert.equal(sendBlockReason(input({ owns: false, turn: "running", operation: {}, rewinding: true }), rules), undefined);
    assert.equal(sendBlockReason(input({ owner: undefined }), rules), "not-started");
    assert.equal(sendBlockReason(input({ owner: { sessionId: "s1" } }), rules), "not-started");
    assert.equal(sendBlockReason(input({ state: "connecting" }), rules), "not-ready");
    assert.equal(sendBlockReason(input({ binding: failedOpenRetained }), rules), "binding");
    assert.equal(sendBlockReason(input({ binding: authRequired }), rules), "binding");
  });

  it("canDrainQueue requires idle on both protocols", () => {
    assert.equal(canDrainQueue(input({ owner: owner(1) })), true);
    assert.equal(canDrainQueue(input({ owner: owner(2) })), true);
    assert.equal(canDrainQueue(input({ owner: owner(1), turn: "running" })), false);
    assert.equal(canDrainQueue(input({ owner: owner(2), turn: "running" })), false);
    assert.equal(canDrainQueue(input({ operation: {} })), false);
    assert.equal(canDrainQueue(input({ rewinding: true })), false);
  });
});
