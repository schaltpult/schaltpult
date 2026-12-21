import assert from "node:assert/strict";
import { captureStop, createStopGuard, type StopCaptureInput } from "../src/application/stopGuard.js";

// 48-05: the guard is chat-scoped but every tab reports its OWN draft. The
// browser runtime will adopt the retained policy; native keeps the default.

const base: StopCaptureInput = {
  chatId: "chat",
  generation: 3,
  lifecycle: "ready",
  turn: { phase: "idle" },
  requests: [],
  queue: [],
  draft: { kind: "absent" },
};

function capture(
  draft: "absent" | "present",
  overrides: Partial<StopCaptureInput> = {},
): StopCaptureInput {
  return {
    ...base,
    draft: draft === "present" ? { kind: "present", text: "unsent" } : { kind: "absent" },
    ...overrides,
  };
}

const runningTurn = { phase: "running", turnToken: 7 };

describe("48-05 stop guard draft policy", () => {
  it("retained policy ignores another tab's draft presence", () => {
    const guard = createStopGuard({ draft: "retained" });
    assert.equal(guard.request(captureStop(capture("absent", { turn: runningTurn }))).kind, "confirmation");
    assert.equal(guard.request(captureStop(capture("present", { turn: runningTurn }))).kind, "duplicate");
    assert.equal(guard.pending("chat")?.draft, "absent");
    assert.equal(guard.confirm(captureStop(capture("absent", { turn: runningTurn }))).kind, "confirmed");
  });

  it("retained policy still lets the requester's own draft decide its safe path", () => {
    const guard = createStopGuard({ draft: "retained" });
    assert.equal(guard.request(captureStop(capture("present"))).kind, "confirmation");
    assert.equal(guard.request(captureStop(capture("absent"))).kind, "safe");
    assert.equal(guard.pending("chat"), undefined);
    assert.equal(guard.confirm(captureStop(capture("present"))).kind, "stale");
  });

  it("retained policy renews on every shared change", () => {
    const guard = createStopGuard({ draft: "retained" });
    assert.equal(guard.request(captureStop(capture("absent", { turn: runningTurn }))).kind, "confirmation");
    assert.equal(guard.request(captureStop(capture("present", { turn: runningTurn }))).kind, "duplicate");

    const changedTurn = { turn: { phase: "running", turnToken: 8 } };
    assert.equal(guard.request(captureStop(capture("absent", changedTurn))).kind, "renewed");
    assert.equal(guard.request(captureStop(capture("absent", { ...changedTurn, requests: ["r1"] }))).kind, "renewed");
    assert.equal(guard.request(captureStop(capture("absent", { ...changedTurn, requests: ["r1"], queue: ["q1"] }))).kind, "renewed");
    assert.equal(guard.request(captureStop(capture("absent", { ...changedTurn, requests: ["r1"], queue: ["q1"], lifecycle: "connecting" }))).kind, "renewed");
    assert.equal(guard.request(captureStop(capture("absent", { ...changedTurn, requests: ["r1"], queue: ["q1"], lifecycle: "connecting", generation: 4 }))).kind, "renewed");
  });

  it("default policy replays the cross-tab sequences with today's results", () => {
    const guard = createStopGuard();
    assert.equal(guard.request(captureStop(capture("absent", { turn: runningTurn }))).kind, "confirmation");
    assert.equal(guard.request(captureStop(capture("present", { turn: runningTurn }))).kind, "renewed");
    assert.equal(guard.pending("chat")?.draft, "present");
    assert.equal(guard.confirm(captureStop(capture("absent", { turn: runningTurn }))).kind, "renewed");
  });
});
