// AGT-05 (Pitfall 4): agentInfo retention — last {name, version} reported per
// successful initialize, keyed by agentName, overwritten on reconnect.

import assert from "node:assert/strict";
import { createAgentInfoStore } from "../src/discovery/agentInfoStore.js";

describe("createAgentInfoStore", () => {
  it("update twice → snapshot has the latest record", () => {
    const store = createAgentInfoStore();
    store.update("demo-agent", { name: "demo-agent", version: "1.0.0" });
    store.update("demo-agent", { name: "demo-agent", version: "1.2.3" });
    assert.deepStrictEqual(store.snapshot(), { "demo-agent": { name: "demo-agent", version: "1.2.3" } });
    assert.deepStrictEqual(store.get("demo-agent"), { name: "demo-agent", version: "1.2.3" });
  });

  it("unknown key → undefined", () => {
    const store = createAgentInfoStore();
    assert.strictEqual(store.get("ghost"), undefined);
    assert.deepStrictEqual(store.snapshot(), {});
  });

  it("store survives chat teardown — no teardown hook exists (Pitfall 4)", () => {
    const store = createAgentInfoStore();
    store.update("demo-agent", { name: "demo-agent", version: "1.2.3" });
    // simulate chat teardown: nothing to call on the store
    assert.strictEqual(Object.keys(store).length, 3); // get/update/snapshot only
    assert.deepStrictEqual(store.get("demo-agent"), { name: "demo-agent", version: "1.2.3" });
  });

  it("snapshot returns copies — mutating a snapshot record leaves the store intact", () => {
    const store = createAgentInfoStore();
    store.update("demo-agent", { name: "demo-agent", version: "1.2.3" });
    const snap = store.snapshot();
    snap["demo-agent"].version = "tampered";
    delete snap["demo-agent"];
    assert.deepStrictEqual(store.get("demo-agent"), { name: "demo-agent", version: "1.2.3" });
  });
});
