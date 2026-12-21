// Extracted from ./agentInfoStore.test.ts by scripts/extract-r-tests.mjs — R-bucket tests only.
// Review, then: node scripts/test-tiers.mjs archive --bucket R
// AGT-05 (Pitfall 4): agentInfo retention — last {name, version} reported per
// successful initialize, keyed by agentName, overwritten on reconnect.

import assert from "node:assert/strict";
import { createAgentInfoStore } from "../src/discovery/agentInfoStore.js";

describe("createAgentInfoStore", () => {

  it("separate agents are retained independently", () => {
    const store = createAgentInfoStore();
    store.update("nobs", { name: "nobs", version: "1.2.3" });
    store.update("other", { name: "Other Agent", version: "0.9.0" });
    assert.deepStrictEqual(store.snapshot(), {
      nobs: { name: "nobs", version: "1.2.3" },
      other: { name: "Other Agent", version: "0.9.0" },
    });
  });
});
