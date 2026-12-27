// 54-01 Task 1: bounded, owner-bound, expiring opaque host token store.
// A handle is a capability; possession alone never yields a captured body.

import assert from "node:assert/strict";
import {
  createCapturedBodyStore,
  type CapturedBodyOwner,
} from "../src/host/capturedBodyStore.js";

function owner(overrides: Partial<CapturedBodyOwner> = {}): CapturedBodyOwner {
  return {
    tabId: "tab-1",
    chatId: "chat-1",
    toolCallId: "tool-1",
    field: "output",
    ...overrides,
  };
}

function store(opts: { maxEntries?: number; ttlMs?: number; start?: number } = {}) {
  let clock = opts.start ?? 1_000;
  let counter = 0;
  const s = createCapturedBodyStore({
    maxEntries: opts.maxEntries,
    ttlMs: opts.ttlMs,
    now: () => clock,
    randomId: () => `handle-${++counter}`,
  });
  return {
    store: s,
    advance(ms: number) {
      clock += ms;
    },
    clock: () => clock,
  };
}

const BODY = "line A\n---\nline B";

describe("captured body token store (54-01)", () => {
  it("mints an opaque handle and resolves the exact stored body for its owner twice", () => {
    const t = store();
    const minted = t.store.mint(owner(), BODY);
    assert.equal(typeof minted, "string");
    assert.ok(minted.length > 0, "handle is a non-empty opaque string");
    assert.deepEqual(t.store.resolve(minted, owner()), { ok: true, text: BODY });
    assert.deepEqual(t.store.resolve(minted, owner()), { ok: true, text: BODY });
  });

  it("refuses a foreign owner with a typed stale result and no text", () => {
    const t = store();
    const handle = t.store.mint(owner(), "secret body");
    for (const foreign of [
      owner({ tabId: "tab-2" }),
      owner({ chatId: "chat-2" }),
      owner({ toolCallId: "tool-2" }),
      owner({ field: "input" }),
    ]) {
      const out = t.store.resolve(handle, foreign);
      assert.deepEqual(out, { ok: false, reason: "stale" });
      assert.equal(JSON.stringify(out).includes("secret body"), false);
    }
  });

  it("evicts oldest-first past maxEntries and refuses the evicted handle", () => {
    const t = store({ maxEntries: 3 });
    const h1 = t.store.mint(owner({ toolCallId: "t1" }), "first");
    const h2 = t.store.mint(owner({ toolCallId: "t2" }), "second");
    const h3 = t.store.mint(owner({ toolCallId: "t3" }), "third");
    const h4 = t.store.mint(owner({ toolCallId: "t4" }), "fourth");
    assert.deepEqual(t.store.resolve(h1, owner({ toolCallId: "t1" })), { ok: false, reason: "stale" });
    assert.deepEqual(t.store.resolve(h2, owner({ toolCallId: "t2" })), { ok: true, text: "second" });
    assert.deepEqual(t.store.resolve(h3, owner({ toolCallId: "t3" })), { ok: true, text: "third" });
    assert.deepEqual(t.store.resolve(h4, owner({ toolCallId: "t4" })), { ok: true, text: "fourth" });
  });

  it("expires a handle after its TTL with a typed stale result", () => {
    const t = store({ ttlMs: 1_000 });
    const handle = t.store.mint(owner(), "expiring");
    t.advance(999);
    assert.deepEqual(t.store.resolve(handle, owner()), { ok: true, text: "expiring" });
    t.advance(1);
    assert.deepEqual(t.store.resolve(handle, owner()), { ok: false, reason: "stale" });
  });

  it("dropConnection invalidates every handle of that tab only", () => {
    const t = store();
    const h1 = t.store.mint(owner({ tabId: "tab-1", toolCallId: "a" }), "a");
    const h2 = t.store.mint(owner({ tabId: "tab-1", toolCallId: "b" }), "b");
    const h3 = t.store.mint(owner({ tabId: "tab-2", toolCallId: "c" }), "c");
    t.store.dropConnection("tab-1");
    assert.deepEqual(t.store.resolve(h1, owner({ tabId: "tab-1", toolCallId: "a" })), { ok: false, reason: "stale" });
    assert.deepEqual(t.store.resolve(h2, owner({ tabId: "tab-1", toolCallId: "b" })), { ok: false, reason: "stale" });
    assert.deepEqual(t.store.resolve(h3, owner({ tabId: "tab-2", toolCallId: "c" })), { ok: true, text: "c" });
  });

  it("accepts the default crypto-grade id source and bounded defaults", () => {
    const s = createCapturedBodyStore({ now: () => 1 });
    const a = s.mint(owner(), "one");
    const b = s.mint(owner(), "two");
    assert.notEqual(a, b);
    assert.ok(a.length >= 22, "default handle uses >=128 bits of randomness");
    assert.deepEqual(s.resolve(a, owner()), { ok: true, text: "one" });
  });
});
