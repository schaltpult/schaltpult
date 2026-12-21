// Extracted from ./historyStore.test.ts by scripts/extract-r-tests.mjs — R-bucket tests only.
// Review, then: node scripts/test-tiers.mjs archive --bucket R
// HIST-03/D-05 (plan 06-01 Task 1): the versioned session-metadata store —
// upsert idempotency, 50/agent cap, ≤120 firstPrompt/title caps, trailing-edge
// debounced persistence, defensive reads. Metadata only — never transcripts.

import assert from "node:assert/strict";
import { createHistoryStore, FIRST_PROMPT_CAP } from "../src/chat/historyStore.js";
import { memoryState } from "./support/memoryState.js";

function entry(n: number, agentName = "nobs", cwd = "/ws") {
  return {
    agentName,
    cwd,
    sessionId: `sess-${n}`,
    createdAt: n,
    lastActiveAt: n,
  };
}

// --- 06.3-12 (G-06.3-3): exact-match entry lookup for rung-3 titles ------

describe("historyStore: entryFor (06.3-12 rung-3 exact lookup)", () => {
  function titled() {
    const store = createHistoryStore(memoryState(), { flushMs: 5 });
    store.upsert({ agentName: "a", cwd: "/ws", sessionId: "s1", title: "Kept title" });
    store.upsert({ agentName: "a", cwd: "/ws", sessionId: "s2" }); // no title
    store.upsert({ agentName: "a", cwd: "/other", sessionId: "s1" });
    store.upsert({ agentName: "b", cwd: "/ws", sessionId: "s1" });
    store.dispose();
    return store;
  }

  it("an entry without a title returns the entry with title undefined (rung 3 falls through)", () => {
    const e = titled().entryFor("a", "/ws", "s2");
    assert.ok(e !== undefined);
    assert.equal(e!.title, undefined);
  });

  it("returned titles are already capped at FIRST_PROMPT_CAP (store-level cap holds)", () => {
    const store = createHistoryStore(memoryState(), { flushMs: 5 });
    store.upsert({
      agentName: "a", cwd: "/ws", sessionId: "s1",
      title: "y".repeat(FIRST_PROMPT_CAP + 30),
    });
    store.dispose();
    assert.equal(store.entryFor("a", "/ws", "s1")!.title!.length, FIRST_PROMPT_CAP);
  });
});
