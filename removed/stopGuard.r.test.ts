// Extracted from ./stopGuard.test.ts by scripts/extract-r-tests.mjs — R-bucket tests only.
// Review, then: node scripts/test-tiers.mjs archive --bucket R
import assert from "node:assert/strict";
import { captureStop, createStopGuard, type StopCaptureInput } from "../src/application/stopGuard.js";

const idle: StopCaptureInput = {
  chatId: "chat",
  generation: 3,
  lifecycle: "ready",
  turn: { phase: "idle" },
  requests: [],
  queue: [],
  draft: { kind: "absent" },
};

const withDraft = (text = "unsent"): StopCaptureInput => ({
  ...idle,
  draft: { kind: "present", text },
});

describe("40-14 stop guard — one conversation-scoped decision", () => {

  it("returns duplicate for a repeated identical request", () => {
    const guard = createStopGuard();
    assert.equal(guard.request(captureStop(withDraft())).kind, "confirmation");
    assert.equal(guard.request(captureStop(withDraft())).kind, "duplicate");
  });
});
