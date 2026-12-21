// Extracted from ./normalizeV2.test.ts by scripts/extract-r-tests.mjs — R-bucket tests only.
// Review, then: node scripts/test-tiers.mjs archive --bucket R
// V3: the pure v2 → normalized adapter. Every v2 session/update variant maps
// onto the protocol-neutral model with v2's explicit three-state patch rules
// (omitted = keep, null = clear, value = replace) and required-ID guards.

import assert from "node:assert/strict";
import { CLEAR, KEEP, set } from "../src/protocol/normalized.js";

const text = (value: string) => ({ type: "text", text: value });

describe("normalizeV2Update", () => {

  it("Patch<T> never uses T | null: keep/clear/set are the only states", () => {
    const kinds = [KEEP, CLEAR, set("v")].map((patch) => patch.kind);
    assert.deepEqual(kinds, ["keep", "clear", "set"]);
  });
});
