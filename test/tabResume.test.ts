import { strict as assert } from "node:assert";
import { createTabContextStore } from "../src/server/tabContext.js";
import { decideResume } from "../src/server/tabResume.js";

const owner = (tabId: string) => ({ tabId, notifySuperseded() {}, deliverReceipt() {} });

describe("tab resume decision", () => {
  it("resumes a known token whose connection detached", () => {
    const store = createTabContextStore({ projectId: "p-1" });
    const context = store.mint();
    const source = owner("tab-a");
    store.attach(context.token, source);
    store.detach(context.token, source);
    assert.deepEqual(decideResume(store.resumeInputs(context.token, "p-1")), { kind: "resume" });
  });

  it("resumes a still-live owner when the beacon was recorded after the attach", () => {
    const store = createTabContextStore({ projectId: "p-1" });
    const context = store.mint();
    store.attach(context.token, owner("tab-a"));
    assert.equal(store.markPagehide(context.token), true);
    assert.deepEqual(decideResume(store.resumeInputs(context.token, "p-1")), { kind: "resume" });
  });

  it("treats a live owner without a beacon as a native duplicate", () => {
    const store = createTabContextStore({ projectId: "p-1" });
    const context = store.mint();
    store.attach(context.token, owner("tab-a"));
    assert.deepEqual(decideResume(store.resumeInputs(context.token, "p-1")), { kind: "fresh", reason: "duplicate" });
  });

  it("does not count a beacon that the latest attach already consumed", () => {
    const store = createTabContextStore({ projectId: "p-1" });
    const context = store.mint();
    store.attach(context.token, owner("tab-a"));
    store.markPagehide(context.token);
    store.attach(context.token, owner("tab-b"));
    const inputs = store.resumeInputs(context.token, "p-1");
    assert.equal(inputs.beaconRecorded, false);
    assert.deepEqual(decideResume(inputs), { kind: "fresh", reason: "duplicate" });
  });

  it("reports an unknown token or a foreign project claim without disclosing context", () => {
    const store = createTabContextStore({ projectId: "p-1" });
    const context = store.mint();
    const unknown = store.resumeInputs("neverMintedTokenValue1", "p-1");
    assert.deepEqual(unknown, { known: false, evicted: false, ownerLive: false, beaconRecorded: false, projectMatches: false });
    assert.deepEqual(decideResume(unknown), { kind: "fresh", reason: "unknown" });
    const foreign = store.resumeInputs(context.token, "p-2");
    assert.deepEqual(foreign, { known: false, evicted: false, ownerLive: false, beaconRecorded: false, projectMatches: false });
    assert.ok(Object.values(foreign).every(value => typeof value === "boolean"));
    assert.deepEqual(decideResume(foreign), { kind: "fresh", reason: "unknown" });
  });

  it("refuses to mark an unknown token resumable and creates nothing", () => {
    const store = createTabContextStore({ projectId: "p-1" });
    assert.equal(store.markPagehide("neverMintedTokenValue2"), false);
    assert.equal(store.get("neverMintedTokenValue2"), undefined);
    assert.equal(store.resumeInputs("neverMintedTokenValue2", "p-1").known, false);
  });
});
