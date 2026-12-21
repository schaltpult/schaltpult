// Extracted from ./cloneBootstrap.test.ts by scripts/extract-r-tests.mjs — R-bucket tests only.
// Review, then: node scripts/test-tiers.mjs archive --bucket R
// 48-08 (TAB-03): the fragment classifier must keep a one-use clone ticket
// away from the bootstrap-token branch. A fragment is a clone request only on
// the exact, case-sensitive `clone=` prefix with a bounded base64url value.

import assert from "node:assert/strict";
import { parseFragment } from "../src/webapp/cloneBootstrap.js";

const TICKET_43 = "A".repeat(43);

describe("48-08 cloneBootstrap — fragment classification", () => {

  it("refuses an empty clone value", () => {
    assert.deepEqual(parseFragment("clone="), { kind: "invalid-clone" });
  });
});
