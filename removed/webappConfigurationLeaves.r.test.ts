// Extracted from ./webappConfigurationLeaves.test.ts by scripts/extract-r-tests.mjs — R-bucket tests only.
// Review, then: node scripts/test-tiers.mjs archive --bucket R
// 8F3 (R-3): the shared agent-definition vocabulary extracted from main.ts.
// No DOM: these are the words the launcher, configuration and settings agree on.

import assert from "node:assert/strict";
import { SCOPE_LABELS } from "../src/webapp/scopeLabels.js";

describe("webapp configuration leaves", () => {
  it("labels every agent-definition scope in the shared words", () => {
    assert.deepEqual(SCOPE_LABELS, {
      "built-in": "Built-in",
      global: "Global",
      project: "This project",
      default: "Default",
    });
  });
});
