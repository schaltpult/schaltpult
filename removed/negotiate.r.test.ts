// Extracted from ./negotiate.test.ts by scripts/extract-r-tests.mjs — R-bucket tests only.
// Review, then: node scripts/test-tiers.mjs archive --bucket R
// V8 P: protocol negotiation branches — explicit versions, the one `auto`
// fallback, the per-definition cache (including a definition edit), and the
// clear explicit-v2 error. No child process: attempts are hand-built.

import assert from "node:assert/strict";
import { type ProtocolVersionCache } from "../src/protocol/negotiate.js";

describe("ProtocolVersionCache adapter shape", () => {
  it("a hand-built cache implements the structural interface", () => {
    const records = new Map<string, { version: 1 | 2; fellBackFromV2: boolean }>();
    const cache: ProtocolVersionCache = {
      negotiatedVersion: (agentName) => records.get(agentName),
      recordNegotiatedVersion: (agentName, _fingerprint, record) => {
        records.set(agentName, record);
      },
    };
    cache.recordNegotiatedVersion("a", "fp", { version: 2, fellBackFromV2: false });
    assert.deepEqual(cache.negotiatedVersion("a", "fp"), { version: 2, fellBackFromV2: false });
  });
});
