// Extracted from ./capturedBodyStore.test.ts by scripts/extract-r-tests.mjs — R-bucket tests only.
// Review, then: node scripts/test-tiers.mjs archive --bucket R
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

describe("captured body token store (54-01)", () => {

  it("stores and resolves a raw body unchanged", () => {
    const t = store();
    const handle = t.store.mint(owner({ side: { kind: "raw", field: "output" } }), { kind: "raw", text: "captured output" });
    assert.deepEqual(
      t.store.resolve(handle, owner({ side: { kind: "raw", field: "output" } })),
      { ok: true, body: { kind: "raw", text: "captured output" } },
    );
  });
});
