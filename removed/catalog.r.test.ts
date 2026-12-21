// Extracted from ./catalog.test.ts by scripts/extract-r-tests.mjs — R-bucket tests only.
// Review, then: node scripts/test-tiers.mjs archive --bucket R
// AGT-01/AGT-02 (D-00): catalog merge over the single shipped default agent definition.

import assert from "node:assert";
import { DEFAULT_CATALOG } from "../src/discovery/catalog.js";

const logs: string[] = [];

describe("getCatalog", () => {
  beforeEach(() => logs.length = 0);

  it("DEFAULT_CATALOG is exactly the D-00 agent definition", () => {
    assert.deepStrictEqual(DEFAULT_CATALOG, { nobs: { command: "nobs", args: ["--acp"] } });
  });
});
