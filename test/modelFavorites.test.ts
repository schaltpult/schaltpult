// 39-02 Task 2 (M39-05/M39-06, T-39-04/T-39-05): the favorites store over
// workspaceState — versioned envelope, own-key safety, cleared-when-empty,
// no-op identical writes, defensive reads and the deactivation flush.

import assert from "node:assert/strict";
import {
  createModelFavorites,
  MODEL_FAVORITES_STORAGE_KEY,
  MODEL_FAVORITES_VERSION,
} from "../src/chat/modelFavorites.js";
import type { WorkspaceStateLike } from "../src/discovery/consent.js";
import type { Log } from "../src/util/log.js";
const collectLog = (sink: (line: string) => void): Log => ({ error: sink, warn: sink, info: sink, debug: sink });


function memoryState(overrides?: {
  stored?: Map<string, unknown>;
  update?: (key: string, value: unknown) => void;
}): WorkspaceStateLike & { writes: { key: string; value: unknown }[] } {
  const store = overrides?.stored ?? new Map<string, unknown>();
  const writes: { key: string; value: unknown }[] = [];
  return {
    writes,
    get: (key) => store.get(key),
    update:
      overrides?.update ??
      ((key, value) => {
        writes.push({ key, value });
        store.set(key, value);
      }),
  };
}

function persistedAgents(state: WorkspaceStateLike): unknown {
  const raw = state.get(MODEL_FAVORITES_STORAGE_KEY) as { agents?: unknown } | undefined;
  return raw?.agents;
}

describe("modelFavorites (39-02)", () => {
  it("(a) a first favorite writes the versioned envelope under schaltpult.modelFavorites", () => {
    const state = memoryState();
    const store = createModelFavorites(state);
    store.set("demo-agent", "model", "m3", true);

    const write = state.writes.find((w) => w.key === MODEL_FAVORITES_STORAGE_KEY);
    assert.ok(write, "one workspaceState.update for the storage key");
    assert.deepEqual(write!.value, {
      version: MODEL_FAVORITES_VERSION,
      agents: { "demo-agent": { model: ["m3"] } },
    });
    assert.deepEqual(store.get("demo-agent", "model"), ["m3"]);
  });

  it("(b) adding the same value twice keeps one entry and writes once", () => {
    const state = memoryState();
    const store = createModelFavorites(state);
    store.set("demo-agent", "model", "m3", true);
    const writesAfterFirst = state.writes.length;
    store.set("demo-agent", "model", "m3", true);

    assert.deepEqual(store.get("demo-agent", "model"), ["m3"]);
    assert.equal(state.writes.length, writesAfterFirst, "identical state is a no-op write");
  });

  it("(c) removal clears values, then the config key, then the agent key", () => {
    const state = memoryState();
    const store = createModelFavorites(state);
    store.set("demo-agent", "model", "a", true);
    store.set("demo-agent", "model", "b", true);
    store.set("demo-agent", "model", "a", false);
    assert.deepEqual(store.get("demo-agent", "model"), ["b"], "only the removed value is gone");
    assert.deepEqual(persistedAgents(state), { "demo-agent": { model: ["b"] } });

    store.set("demo-agent", "model", "b", false);
    assert.deepEqual(store.get("demo-agent", "model"), []);
    assert.deepEqual(persistedAgents(state), {}, "an emptied config and agent leave no key");
  });

  it("(d) version, body, config-entry and item validation drops only malformed data", () => {
    const store = new Map<string, unknown>([
      [MODEL_FAVORITES_STORAGE_KEY, {
        version: 2,
        agents: { "demo-agent": { model: ["m3"] } },
      }],
    ]);
    const wrongVersion = createModelFavorites(memoryState({ stored: store }));
    assert.deepEqual(wrongVersion.get("demo-agent", "model"), [], "a wrong version is discarded");

    const malformed = new Map<string, unknown>([
      [MODEL_FAVORITES_STORAGE_KEY, {
        version: MODEL_FAVORITES_VERSION,
        agents: {
          "demo-agent": { model: ["m3"], garbage: "nope", mixed: ["ok", 42] },
          broken: "not-an-object",
        },
      }],
    ]);
    const store2 = createModelFavorites(memoryState({ stored: malformed }));
    assert.deepEqual(store2.get("demo-agent", "model"), ["m3"], "valid sibling survives");
    assert.deepEqual(store2.get("demo-agent", "garbage"), [], "non-array config entry dropped");
    assert.deepEqual(store2.get("demo-agent", "mixed"), [], "array with a non-string dropped");
    assert.deepEqual(store2.get("broken", "model"), [], "non-object agent entry dropped");
  });

  it("(e) hostile names stay ordinary data and never touch Object.prototype", () => {
    const before = Object.getOwnPropertyNames(Object.prototype).sort();
    const state = memoryState();
    const store = createModelFavorites(state);
    store.set("constructor", "model", "__proto__", true);

    assert.deepEqual(store.get("constructor", "model"), ["__proto__"]);
    assert.deepEqual(persistedAgents(state), { constructor: { model: ["__proto__"] } });
    assert.deepEqual(
      Object.getOwnPropertyNames(Object.prototype).sort(),
      before,
      "no prototype mutation",
    );
    const poisoned = {} as Record<string, unknown>;
    assert.equal(poisoned.polluted, undefined);
  });

  it("(f) forAgent returns a snapshot a later set does not mutate", () => {
    const store = createModelFavorites(memoryState());
    store.set("demo-agent", "model", "a", true);
    const snapshot = store.forAgent("demo-agent");
    const valuesSnapshot = store.get("demo-agent", "model");
    store.set("demo-agent", "model", "b", true);

    assert.deepEqual(snapshot, { model: ["a"] });
    assert.deepEqual(valuesSnapshot, ["a"]);
    assert.deepEqual(store.forAgent("demo-agent"), { model: ["a", "b"] });
  });

  it("(g) flush resolves on success and rejects with the captured failure", async () => {
    const ok = createModelFavorites(memoryState());
    ok.set("demo-agent", "model", "m3", true);
    await ok.flush();

    const logs: string[] = [];
    const failing = createModelFavorites(
      memoryState({
        update: () => Promise.reject(new Error("disk boom")),
      }),
      { log: collectLog((message) => logs.push(message)) },
    );
    failing.set("demo-agent", "model", "m3", true);
    await assert.rejects(failing.flush(), /disk boom/);
    assert.ok(logs.some((l) => l.includes("disk boom")), "the failure is logged");
  });

  it("(h) set reports a failed write and rolls the projection back", async () => {
    const store = createModelFavorites(
      memoryState({ update: () => Promise.reject(new Error("disk boom")) }),
    );
    const result = await store.set("demo-agent", "model", "m3", true);
    assert.deepEqual(result, { ok: false, reason: "write-failed", diagnostic: "disk boom" });
    assert.deepEqual(store.get("demo-agent", "model"), [], "the failed favorite is not projected");
    assert.deepEqual(store.forAgent("demo-agent"), {});
  });

  it("goes back to what is really saved when several quick changes fail, and saves none of them later", async () => {
    let failures = 2;
    const stored = new Map<string, unknown>();
    const state = memoryState({
      stored,
      update: async (key, value) => {
        await Promise.resolve();
        if (failures-- > 0) throw new Error("disk boom");
        stored.set(key, value);
      },
    });
    const store = createModelFavorites(state);
    const quick = [store.set("a", "model", "one", true), store.set("a", "model", "two", true), store.set("a", "model", "three", true)];
    assert.deepEqual(store.get("a", "model"), ["one", "two", "three"], "shown at once");
    assert.deepEqual((await Promise.all(quick)).map(({ ok }) => ok), [false, false, true]);
    assert.deepEqual(store.get("a", "model"), ["three"]);
    assert.deepEqual(persistedAgents(state), { a: { model: ["three"] } });
    failures = 2;
    await Promise.all([store.set("a", "model", "four", true), store.set("a", "model", "three", false)]);
    assert.deepEqual(store.get("a", "model"), ["three"]);
    assert.deepEqual(persistedAgents(state), { a: { model: ["three"] } });
  });
});
