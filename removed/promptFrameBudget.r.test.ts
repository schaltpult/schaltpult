// Extracted from ./promptFrameBudget.test.ts by scripts/extract-r-tests.mjs — R-bucket tests only.
// Review, then: node scripts/test-tiers.mjs archive --bucket R
// FIX-19 (29-02): the exact serialized session/prompt frame budget. The gate
// measures the full JSON-RPC request (plus newline), rejects the whole prompt
// before session/new or session/prompt, and leaves the draft and chips intact.

import assert from "node:assert/strict";
import { PromptTooLargeError } from "../src/attachments/promptBudget.js";

const MIB = 1024 * 1024;

describe("promptFrameBytes measures the exact serialized frame (FIX-19)", () => {

  it("uses one decimal place over 1024-based MiB with the literal 32 MiB limit", () => {
    const frameBytes = Math.round(33.44 * MIB);
    const error = new PromptTooLargeError(frameBytes);
    assert.equal(error.frameBytes, frameBytes);
    assert.equal(
      error.message,
      `this prompt is too large to send (${(frameBytes / MIB).toFixed(1)} MiB; the limit is 32 MiB). Remove or shrink an attachment and try again.`,
    );
    assert.match(error.message, /\(33\.4 MiB; the limit is 32 MiB\)/);
  });
});
