// Extracted from ./serverCatalog.test.ts by scripts/extract-r-tests.mjs — R-bucket tests only.
// Review, then: node scripts/test-tiers.mjs archive --bucket R
// 40-09-02: standalone catalog validation — literal argv, explicit config states.

import assert from "node:assert";
import { join } from "node:path";
import { defaultConfigPath } from "../src/server/config.js";

describe("readStandaloneCatalog", () => {

  it("defaultConfigPath points at ~/.config/schaltpult/agents.json", () => {
    assert.ok(defaultConfigPath().endsWith(join(".config", "schaltpult", "agents.json")));
  });
});
