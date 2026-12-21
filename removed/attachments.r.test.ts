// Extracted from ./attachments.test.ts by scripts/extract-r-tests.mjs — R-bucket tests only.
// Review, then: node scripts/test-tiers.mjs archive --bucket R
// ATT-01 (09-01 Task 1 — tracer): the host attachment path end-to-end.
// linkBlock shape is pinned against the SDK ContentBlock contract; the
// end-to-end case drives the REAL compiled panel: chat/attach → injected
// native picker → per-chat host draft → chat/send with opaque ids → the
// mock agent's session/prompt frames carrying resource_link blocks.

import assert from "node:assert/strict";
import { INLINE_MAX_BYTES, INLINE_TOTAL_MAX_BYTES } from "../src/attachments/blockBuilder.js";

describe("blockBuilder embed path (09-03 — D9-1/D9-2)", () => {
  const encoder = new TextEncoder();

  it("exports the D9-2 caps; total embed budget stays far below the 32 MiB SDK cap", () => {
    assert.equal(INLINE_MAX_BYTES, 2 * 1024 * 1024);
    assert.equal(INLINE_TOTAL_MAX_BYTES, 8 * 1024 * 1024);
    assert.ok(INLINE_TOTAL_MAX_BYTES < (32 * 1024 * 1024) / 2);
  });
});
