// Extracted from ./chatApplication.test.ts by scripts/extract-r-tests.mjs — R-bucket tests only.
// Review, then: node scripts/test-tiers.mjs archive --bucket R
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { join } from "node:path";

describe("chat application composition", () => {
  it("exposes the shared application factory", () => {
    assert.equal(existsSync(join(__dirname, "../src/application/chatApplication.js")), true);
  });
});
