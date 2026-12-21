// 8F3 (R-3): the shared agent-definition vocabulary extracted from main.ts.
// No DOM: these are the words the launcher, configuration and settings agree on.

import assert from "node:assert/strict";
import { GLOBAL_FACTS_KEY } from "../src/webapp/globalFacts.js";

describe("webapp configuration leaves", () => {

  it("keeps the project-less facts key", () => {
    assert.equal(GLOBAL_FACTS_KEY, ":global");
  });
});
