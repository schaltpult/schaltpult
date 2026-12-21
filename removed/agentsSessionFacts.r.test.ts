// Extracted from ./agentsSessionFacts.test.ts by scripts/extract-r-tests.mjs — R-bucket tests only.
// Review, then: node scripts/test-tiers.mjs archive --bucket R
// 57 review WR-01/WR-02/WR-05, IN-01: the Agents session's fact propagation and
// bounded per-connection state, driven over the hand-built runtime harness.
import assert from "node:assert/strict";
import { createHarness } from "./support/agentsSessionHarness.js";

describe("agentsSession: refused names never become retained row state (57 WR-02)", () => {

  it("a refusal for an unlisted name is still answered with a forced snapshot", () => {
    const h = createHarness();
    h.session.refused("agents/refresh", { agentName: "ghost" });
    assert.equal(h.posts.at(-1), true);
  });
});
