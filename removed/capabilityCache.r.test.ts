// Extracted from ./capabilityCache.test.ts by scripts/extract-r-tests.mjs — R-bucket tests only.
// Review, then: node scripts/test-tiers.mjs archive --bucket R
// D-00/D-05 (plan 06-01 Task 1): the persisted per-agent session-capability
// cache — versioned {version, agents} shape, immediate overwrite on a fresh
// contradicting initialize, defensive reads.

import assert from "node:assert/strict";
import {
  createCapabilityCache,
  CAPABILITY_CACHE_STORAGE_KEY,
} from "../src/discovery/capabilityCache.js";
import { memoryState } from "./support/memoryState.js";

describe("capabilityCache (D-00, D-05)", () => {

  it("garbage / unknown-version stored shapes are discarded and rebuilt without throwing (T-6-01)", () => {
    for (const garbage of [
      "junk",
      { version: 7, agents: { nobs: { sessionList: true, loadSession: true, sessionResume: true } } },
      { version: 1, agents: { nobs: { sessionList: "yes", loadSession: true, sessionResume: true } } },
      { version: 1, agents: "nope" },
      null,
    ]) {
      const state = memoryState();
      (state as unknown as { update(k: string, v: unknown): void }).update(CAPABILITY_CACHE_STORAGE_KEY, garbage);
      const cache = createCapabilityCache(state);
      assert.equal(cache.get("nobs"), undefined, `discarded: ${JSON.stringify(garbage)}`);
      cache.update("nobs", { sessionList: true, loadSession: false, sessionResume: false });
      assert.deepEqual(cache.get("nobs"), { sessionList: true, loadSession: false, sessionResume: false });
    }
  });
});
