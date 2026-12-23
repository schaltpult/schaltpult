// 36-02 Task 2 (UXR-01): direct unit matrix over the pure composer reason
// projection — every UI-SPEC row, precedence pair, null case and the exact
// code points of the locked strings.

import assert from "node:assert/strict";
import {
  COMPOSER_REASON_CANCELLING,
  COMPOSER_REASON_NEEDS_ANSWER,
  COMPOSER_REASON_RECOVERY,
  COMPOSER_REASON_WAITING_READY,
  composerReason,
  type ComposerReasonState,
} from "../src/presentation/composerReason.js";

const BASE: ComposerReasonState = {
  turnPhase: "idle",
  cancelling: false,
  recoveryBlocked: false,
  sessionReady: true,
  crashSeen: false,
  loadOverlayUp: false,
  owner: "active-chat",
};

const state = (patch: Partial<ComposerReasonState>): ComposerReasonState => ({ ...BASE, ...patch });

describe("composer reason projection (36-02 UXR-01)", () => {
  it("maps each non-overlapping host fact to its locked string and tone", () => {
    assert.deepEqual(composerReason(state({ turnPhase: "waiting" })),
      { text: COMPOSER_REASON_NEEDS_ANSWER, tone: "default", action: "reveal-request" });
    assert.deepEqual(composerReason(state({ turnPhase: "cancelRequested" })),
      { text: COMPOSER_REASON_CANCELLING, tone: "default" });
    assert.deepEqual(composerReason(state({ recoveryBlocked: true })),
      { text: COMPOSER_REASON_RECOVERY, tone: "warn" });
    assert.deepEqual(composerReason(state({ sessionReady: false })),
      { text: COMPOSER_REASON_WAITING_READY, tone: "default" });
  });

  it("applies precedence: recovery over cancelling, cancelling over waiting and working", () => {
    // Recovery wins every overlap, and keeps the warn tone.
    assert.deepEqual(composerReason(state({ recoveryBlocked: true, cancelling: true })),
      { text: COMPOSER_REASON_RECOVERY, tone: "warn" });
    assert.deepEqual(composerReason(state({ recoveryBlocked: true, turnPhase: "waiting" })),
      { text: COMPOSER_REASON_RECOVERY, tone: "warn" });
    assert.deepEqual(composerReason(state({ recoveryBlocked: true, turnPhase: "running" })),
      { text: COMPOSER_REASON_RECOVERY, tone: "warn" });
    // Cancelling (either source) beats the waiting-for-answer and working rows.
    assert.deepEqual(composerReason(state({ cancelling: true, turnPhase: "waiting" })),
      { text: COMPOSER_REASON_CANCELLING, tone: "default" });
    assert.deepEqual(composerReason(state({ cancelling: true, turnPhase: "running" })),
      { text: COMPOSER_REASON_CANCELLING, tone: "default" });
    assert.deepEqual(composerReason(state({ turnPhase: "cancelRequested", recoveryBlocked: true })),
      { text: COMPOSER_REASON_RECOVERY, tone: "warn" });
  });

  it("returns null when there is no reason (idle/ready, crash, overlay, non-active owner)", () => {
    assert.equal(composerReason(state({ turnPhase: "idle" })), null);
    // A plain running turn is named by the chat head's state chip, not here.
    assert.equal(composerReason(state({ turnPhase: "running" })), null);
    assert.equal(composerReason(state({ sessionReady: false, crashSeen: true })), null);
    assert.equal(composerReason(state({ sessionReady: false, loadOverlayUp: true })), null);
    assert.equal(composerReason(state({ owner: "replacement-selection" })), null);
    // Owner gating is total: even a blocking fact never lights the line.
    assert.equal(composerReason(state({ owner: "replacement-selection", recoveryBlocked: true })), null);
  });

  it("uses exact code points including U+2026, with no normalization", () => {
    assert.equal(COMPOSER_REASON_CANCELLING, "Cancelling\u2026");
    assert.equal(COMPOSER_REASON_WAITING_READY, "Waiting for the agent to become ready\u2026");
    assert.equal(COMPOSER_REASON_NEEDS_ANSWER, "Needs your answer above");
    assert.equal(COMPOSER_REASON_RECOVERY, "Context unavailable; choose recovery above");
    // U+2026 is one code point, not the three ASCII dots.
    assert.notEqual(COMPOSER_REASON_CANCELLING, "Cancelling...");
  });
});
