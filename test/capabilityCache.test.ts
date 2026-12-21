// D-00/D-05 (plan 06-01 Task 1): the persisted per-agent session-capability
// cache — versioned {version, agents} shape, immediate overwrite on a fresh
// contradicting initialize, defensive reads.

import assert from "node:assert/strict";
import {
  createCapabilityCache,
  CAPABILITY_CACHE_STORAGE_KEY,
} from "../src/discovery/capabilityCache.js";
import type { WorkspaceStateLike } from "../src/discovery/consent.js";
import { memoryState } from "./support/memoryState.js";

describe("capabilityCache (D-00, D-05)", () => {
  it("persists {version, agents} with exactly the three session booleans", () => {
    const state = memoryState();
    const cache = createCapabilityCache(state);
    cache.update("demo-agent", { sessionList: true, loadSession: false, sessionResume: true });
    assert.equal(state.writes.length, 1);
    const persisted = state.get(CAPABILITY_CACHE_STORAGE_KEY) as Record<string, unknown>;
    assert.deepEqual(persisted, {
      version: 2,
      agents: { "demo-agent": { sessionList: true, loadSession: false, sessionResume: true } },
    });
  });

  it("accepts the full mapAgentCapabilities CapabilityRecord and projects the three booleans", () => {
    const state = memoryState();
    const cache = createCapabilityCache(state);
    cache.update("demo-agent", {
      loadSession: true, prompt: true, mcp: false, session: true,
      sessionList: true, sessionResume: false, sessionClose: true,
      auth: false, providers: false, nes: false,
    });
    assert.deepEqual(cache.get("demo-agent"), { sessionList: true, loadSession: true, sessionResume: false });
  });

  it("a contradicting later update overwrites immediately (no staleness persists, D-00)", () => {
    const state = memoryState();
    const cache = createCapabilityCache(state);
    cache.update("demo-agent", { sessionList: true, loadSession: true, sessionResume: true });
    cache.update("demo-agent", { sessionList: false, loadSession: false, sessionResume: false });
    assert.deepEqual(cache.get("demo-agent"), { sessionList: false, loadSession: false, sessionResume: false });
    const persisted = state.get(CAPABILITY_CACHE_STORAGE_KEY) as { agents: Record<string, unknown> };
    assert.deepEqual(
      persisted.agents["demo-agent"],
      { sessionList: false, loadSession: false, sessionResume: false },
    );
  });

  it("get/snapshot read back through a fresh instance (persistence) and unknown agents are undefined", () => {
    const state = memoryState();
    createCapabilityCache(state).update("demo-agent", { sessionList: true, loadSession: false, sessionResume: false });
    const cache = createCapabilityCache(state);
    assert.deepEqual(cache.get("demo-agent"), { sessionList: true, loadSession: false, sessionResume: false });
    assert.equal(cache.get("nope"), undefined);
    assert.deepEqual(Object.keys(cache.snapshot()), ["demo-agent"]);
  });

  it("agents never updated keep their record when a sibling updates", () => {
    const state = memoryState();
    const cache = createCapabilityCache(state);
    cache.update("a", { sessionList: true, loadSession: false, sessionResume: false });
    cache.update("b", { sessionList: false, loadSession: true, sessionResume: false });
    assert.deepEqual(cache.snapshot(), {
      a: { sessionList: true, loadSession: false, sessionResume: false },
      b: { sessionList: false, loadSession: true, sessionResume: false },
    });
  });
});

describe("capabilityCache B08 (prototype-named agent keys)", () => {
  it("cold reads of prototype-named agents return undefined, never inherited functions", () => {
    const cache = createCapabilityCache(memoryState());
    for (const name of ["constructor", "toString", "hasOwnProperty", "__proto__", "valueOf"]) {
      assert.equal(cache.get(name), undefined, `get(${name}) must not inherit`);
    }
  });

  it("update stores a __proto__-named agent as an own key; snapshot and persistence keep it", () => {
    const state = memoryState();
    const cache = createCapabilityCache(state);
    const rec = { sessionList: true, loadSession: false, sessionResume: false };
    cache.update("demo-agent", rec);
    cache.update("__proto__", rec);
    assert.deepEqual(cache.get("__proto__"), rec, "own __proto__ entry readable");
    assert.equal(Object.hasOwn(cache.snapshot(), "__proto__"), true, "snapshot carries the own key");
    assert.deepEqual(cache.snapshot()["demo-agent"], rec, "sibling preserved in snapshot");
    const roundtrip = JSON.parse(JSON.stringify(state.get(CAPABILITY_CACHE_STORAGE_KEY))) as {
      agents: Record<string, unknown>;
    };
    assert.equal(Object.hasOwn(roundtrip.agents, "__proto__"), true, "persisted JSON keeps the own key");
    assert.deepEqual(Object.keys(roundtrip.agents).sort(), ["__proto__", "demo-agent"]);
  });

  it("persisted own prototype-named entries are read back through a fresh instance", () => {
    const envelope = JSON.parse(JSON.stringify({
      version: 1,
      agents: { constructor: { sessionList: true, loadSession: true, sessionResume: true } },
    }));
    const cache = createCapabilityCache({
      get: (k: string) => (k === CAPABILITY_CACHE_STORAGE_KEY ? envelope : undefined),
      update: () => {},
    });
    assert.deepEqual(cache.get("constructor"), { sessionList: true, loadSession: true, sessionResume: true });
    assert.equal(Object.hasOwn(cache.snapshot(), "constructor"), true);
  });
});

describe("capabilityCache A04 (awaited durable writes, plan 06.2-27)", () => {
  type Flushable = ReturnType<typeof createCapabilityCache> & { flush(): Promise<void> };

  function deferredState(): WorkspaceStateLike & {
    writes: { key: string }[];
    settle(): void;
    rejectNext(e: unknown): void;
  } {
    const writes: { key: string }[] = [];
    const pending: Array<{ resolve(): void; reject(e: unknown): void }> = [];
    return {
      writes,
      get: () => undefined,
      update(key) {
        writes.push({ key });
        return new Promise<void>((res, rej) => {
          pending.push({ resolve: res, reject: rej });
        });
      },
      settle: () => pending.shift()?.resolve(),
      rejectNext: (e) => pending.shift()?.reject(e),
    };
  }

  it("exposes flush() that stays pending until the real update thenable settles", async () => {
    const state = deferredState();
    const cache = createCapabilityCache(state) as Flushable;
    assert.equal(typeof cache.flush, "function", "capabilityCache must expose an awaited flush contract (A04)");
    cache.update("demo-agent", { sessionList: true, loadSession: false, sessionResume: false });
    let flushed = false;
    const p = cache.flush().then(() => { flushed = true; });
    await new Promise((r) => setImmediate(r));
    assert.equal(flushed, false, "flush must stay pending while the workspaceState update is deferred");
    state.settle();
    await p;
    assert.equal(flushed, true);
  });

  it("a rejected write is reported by flush and later writes still proceed", async () => {
    const state = deferredState();
    const cache = createCapabilityCache(state) as Flushable;
    cache.update("demo-agent", { sessionList: true, loadSession: false, sessionResume: false });
    state.rejectNext(new Error("memento down"));
    await assert.rejects(() => cache.flush(), /memento down/);
    cache.update("demo-agent", { sessionList: false, loadSession: false, sessionResume: true });
    state.settle();
    await cache.flush();
    assert.equal(state.writes.length, 2, "writes continue after a rejection");
  });
});
