// Extracted from ./capturedOffline.test.ts by scripts/extract-r-tests.mjs — R-bucket tests only.
// Review, then: node scripts/test-tiers.mjs archive --bucket R
// 54-11 (FILE-05/FILE-06): the shell's local backstop for a captured command
// that cannot reach an open socket. Pure rows only — no DOM, no socket.
import assert from "node:assert/strict";
import { CAPTURED_CONTROL_SELECTORS } from "../src/webapp/capturedOffline.js";

const keys = (value: Record<string, unknown>): string[] => Object.keys(value).sort();

describe("captured offline backstop (54-11)", () => {

  it("gates only enabled Copy and Review diff controls", () => {
    assert.deepEqual([...CAPTURED_CONTROL_SELECTORS], [
      ".tool .disclosure .copy-btn:not(:disabled)",
      ".tool .diff-row .review-diff:not(:disabled)",
    ]);
  });
});
