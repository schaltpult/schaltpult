// The one persisted-store inventory drives reset-all and shutdown; each store
// appears in exactly the phases its capabilities declare.

import assert from "node:assert/strict";
import {
  beginShutdownStores,
  createVersionedStores,
  drainStores,
  finishShutdownStores,
  flushStores,
  latchStores,
} from "../src/vscode/versionedStores.js";

function fixture() {
  const calls: string[] = [];
  const store = (name: string) => ({
    latch: () => { calls.push(`latch:${name}`); },
    flush: async () => { calls.push(`flush:${name}`); },
  });
  const stores = createVersionedStores({
    history: { latch: () => { calls.push("latch:history"); }, dispose: async () => { calls.push("dispose:history"); } },
    capabilityCache: store("capabilityCache"),
    optionsCache: store("optionsCache"),
    modelFavorites: store("modelFavorites"),
    promptHistory: store("promptHistory"),
    unsent: {
      latch: () => { calls.push("latch:unsent"); },
      close: async () => { calls.push("close:unsent"); },
      flush: async () => { calls.push("flush:unsent"); },
    },
    savedPrompts: store("savedPrompts"),
    permissionRules: store("permissionRules"),
    commandsCache: store("commandsCache"),
    consent: store("consent"),
    displayModes: { latch: () => { calls.push("latch:displayModes"); } },
    location: { latch: () => { calls.push("latch:location"); } },
    panel: {
      latchMessageDismissals: () => { calls.push("latch:panel"); },
      flushMessageDismissals: async () => { calls.push("flush:panel"); },
    },
  });
  return { calls, stores };
}

describe("versioned store inventory", () => {
  it("latches every store (including the reset-only ones)", () => {
    const { calls, stores } = fixture();
    latchStores(stores);
    assert.deepEqual(calls.slice().sort(), [
      "latch:capabilityCache", "latch:commandsCache", "latch:consent", "latch:displayModes",
      "latch:history", "latch:location", "latch:modelFavorites", "latch:optionsCache",
      "latch:panel", "latch:permissionRules", "latch:promptHistory", "latch:savedPrompts", "latch:unsent",
    ]);
  });

  it("drains exactly the flushable stores", async () => {
    const { calls, stores } = fixture();
    await drainStores(stores);
    assert.deepEqual(calls.slice().sort(), [
      "dispose:history", "flush:capabilityCache", "flush:commandsCache", "flush:consent",
      "flush:modelFavorites", "flush:optionsCache", "flush:panel", "flush:permissionRules",
      "flush:promptHistory", "flush:savedPrompts", "flush:unsent",
    ]);
  });

  it("shutdown begins unsent close, flushes, then finishes history last", async () => {
    const { calls, stores } = fixture();
    beginShutdownStores(stores);
    await flushStores(stores, (error) => { throw error; });
    assert.ok(calls.includes("close:unsent"));
    assert.ok(calls.indexOf("close:unsent") < calls.indexOf("flush:unsent"), "unsent close precedes its flush");
    calls.length = 0;
    await finishShutdownStores(stores, (error) => { throw error; });
    assert.deepEqual(calls, ["dispose:history"], "only history re-drains after chats retire");
  });

  it("flush failures reach the error callback and never reject the phase", async () => {
    const { stores } = fixture();
    const failing = { ...stores, consent: { flush: async () => { throw new Error("write failed"); } } };
    const errors: unknown[] = [];
    await flushStores(failing, (error) => errors.push(error));
    assert.equal(errors.length, 1);
    assert.match(String(errors[0]), /write failed/);
  });
});
