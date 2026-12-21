// Extracted from ./childRecoveryCopy.test.ts by scripts/extract-r-tests.mjs — R-bucket tests only.
// Review, then: node scripts/test-tiers.mjs archive --bucket R
// 56-09 (SUB-11/SUB-12, UI-SPEC §13.4): the pure host sentence composer for
// the browser's child-recovery carrier. Every sentence is literal and is
// printed verbatim by the renderer; the composer owns the failed-restore
// parenthesis and the bounds that keep host-supplied text bounded.
import assert from "node:assert/strict";
import { composeChildRecovery } from "../src/host/childRecoveryCopy.js";

describe("child recovery copy", () => {

  it("returns the exact retired sentence", () => {
    assert.equal(
      composeChildRecovery({ kind: "retired" }),
      "This subagent is no longer available. Open an ancestor to choose another conversation.",
    );
  });
});
