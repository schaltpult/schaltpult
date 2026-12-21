// Extracted from ./resumeInstall.test.ts by scripts/extract-r-tests.mjs — R-bucket tests only.
// Review, then: node scripts/test-tiers.mjs archive --bucket R
// 49-13 (D-06/D-10, UI-SPEC §7.5): the resume install's browser-owned rules —
// local-newer-wins draft reconciliation and the per-root revision handoff.
// Pure modules; the composition root owns the DOM and the wire.

import assert from "node:assert/strict";
import { createLocalDraft } from "../src/webapp/resumeInstall.js";

describe("resumeInstall (49-13)", () => {
  describe("createLocalDraft", () => {

    it("accepts the host draft when it carries none and nothing local is pending", () => {
      const draft = createLocalDraft();
      draft.connectionLost();
      assert.deepEqual(draft.reconcile("c", {}), { kind: "accept-server" });
    });
  });
});
