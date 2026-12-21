// Extracted from ./optionsCache.test.ts by scripts/extract-r-tests.mjs — R-bucket tests only.
// Review, then: node scripts/test-tiers.mjs archive --bucket R
// HIST-07 (plan 06-04 Task 1): the per-agent options snapshot cache over
// workspaceState — versioned envelope, cleared-when-empty, no-op on identical
// snapshots, defensive reads (T-6-09). Pure/vscode-free like historyStore.

import assert from "node:assert/strict";
import { createOptionsCache } from "../src/chat/optionsCache.js";
import type { SessionOptionsView } from "../src/domain/acpProjection.js";
import { memoryState } from "./support/memoryState.js";

const CONFIG_VIEW: SessionOptionsView = {
  source: "configOptions",
  options: [{
    id: "mode", name: "Mode", category: "mode", currentValue: "a",
    values: [{ value: "a", label: "Ask" }, { value: "b", label: "Build" }],
  }],
};
const MODES_VIEW: SessionOptionsView = {
  source: "modes",
  currentId: "m1",
  available: [{ id: "m1", name: "Plan" }],
};

describe("optionsCache (HIST-07)", () => {

  it("entries are keyed per agentName only — never per cwd", () => {
    const state = memoryState();
    const cache = createOptionsCache(state);
    cache.update("nobs", CONFIG_VIEW);
    cache.update("claude", MODES_VIEW);
    assert.deepEqual(cache.get("nobs"), CONFIG_VIEW);
    assert.deepEqual(cache.get("claude"), MODES_VIEW);
  });
});
