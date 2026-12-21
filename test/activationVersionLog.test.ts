// FIX-10: the Schaltpult channel identifies the running build on activation.
// Driven through the real compiled extension so the line is observed where
// users and support look for it.

import assert from "node:assert/strict";
import { createSessionDiscoveryHarness } from "./support/sessionDiscoveryHarness.js";

describe("activation version log", () => {
  it("writes the packaged build version to the Schaltpult channel", async () => {
    const h = createSessionDiscoveryHarness();
    h.activate();
    try {
      const versionLine = h.logs.find((line) => /^\d{4}-\d{2}-\d{2}T\S+Z \[info\] Schaltpult 0\.0\.0-test$/.test(line));
      assert.ok(
        versionLine,
        `expected the formatted version line, got: ${JSON.stringify(h.logs)}`,
      );
    } finally {
      await h.deactivate();
    }
  });
});
