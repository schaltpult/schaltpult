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
    side: { kind: "diff", diffIndex: 0 },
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

const DIFF_BODY = { kind: "diff" as const, oldText: "const old = 1;", newText: "const changed = 2;" };

describe("captured body token store (54-01)", () => {
  it("mints an opaque handle and resolves the exact stored body for its owner twice", () => {
    const t = store();
    const minted = t.store.mint(owner(), DIFF_BODY);
    assert.equal(typeof minted, "string");
    assert.ok(minted.length > 0, "handle is a non-empty opaque string");
    assert.deepEqual(t.store.resolve(minted, owner()), { ok: true, body: DIFF_BODY });
    assert.deepEqual(t.store.resolve(minted, owner()), { ok: true, body: DIFF_BODY });
  });

  it("keeps separator-bearing and empty sides distinct and verbatim", () => {
    const t = store();
    const body = { kind: "diff" as const, oldText: "line A\n---\nOLD-SECRET", newText: "NEW-VALUE" };
    const handle = t.store.mint(owner(), body);
    assert.deepEqual(t.store.resolve(handle, owner()), { ok: true, body });
    const empty = t.store.mint(owner({ side: { kind: "diff", diffIndex: 1 } }), { kind: "diff", oldText: "", newText: "created" });
    assert.deepEqual(t.store.resolve(empty, owner({ side: { kind: "diff", diffIndex: 1 } })), { ok: true, body: { kind: "diff", oldText: "", newText: "created" } });
    const fresh = t.store.mint(owner({ side: { kind: "diff", diffIndex: 2 } }), { kind: "diff", oldText: null, newText: "created" });
    assert.deepEqual(t.store.resolve(fresh, owner({ side: { kind: "diff", diffIndex: 2 } })), { ok: true, body: { kind: "diff", oldText: null, newText: "created" } });
  });

  it("never collides across 10^4 mints", () => {
    let n = 0;
    const random = () => {
      n += 1;
      return `token-${n.toString(16).padStart(8, "0")}`;
    };
    const s = createCapturedBodyStore({ now: () => 1, randomId: random, maxEntries: 20_000 });
    const seen = new Set<string>();
    for (let i = 0; i < 10_000; i += 1) {
      const handle = s.mint(owner({ toolCallId: `t${i}` }), { kind: "raw", text: `body ${i}` });
      assert.equal(seen.has(handle), false, `duplicate handle ${handle}`);
      seen.add(handle);
    }
    assert.equal(seen.size, 10_000);
  });

  it("refuses a foreign owner with a typed stale result and no text", () => {
    const t = store();
    const handle = t.store.mint(owner(), { kind: "raw", text: "secret body" });
    for (const foreign of [
      owner({ tabId: "tab-2" }),
      owner({ chatId: "chat-2" }),
      owner({ toolCallId: "tool-2" }),
      owner({ side: { kind: "diff", diffIndex: 1 } }),
      owner({ side: { kind: "raw", field: "input" } }),
    ]) {
      const out = t.store.resolve(handle, foreign);
      assert.deepEqual(out, { ok: false, reason: "stale" });
      assert.equal(JSON.stringify(out).includes("secret body"), false);
    }
  });

  it("evicts oldest-first past maxEntries and refuses the evicted handle", () => {
    const t = store({ maxEntries: 3 });
    const h1 = t.store.mint(owner({ toolCallId: "t1" }), { kind: "raw", text: "first" });
    const h2 = t.store.mint(owner({ toolCallId: "t2" }), { kind: "raw", text: "second" });
    const h3 = t.store.mint(owner({ toolCallId: "t3" }), { kind: "raw", text: "third" });
    const h4 = t.store.mint(owner({ toolCallId: "t4" }), { kind: "raw", text: "fourth" });
    assert.deepEqual(t.store.resolve(h1, owner({ toolCallId: "t1" })), { ok: false, reason: "stale" });
    assert.deepEqual(t.store.resolve(h2, owner({ toolCallId: "t2" })), { ok: true, body: { kind: "raw", text: "second" } });
    assert.deepEqual(t.store.resolve(h3, owner({ toolCallId: "t3" })), { ok: true, body: { kind: "raw", text: "third" } });
    assert.deepEqual(t.store.resolve(h4, owner({ toolCallId: "t4" })), { ok: true, body: { kind: "raw", text: "fourth" } });
  });

  it("expires a handle after its TTL with a typed stale result", () => {
    const t = store({ ttlMs: 1_000 });
    const handle = t.store.mint(owner(), { kind: "raw", text: "expiring" });
    t.advance(999);
    assert.deepEqual(t.store.resolve(handle, owner()), { ok: true, body: { kind: "raw", text: "expiring" } });
    t.advance(1);
    assert.deepEqual(t.store.resolve(handle, owner()), { ok: false, reason: "stale" });
  });

  it("dropConnection invalidates every handle of that tab only", () => {
    const t = store();
    const h1 = t.store.mint(owner({ tabId: "tab-1", toolCallId: "a" }), { kind: "raw", text: "a" });
    const h2 = t.store.mint(owner({ tabId: "tab-1", toolCallId: "b" }), { kind: "raw", text: "b" });
    const h3 = t.store.mint(owner({ tabId: "tab-2", toolCallId: "c" }), { kind: "raw", text: "c" });
    t.store.dropConnection("tab-1");
    assert.deepEqual(t.store.resolve(h1, owner({ tabId: "tab-1", toolCallId: "a" })), { ok: false, reason: "stale" });
    assert.deepEqual(t.store.resolve(h2, owner({ tabId: "tab-1", toolCallId: "b" })), { ok: false, reason: "stale" });
    assert.deepEqual(t.store.resolve(h3, owner({ tabId: "tab-2", toolCallId: "c" })), { ok: true, body: { kind: "raw", text: "c" } });
  });

  it("accepts the default crypto-grade id source and bounded defaults", () => {
    const s = createCapturedBodyStore({ now: () => 1 });
    const a = s.mint(owner(), { kind: "raw", text: "one" });
    const b = s.mint(owner(), { kind: "raw", text: "two" });
    assert.notEqual(a, b);
    assert.ok(a.length >= 22, "default handle uses >=128 bits of randomness");
    assert.deepEqual(s.resolve(a, owner()), { ok: true, body: { kind: "raw", text: "one" } });
  });
});
