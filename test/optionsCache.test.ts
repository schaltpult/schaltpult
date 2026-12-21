// HIST-07 (plan 06-04 Task 1): the per-agent options snapshot cache over
// workspaceState — versioned envelope, cleared-when-empty, no-op on identical
// snapshots, defensive reads (T-6-09). Pure/vscode-free like historyStore.

import assert from "node:assert/strict";
import {
  createOptionsCache,
  OPTIONS_CACHE_STORAGE_KEY,
  OPTIONS_CACHE_VERSION,
} from "../src/chat/optionsCache.js";
import type { WorkspaceStateLike } from "../src/discovery/consent.js";
import type { SessionOptionsView } from "../src/domain/acpProjection.js";
import { memoryState } from "./support/memoryState.js";

const CONFIG_VIEW: SessionOptionsView = {
  source: "configOptions",
  options: [{
    id: "mode", name: "Mode", category: "mode", currentValue: "a",
    values: [{ value: "a", label: "Ask" }, { value: "b", label: "Build" }],
  }],
};
const MODES_VIEW: SessionOptionsView = {
  source: "modes",
  currentId: "m1",
  available: [{ id: "m1", name: "Plan" }],
};

describe("optionsCache (HIST-07)", () => {
  it("persists {version, agents: {name: {fingerprint, view}}} under schaltpult.optionsCache and reads it back", () => {
    const state = memoryState();
    const cache = createOptionsCache(state);
    cache.update("demo-agent", CONFIG_VIEW);
    const write = state.writes.find((w) => w.key === OPTIONS_CACHE_STORAGE_KEY);
    assert.ok(write, "one state.update for the storage key");
    assert.deepEqual(write!.value, {
      version: OPTIONS_CACHE_VERSION,
      agents: { "demo-agent": { fingerprint: null, view: CONFIG_VIEW } },
    });
    assert.deepEqual(cache.get("demo-agent"), CONFIG_VIEW);
    assert.equal(cache.get("other"), undefined, "cache miss for an unknown agent");
  });

  it("an unknown version (or garbage envelope) on read is discarded — rebuilt on next write", () => {
    const store = new Map<string, unknown>([
      [OPTIONS_CACHE_STORAGE_KEY, { version: 99, agents: { "demo-agent": { fingerprint: null, view: CONFIG_VIEW } } }],
    ]);
    const stale = createOptionsCache({
      get: (k: string) => store.get(k),
      update: (k: string, v: unknown) => void store.set(k, v),
    });
    assert.equal(stale.get("demo-agent"), undefined, "unknown version → discard");
    stale.update("demo-agent", MODES_VIEW);
    assert.deepEqual(
      (store.get(OPTIONS_CACHE_STORAGE_KEY) as { version: number }).version,
      OPTIONS_CACHE_VERSION,
      "rebuild writes the current version",
    );
    assert.deepEqual(stale.get("demo-agent"), MODES_VIEW);
  });

  it("a malformed per-agent snapshot is dropped on read (T-6-09 defensive fields)", () => {
    const store = new Map<string, unknown>([
      [OPTIONS_CACHE_STORAGE_KEY, { version: OPTIONS_CACHE_VERSION, agents: {
        bad: { fingerprint: null, view: { source: "modes", currentId: 7, available: "nope" } },
        noFingerprint: { view: MODES_VIEW },
        good: { fingerprint: null, view: MODES_VIEW },
      } }],
    ]);
    const cache = createOptionsStore(store);
    assert.equal(cache.get("bad"), undefined, "garbage view dropped");
    assert.equal(cache.get("noFingerprint"), undefined, "entry without a fingerprint field dropped");
    assert.deepEqual(cache.get("good"), MODES_VIEW, "valid sibling survives");
  });

  it("identical consecutive snapshots are a no-op write (no debounce churn)", () => {
    const state = memoryState();
    const cache = createOptionsCache(state);
    cache.update("demo-agent", CONFIG_VIEW);
    cache.update("demo-agent", CONFIG_VIEW);
    cache.update("demo-agent", CONFIG_VIEW);
    assert.equal(
      state.writes.filter((w) => w.key === OPTIONS_CACHE_STORAGE_KEY).length,
      1,
      "exactly one state.update for the identical snapshot",
    );
    // A changed snapshot writes again.
    cache.update("demo-agent", MODES_VIEW);
    assert.equal(state.writes.filter((w) => w.key === OPTIONS_CACHE_STORAGE_KEY).length, 2);
  });

  it("an empty snapshot (source none) clears the agent's entry", () => {
    const state = memoryState();
    const cache = createOptionsCache(state);
    cache.update("demo-agent", CONFIG_VIEW);
    cache.update("demo-agent", { source: "none" });
    assert.equal(cache.get("demo-agent"), undefined);
    const write = state.writes.filter((w) => w.key === OPTIONS_CACHE_STORAGE_KEY).at(-1)!;
    assert.deepEqual((write.value as { agents: Record<string, unknown> }).agents, {});
    // Clearing an already-empty agent is also a no-op.
    const writesBefore = state.writes.length;
    cache.update("demo-agent", { source: "none" });
    assert.equal(state.writes.length, writesBefore);
  });
});

describe("optionsCache (agent definition fingerprint gating)", () => {
  const entry = (view: SessionOptionsView) => ({ fingerprint: "A", view });

  it("a changed definition fingerprint hides the snapshot; changing back shows it without a rewrite", () => {
    const store = new Map<string, unknown>([
      [OPTIONS_CACHE_STORAGE_KEY, { version: OPTIONS_CACHE_VERSION, agents: { "demo-agent": entry(CONFIG_VIEW) } }],
    ]);
    let current: string | undefined = "A";
    const cache = createOptionsStore(store, (name) => (name === "demo-agent" ? current : undefined));
    assert.deepEqual(cache.get("demo-agent"), CONFIG_VIEW);
    current = "B";
    assert.equal(cache.get("demo-agent"), undefined, "edited definition → stale ids must not reach a picker");
    assert.deepEqual(store.get(OPTIONS_CACHE_STORAGE_KEY), {
      version: OPTIONS_CACHE_VERSION,
      agents: { "demo-agent": entry(CONFIG_VIEW) },
    }, "hiding never rewrites the entry");
    current = "A";
    assert.deepEqual(cache.get("demo-agent"), CONFIG_VIEW);
  });

  it("update after a definition change stamps the new fingerprint and reads back under it", () => {
    const state = memoryState();
    let current: string | undefined = "A";
    const cache = createOptionsCache(state, { fingerprintOf: () => current });
    cache.update("demo-agent", CONFIG_VIEW);
    current = "B";
    assert.equal(cache.get("demo-agent"), undefined);
    cache.update("demo-agent", CONFIG_VIEW);
    assert.deepEqual(cache.get("demo-agent"), CONFIG_VIEW, "same view, new fingerprint → stored and visible");
    current = "A";
    assert.equal(cache.get("demo-agent"), undefined, "only the newest fingerprint reads back");
    const write = state.writes.filter((w) => w.key === OPTIONS_CACHE_STORAGE_KEY).at(-1)!;
    assert.deepEqual(write.value, {
      version: OPTIONS_CACHE_VERSION,
      agents: { "demo-agent": { fingerprint: "B", view: CONFIG_VIEW } },
    });
  });

  it("a snapshot from a session spawned under the OLD definition is stamped with that one, so the new definition does not read it", () => {
    const state = memoryState();
    // The catalog already moved to B; the live chat was spawned with A.
    const cache = createOptionsCache(state, { fingerprintOf: () => "B" });
    cache.update("demo-agent", CONFIG_VIEW, "A");
    assert.equal(cache.get("demo-agent"), undefined, "new provisional chats must not see the old definition's models");
    cache.update("demo-agent", MODES_VIEW, "B");
    assert.deepEqual(cache.get("demo-agent"), MODES_VIEW);
    cache.update("demo-agent", { source: "none" }, "A");
    assert.deepEqual(cache.get("demo-agent"), MODES_VIEW, "a session on another definition does not clear this entry");
  });

  it("an agent without a resolvable fingerprint never reads back when a resolver is provided", () => {
    const store = new Map<string, unknown>([
      [OPTIONS_CACHE_STORAGE_KEY, { version: OPTIONS_CACHE_VERSION, agents: {
        stamped: entry(MODES_VIEW),
        unstamped: { fingerprint: null, view: CONFIG_VIEW },
      } }],
    ]);
    const cache = createOptionsStore(store, (name) => (name === "stamped" ? "A" : undefined));
    assert.deepEqual(cache.get("stamped"), MODES_VIEW);
    assert.equal(cache.get("unstamped"), undefined, "a null-stamped entry stays hidden until a live update");
    assert.equal(cache.get("unknown"), undefined);
    // An unresolved agent can still be written (stored null); it just stays invisible.
    cache.update("unknown", MODES_VIEW);
    assert.equal(cache.get("unknown"), undefined);
  });

  it("without a resolver snapshots read back as before (no gating)", () => {
    const state = memoryState();
    const cache = createOptionsCache(state);
    cache.update("demo-agent", CONFIG_VIEW);
    assert.deepEqual(cache.get("demo-agent"), CONFIG_VIEW);
    const store = new Map<string, unknown>([
      [OPTIONS_CACHE_STORAGE_KEY, { version: OPTIONS_CACHE_VERSION, agents: { "demo-agent": entry(MODES_VIEW) } }],
    ]);
    assert.deepEqual(createOptionsStore(store).get("demo-agent"), MODES_VIEW, "a stamped entry reads without a resolver too");
  });

  it("a version-1 payload (ungated {name: view} entries) is discarded on read", () => {
    const store = new Map<string, unknown>([
      [OPTIONS_CACHE_STORAGE_KEY, { version: 1, agents: { "demo-agent": CONFIG_VIEW, other: MODES_VIEW } }],
    ]);
    const cache = createOptionsStore(store);
    assert.equal(cache.get("demo-agent"), undefined);
    assert.equal(cache.get("other"), undefined);
    cache.update("other", MODES_VIEW);
    assert.deepEqual(cache.get("other"), MODES_VIEW, "the next setup response rebuilds");
    const rebuilt = store.get(OPTIONS_CACHE_STORAGE_KEY) as { version: number; agents: Record<string, unknown> };
    assert.equal(rebuilt.version, 2);
    assert.deepEqual(rebuilt.agents, { other: { fingerprint: null, view: MODES_VIEW } });
  });
});

function createOptionsStore(
  store: Map<string, unknown>,
  fingerprintOf?: (agentName: string) => string | undefined,
) {
  return createOptionsCache({
    get: (k: string) => store.get(k),
    update: (k: string, v: unknown) => void store.set(k, v),
  }, fingerprintOf === undefined ? {} : { fingerprintOf });
}

describe("optionsCache B08 (prototype-named agent keys)", () => {
  it("cold reads of prototype-named agents return undefined, never inherited functions", () => {
    const state = memoryState();
    const cache = createOptionsCache(state);
    for (const name of ["constructor", "toString", "hasOwnProperty", "__proto__", "valueOf"]) {
      assert.equal(cache.get(name), undefined, `get(${name}) must not inherit`);
    }
  });

  it("update stores a __proto__-named agent as an own key and roundtrips it", () => {
    const state = memoryState();
    const cache = createOptionsCache(state);
    cache.update("demo-agent", CONFIG_VIEW);
    cache.update("__proto__", MODES_VIEW);
    assert.deepEqual(cache.get("__proto__"), MODES_VIEW, "own __proto__ entry readable");
    assert.deepEqual(cache.get("demo-agent"), CONFIG_VIEW, "sibling preserved");
    const persisted = state.get(OPTIONS_CACHE_STORAGE_KEY) as { agents: Record<string, unknown> };
    const roundtrip = JSON.parse(JSON.stringify(persisted)) as { agents: Record<string, unknown> };
    assert.deepEqual(
      (Object.getOwnPropertyDescriptor(roundtrip.agents, "__proto__")?.value as { view: unknown } | undefined)?.view,
      MODES_VIEW,
      "persisted own __proto__ key survives JSON roundtrip",
    );
    assert.deepEqual(
      (JSON.parse(JSON.stringify(persisted)) as { agents: Record<string, { view: unknown }> }).agents["demo-agent"]!.view,
      CONFIG_VIEW,
    );
  });

  it("persisted own prototype-named entries are read back, inherited-looking ones are not", () => {
    const envelope = JSON.parse(JSON.stringify({
      version: OPTIONS_CACHE_VERSION,
      agents: {
        constructor: { fingerprint: null, view: MODES_VIEW },
        toString: { fingerprint: null, view: CONFIG_VIEW },
        real: { fingerprint: null, view: MODES_VIEW },
      },
    }));
    const cache = createOptionsCache({
      get: (k: string) => (k === OPTIONS_CACHE_STORAGE_KEY ? envelope : undefined),
      update: () => {},
    });
    assert.deepEqual(cache.get("constructor"), MODES_VIEW, "own constructor key is data");
    assert.deepEqual(cache.get("toString"), CONFIG_VIEW, "own toString key is data");
    assert.deepEqual(cache.get("real"), MODES_VIEW);
  });

  it("clearing a prototype-named agent removes only that own entry", () => {
    const state = memoryState();
    const cache = createOptionsCache(state);
    cache.update("demo-agent", CONFIG_VIEW);
    cache.update("toString", MODES_VIEW);
    cache.update("toString", { source: "none" });
    assert.equal(cache.get("toString"), undefined);
    assert.deepEqual(cache.get("demo-agent"), CONFIG_VIEW, "unrelated agent untouched");
  });
});

describe("optionsCache A04 (awaited durable writes, plan 06.2-27)", () => {
  type Flushable = ReturnType<typeof createOptionsCache> & { flush(): Promise<void> };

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
        return new Promise<void>((resolve, reject) => {
          pending.push({ resolve, reject });
        });
      },
      settle: () => pending.shift()?.resolve(),
      rejectNext: (e) => pending.shift()?.reject(e),
    };
  }

  it("exposes flush() that stays pending until the real update thenable settles", async () => {
    const state = deferredState();
    const cache = createOptionsCache(state) as Flushable;
    assert.equal(typeof cache.flush, "function", "optionsCache must expose an awaited flush contract (A04)");
    cache.update("demo-agent", CONFIG_VIEW);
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
    const cache = createOptionsCache(state) as Flushable;
    cache.update("demo-agent", CONFIG_VIEW);
    state.rejectNext(new Error("state unavailable"));
    await assert.rejects(() => cache.flush(), /state unavailable/);
    cache.update("demo-agent", MODES_VIEW);
    state.settle();
    await cache.flush(); // clean flush succeeds after the reported failure
    assert.equal(state.writes.length, 2, "writes continue after a rejection");
  });
});
