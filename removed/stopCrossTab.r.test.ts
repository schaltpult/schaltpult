// Extracted from ./stopCrossTab.test.ts by scripts/extract-r-tests.mjs — R-bucket tests only.
// Review, then: node scripts/test-tiers.mjs archive --bucket R
import assert from "node:assert/strict";
import {
  captureStop,
  createStopGuard,
  sameConsequences,
  sameSharedConsequences,
  type StopCaptureInput,
} from "../src/application/stopGuard.js";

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

  it("default policy keeps its no-work path and shared renewals", () => {
    const guard = createStopGuard();
    assert.equal(guard.request(captureStop(capture("present"))).kind, "confirmation");
    assert.equal(guard.request(captureStop(capture("absent"))).kind, "safe");
    assert.equal(guard.pending("chat"), undefined);

    assert.equal(guard.request(captureStop(capture("absent", { turn: runningTurn }))).kind, "confirmation");
    assert.equal(guard.request(captureStop(capture("present", { turn: runningTurn }))).kind, "renewed");
    assert.equal(guard.request(captureStop(capture("present", { turn: { phase: "running", turnToken: 8 } }))).kind, "renewed");
    assert.equal(guard.request(captureStop(capture("present", { turn: { phase: "running", turnToken: 8 }, requests: ["r1"] }))).kind, "renewed");
    assert.equal(guard.request(captureStop(capture("present", { turn: { phase: "running", turnToken: 8 }, requests: ["r1"], queue: ["q1"] }))).kind, "renewed");
    assert.equal(guard.request(captureStop(capture("present", { turn: { phase: "running", turnToken: 8 }, requests: ["r1"], queue: ["q1"], lifecycle: "connecting" }))).kind, "renewed");
    assert.equal(guard.request(captureStop(capture("present", { turn: { phase: "running", turnToken: 8 }, requests: ["r1"], queue: ["q1"], lifecycle: "connecting", generation: 4 }))).kind, "renewed");
  });

  it("sameSharedConsequences ignores only the draft field", () => {
    const absent = captureStop(capture("absent", { requests: ["r2", "r1"], queue: ["q2", "q1"] }));
    const present = captureStop(capture("present", { requests: ["r1", "r2"], queue: ["q1", "q2"] }));
    assert.equal(sameSharedConsequences(absent, present), true);
    assert.equal(sameSharedConsequences(absent, captureStop(capture("absent", { requests: ["r1", "r2"], queue: ["q1", "q2"], generation: 4 }))), false);

    // sameConsequences keeps its exact current behavior.
    assert.equal(sameConsequences(absent, present), false);
    assert.equal(sameConsequences(absent, captureStop(capture("absent", { requests: ["r1", "r2"], queue: ["q1", "q2"] }))), true);
  });
});
