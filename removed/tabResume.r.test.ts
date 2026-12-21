// Extracted from ./tabResume.test.ts by scripts/extract-r-tests.mjs — R-bucket tests only.
// Review, then: node scripts/test-tiers.mjs archive --bucket R
import { strict as assert } from "node:assert";
import { createTabContextStore } from "../src/server/tabContext.js";
import { decideResume } from "../src/server/tabResume.js";

const owner = (tabId: string) => ({ tabId, notifySuperseded() {}, deliverReceipt() {} });

describe("tab resume decision", () => {

  it("resumes a context with no live owner even without a beacon", () => {
    const store = createTabContextStore({ projectId: "p-1" });
    const context = store.mint();
    assert.deepEqual(decideResume(store.resumeInputs(context.token, "p-1")), { kind: "resume" });
  });

  it("classifies by sequence order, not by wall-clock time", () => {
    const store = createTabContextStore({ projectId: "p-1" });
    const context = store.mint();
    // Both orders run back-to-back in the same millisecond; the store has no clock.
    store.attach(context.token, owner("tab-a"));
    store.markPagehide(context.token);
    assert.deepEqual(decideResume(store.resumeInputs(context.token, "p-1")), { kind: "resume" });
    store.attach(context.token, owner("tab-b"));
    assert.deepEqual(decideResume(store.resumeInputs(context.token, "p-1")), { kind: "fresh", reason: "duplicate" });
  });

  it("consumes exactly one beacon per attach across repeated resumes", () => {
    const store = createTabContextStore({ projectId: "p-1" });
    const context = store.mint();
    store.attach(context.token, owner("tab-a"));
    store.markPagehide(context.token);
    assert.deepEqual(decideResume(store.resumeInputs(context.token, "p-1")), { kind: "resume" });
    store.attach(context.token, owner("tab-b"));
    assert.equal(store.resumeInputs(context.token, "p-1").beaconRecorded, false);
    store.markPagehide(context.token);
    assert.deepEqual(decideResume(store.resumeInputs(context.token, "p-1")), { kind: "resume" });
    store.attach(context.token, owner("tab-c"));
    assert.deepEqual(decideResume(store.resumeInputs(context.token, "p-1")), { kind: "fresh", reason: "duplicate" });
  });
});
