// Extracted from ./ackPredicate.test.ts by scripts/extract-r-tests.mjs — R-bucket tests only.
// Review, then: node scripts/test-tiers.mjs archive --bucket R
// 48-04: the locked acknowledgment predicate and interaction gate, pure over
// measured inputs (UI-SPEC §10.3-§10.6, RESEARCH §8.3). No DOM, no transport.

import assert from "node:assert/strict";
import { visibleRatio } from "../src/webapp/ackGate.js";

const rect = (left: number, top: number, width: number, height: number) => ({ left, top, width, height });
const viewport = (left: number, top: number, width: number, height: number) => ({ left, top, width, height });

describe("48-04 ack geometry — visibleRatio(rect, viewport)", () => {

  it("reports 1 when the viewport is larger than the rendered area on every side", () => {
    assert.equal(visibleRatio(rect(50, 50, 40, 20), viewport(-100, -100, 1000, 1000)), 1);
  });
});
