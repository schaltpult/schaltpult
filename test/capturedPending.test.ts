// 54-08 (WR-03): the renderer's pending captured-body store is bounded and
// explicit; every prune site in chatMount is measured against these rows.
import assert from "node:assert/strict";
import {
  MAX_PENDING_CAPTURED_BODIES,
  PendingCapturedBodies,
  type PendingCapturedEntry,
} from "../src/webview/capturedPending.js";

function entry(n: number): PendingCapturedEntry {
  return { kind: "diff", chatId: "c1", toolCallId: `call_${n}`, diffIndex: 0 };
}

describe("pending captured bodies store (54-08)", () => {
  it("arms up to the 32-entry cap and evicts the oldest token on the 33rd", () => {
    const store = new PendingCapturedBodies();
    const count = MAX_PENDING_CAPTURED_BODIES + 1;
    for (let i = 0; i < count; i++) store.arm(`tok_${i}`, entry(i));
    assert.equal(store.size, MAX_PENDING_CAPTURED_BODIES, "the store holds the cap");
    assert.equal(store.get("tok_0"), undefined, "the oldest token was evicted");
    assert.equal(store.get("tok_1")?.toolCallId, "call_1", "the next-oldest survives");
    assert.equal(store.get(`tok_${count - 1}`)?.toolCallId, `call_${count - 1}`, "the newest is retained");
  });

  it("take returns the entry and deletes it", () => {
    const store = new PendingCapturedBodies();
    store.arm("tok_1", entry(1));
    assert.deepEqual(store.take("tok_1"), entry(1), "the entry comes back");
    assert.equal(store.size, 0, "and is gone afterwards");
    assert.equal(store.take("tok_1"), undefined, "a second take finds nothing");
  });

  it("dropWhere removes only matching entries", () => {
    const store = new PendingCapturedBodies();
    store.arm("tok_1", entry(1));
    store.arm("tok_2", entry(2));
    store.arm("tok_3", entry(3));
    store.dropWhere((value) => value.toolCallId === "call_2");
    assert.equal(store.size, 2, "one entry dropped");
    assert.equal(store.get("tok_2"), undefined, "the matching token is gone");
    assert.equal(store.get("tok_1")?.toolCallId, "call_1", "non-matching survivors");
    assert.equal(store.get("tok_3")?.toolCallId, "call_3", "non-matching survivors");
  });

  it("clear empties the store and size reports the live count", () => {
    const store = new PendingCapturedBodies();
    assert.equal(store.size, 0, "empty at construction");
    store.arm("tok_1", entry(1));
    store.arm("tok_2", entry(2));
    assert.equal(store.size, 2, "size tracks every arm");
    store.clear();
    assert.equal(store.size, 0, "clear removes everything");
    assert.equal(store.get("tok_1"), undefined, "no entry survives clear");
  });
});
