// V8 P: capability-cache format v2 — a version 1 payload reads as "no version
// known" and upgrades on write; malformed protocol/agent entries are dropped
// alone and never throw.

import assert from "node:assert/strict";
import {
  CAPABILITY_CACHE_STORAGE_KEY,
  CAPABILITY_CACHE_VERSION,
  createCapabilityCache,
} from "../src/discovery/capabilityCache.js";
import type { WorkspaceStateLike } from "../src/discovery/consent.js";

function seeded(value: unknown): WorkspaceStateLike & { written(): unknown } {
  const store = new Map<string, unknown>();
  store.set(CAPABILITY_CACHE_STORAGE_KEY, structuredClone(value));
  return {
    get: (key) => store.get(key),
    update: (key, next) => {
      store.set(key, structuredClone(next));
    },
    written: () => store.get(CAPABILITY_CACHE_STORAGE_KEY),
  };
}

const V1 = {
  version: 1,
  agents: { "demo-agent": { sessionList: true, loadSession: true, sessionResume: false } },
};

describe("capabilityCache format v2 (V8)", () => {
  it("reads a version 1 payload and reports no version known", () => {
    const cache = createCapabilityCache(seeded(V1));
    assert.deepEqual(cache.get("demo-agent"), { sessionList: true, loadSession: true, sessionResume: false });
    assert.equal(cache.negotiatedVersion("demo-agent", "fp"), undefined);
  });

  it("upgrades a version 1 payload on the next write, keeping the agent record", () => {
    const state = seeded(V1);
    const cache = createCapabilityCache(state);
    cache.recordNegotiatedVersion("demo-agent", "fp", { version: 2, fellBackFromV2: false });
    const written = state.written() as { version: number; agents: unknown; protocols: unknown };
    assert.equal(written.version, CAPABILITY_CACHE_VERSION);
    assert.deepEqual(written.agents, V1.agents);
    assert.deepEqual(written.protocols, { "demo-agent": { fingerprint: "fp", version: 2, fellBackFromV2: false } });
  });

  it("round-trips a version 2 payload through a fresh instance", () => {
    const state = seeded(V1);
    const first = createCapabilityCache(state);
    first.recordNegotiatedVersion("demo-agent", "fp", { version: 1, fellBackFromV2: true });
    const second = createCapabilityCache(state);
    assert.deepEqual(second.negotiatedVersion("demo-agent", "fp"), { version: 1, fellBackFromV2: true });
    assert.equal(second.negotiatedVersion("demo-agent", "other"), undefined, "fingerprint mismatch is a miss");
  });

  it("drops a malformed protocol entry alone; capability records still read", () => {
    const state = seeded({
      version: 2,
      agents: {
        good: { sessionList: true, loadSession: false, sessionResume: true },
        bad: { sessionList: "yes", loadSession: true, sessionResume: true },
      },
      protocols: {
        good: { fingerprint: "fp", version: 2, fellBackFromV2: false },
        badVersion: { fingerprint: "fp", version: 9, fellBackFromV2: false },
        badFingerprint: { fingerprint: 7, version: 2, fellBackFromV2: false },
        badFallback: { fingerprint: "fp", version: 2, fellBackFromV2: "yes" },
      },
    });
    const cache = createCapabilityCache(state);
    assert.deepEqual(cache.get("good"), { sessionList: true, loadSession: false, sessionResume: true });
    assert.equal(cache.get("bad"), undefined, "a garbage agent entry is dropped");
    assert.deepEqual(cache.negotiatedVersion("good", "fp"), { version: 2, fellBackFromV2: false });
    for (const name of ["badVersion", "badFingerprint", "badFallback"]) {
      assert.equal(cache.negotiatedVersion(name, "fp"), undefined, `${name} is dropped`);
    }
  });

  it("garbage document shapes read as empty and stay writable", () => {
    for (const garbage of [
      "junk",
      null,
      { version: 3, agents: {}, protocols: {} },
      { version: 2, agents: "nope", protocols: {} },
      { version: 2, agents: {}, protocols: "nope" },
    ]) {
      const state = seeded(garbage);
      const cache = createCapabilityCache(state);
      assert.equal(cache.get("demo-agent"), undefined, `discarded: ${JSON.stringify(garbage)}`);
      assert.equal(cache.negotiatedVersion("demo-agent", "fp"), undefined);
      cache.update("demo-agent", { sessionList: true, loadSession: false, sessionResume: false });
      assert.deepEqual(cache.get("demo-agent"), { sessionList: true, loadSession: false, sessionResume: false });
    }
  });

  it("a malformed protocol write is ignored, never persisted", () => {
    const state = seeded(V1);
    const cache = createCapabilityCache(state);
    cache.recordNegotiatedVersion("demo-agent", "fp", { version: 7 as unknown as 1, fellBackFromV2: false });
    assert.deepEqual(state.written(), V1, "no write and no bogus entry");
  });
});
