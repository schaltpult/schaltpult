// The shared helpers extracted for tab hints, safe browser storage, versioned
// workspace documents, serialized documents and per-agent entry caches.

import assert from "node:assert/strict";
import { clearChatHint, clearProjectHint, readChatHint, readProjectHint, writeChatHint, writeProjectHint } from "../src/client/tabHints.js";
import { readFlag, readJson, safeGet, safeJson, safeRemove, safeSet, writeFlag, writeJson } from "../src/webapp/safeStorage.js";
import { createDebouncedPersister, readVersionedPayload } from "../src/storage/workspaceDocuments.js";
import { createSerializedDocumentStore, createSerializedQueue } from "../src/storage/serializedDocument.js";
import { createAgentsEntryCache } from "../src/storage/agentsEntryCache.js";
import type { WorkspaceStateLike } from "../src/discovery/consent.js";

function memoryStore(initial: Record<string, string> = {}): {
  data: Map<string, string>;
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
} {
  const data = new Map(Object.entries(initial));
  return {
    data,
    getItem: key => data.get(key) ?? null,
    setItem: (key, value) => { data.set(key, value); },
    removeItem: key => { data.delete(key); },
  };
}

function memoryState(initial: Record<string, unknown> = {}): WorkspaceStateLike & {
  values: Map<string, unknown>;
  writes: Array<{ key: string; value: unknown }>;
} {
  const values = new Map(Object.entries(initial));
  const writes: Array<{ key: string; value: unknown }> = [];
  return {
    values,
    writes,
    get: key => values.get(key),
    update: (key, value) => { values.set(key, value); writes.push({ key, value }); },
  };
}

describe("tab hints", () => {
  it("round-trips the chat and project hint shapes under their keys", () => {
    const storage = memoryStore();
    writeProjectHint(storage, { projectId: "p1", canonicalDir: "/work/p1" });
    writeChatHint(storage, { projectId: "p1", canonicalDir: "/work/p1", chatId: "c1" });
    assert.equal(storage.data.get("schaltpult.lastProject"), '{"projectId":"p1","canonicalDir":"/work/p1"}');
    assert.equal(storage.data.get("schaltpult.lastChat"), '{"projectId":"p1","canonicalDir":"/work/p1","chatId":"c1"}');
    assert.deepEqual(readProjectHint(storage), { projectId: "p1", canonicalDir: "/work/p1" });
    assert.deepEqual(readChatHint(storage), { projectId: "p1", canonicalDir: "/work/p1", chatId: "c1" });
    clearProjectHint(storage);
    clearChatHint(storage);
    assert.equal(storage.data.has("schaltpult.lastProject"), false);
    assert.equal(storage.data.has("schaltpult.lastChat"), false);
  });

  it("treats unreadable hints as absent, keeps a parsed non-object as present but empty, and swallows storage faults", () => {
    assert.equal(readChatHint(memoryStore({ "schaltpult.lastChat": "{bad" })), undefined);
    assert.equal(readChatHint(memoryStore()), undefined);
    assert.deepEqual(readChatHint(memoryStore({ "schaltpult.lastChat": "null" })), {});
    assert.deepEqual(readProjectHint(memoryStore({ "schaltpult.lastProject": "[]" })), {});
    assert.deepEqual(readChatHint(memoryStore({ "schaltpult.lastChat": '{"projectId":"p","chatId":7}' })), { projectId: "p" });
    const hostile = {
      getItem: (): string | null => { throw new Error("denied"); },
      setItem: (): void => { throw new Error("denied"); },
      removeItem: (): void => { throw new Error("denied"); },
    };
    assert.equal(readChatHint(hostile), undefined);
    writeChatHint(hostile, { projectId: "p", canonicalDir: "/p", chatId: "c" });
    clearChatHint(hostile);
  });
});

describe("safe browser storage", () => {
  it("reads and writes flags with their per-key true values", () => {
    const storage = memoryStore();
    assert.equal(readFlag(storage, "k"), false);
    writeFlag(storage, "k", true);
    assert.equal(storage.data.get("k"), "on");
    assert.equal(readFlag(storage, "k"), true);
    writeFlag(storage, "k", false);
    assert.equal(storage.data.has("k"), false);
    writeFlag(storage, "k", true, "open");
    assert.equal(readFlag(storage, "k", "open"), true);
    assert.equal(readFlag(storage, "k"), false);
  });

  it("parses JSON with a fallback, validates writes, and swallows storage faults", () => {
    const storage = memoryStore({ count: '{"n":2}' });
    assert.deepEqual(readJson(storage, "count", { n: 0 }, (value) => {
      return typeof value === "object" && value !== null && typeof (value as { n?: unknown }).n === "number"
        ? value as { n: number } : undefined;
    }), { n: 2 });
    assert.deepEqual(readJson(storage, "missing", { n: 0 }, () => undefined), { n: 0 });
    assert.deepEqual(readJson(memoryStore({ count: "{bad" }), "count", { n: 0 }, () => undefined), { n: 0 });
    writeJson(storage, "out", { ok: 1 }, value => typeof value === "object" && value !== null);
    assert.equal(storage.data.get("out"), '{"ok":1}');
    writeJson(storage, "out", "bad", () => false);
    assert.equal(storage.data.get("out"), '{"ok":1}');
    const hostile = {
      getItem: (): string | null => { throw new Error("denied"); },
      setItem: (): void => { throw new Error("denied"); },
      removeItem: (): void => { throw new Error("denied"); },
    };
    assert.equal(safeGet(hostile, "k"), null);
    assert.equal(safeJson(hostile, "k"), undefined);
    safeSet(hostile, "k", "v");
    safeRemove(hostile, "k");
    writeJson(hostile, "k", { ok: true }, () => true);
  });
});

describe("workspace document helpers", () => {
  it("reads a payload only under its envelope version and shape", () => {
    const state = memoryState({
      good: { version: 1, items: [1] },
      wrong: { version: 2, items: [1] },
      bad: { version: 1, items: "nope" },
    });
    const isNumbers = (value: unknown): value is number[] => Array.isArray(value) && value.every(n => typeof n === "number");
    assert.deepEqual(readVersionedPayload(state, "good", 1, "items", isNumbers), [1]);
    assert.equal(readVersionedPayload(state, "wrong", 1, "items", isNumbers), undefined);
    assert.equal(readVersionedPayload(state, "bad", 1, "items", isNumbers), undefined);
    assert.equal(readVersionedPayload(state, "missing", 1, "items", isNumbers), undefined);
  });

  it("debounces one trailing run per window, unrefs its timer, and flushes or cancels", () => {
    let callback: (() => void) | undefined;
    let cleared = 0;
    let unrefs = 0;
    let ms = 0;
    const timer = {
      start: (cb: () => void, delay: number) => {
        callback = cb;
        ms = delay;
        const handle = { unref: () => { unrefs += 1; return handle; } } as unknown as NodeJS.Timeout;
        return handle;
      },
      clear: () => { cleared += 1; },
    };
    let runs = 0;
    const persister = createDebouncedPersister(() => { runs += 1; }, 50, { timerFactory: () => timer });
    persister.schedule();
    persister.schedule();
    assert.equal(runs, 0);
    assert.equal(unrefs, 1);
    assert.equal(ms, 50);
    callback?.();
    assert.equal(runs, 1);
    persister.schedule();
    assert.equal(persister.flush(), true);
    assert.equal(runs, 2);
    assert.equal(cleared, 1);
    persister.schedule();
    persister.cancel();
    assert.equal(persister.flush(), false);
    assert.equal(runs, 2);
  });
});

describe("serialized document store", () => {
  it("serializes changes, reports edit problems and stops writes after latch", async () => {
    let document: unknown = { version: 1, items: [] as string[] };
    let active = 0;
    let peak = 0;
    const store = createSerializedDocumentStore<string[]>({
      load: async () => { peak = Math.max(peak, ++active); await new Promise(r => setImmediate(r)); active -= 1; return document; },
      save: async items => { document = { version: 1, items }; },
      version: 1,
      parse: stored => (Array.isArray((stored as { items?: unknown }).items) ? (stored as { items: string[] }).items : []),
      latchable: true,
    });
    const [a, b] = await Promise.all([
      store.change(items => [...items, "a"]),
      store.change(items => [...items, "b"]),
    ]);
    assert.deepEqual(a, { ok: true, document: ["a"] });
    assert.deepEqual(b, { ok: true, document: ["a", "b"] });
    assert.equal(peak, 1, "changes never overlap");
    const refused = await store.change(() => "no");
    assert.deepEqual(refused, { ok: false, problem: "no", document: ["a", "b"] });
    store.latch();
    const latched = await store.change(items => [...items, "c"]);
    assert.deepEqual(latched, { ok: false, problem: "The application is being reset.", document: ["a", "b"] });
    assert.deepEqual(document, { version: 1, items: ["a", "b"] });
    assert.deepEqual(await store.read(), { ok: true, document: ["a", "b"] });
  });

  it("keeps the serialized queue FIFO and carries rejections without stalling", async () => {
    const queue = createSerializedQueue();
    const order: string[] = [];
    const first = queue(async () => { order.push("first"); throw new Error("boom"); });
    const second = queue(async () => { order.push("second"); return 2; });
    await assert.rejects(() => first, /boom/);
    assert.equal(await second, 2);
    assert.deepEqual(order, ["first", "second"]);
  });
});

describe("agents entry cache", () => {
  it("keeps own-key safety, explicit cloning, write suppression and sibling extras", () => {
    const state = memoryState();
    const cache = createAgentsEntryCache<{ n: number }, Record<string, number>>(state, {
      key: "cache",
      version: 2,
      validateItem: (value): value is { n: number } => typeof value === "object" && value !== null && typeof (value as { n?: unknown }).n === "number",
      clone: value => ({ ...value }),
      suppressEqualWrites: true,
      extra: {
        initial: {},
        read: document => (typeof document.extra === "object" && document.extra !== null ? document.extra as Record<string, number> : {}),
        document: (agents, extra) => ({ version: 2, agents, ...(Object.keys(extra).length > 0 ? { extra } : {}) }),
      },
    });
    cache.update("__proto__", { n: 1 });
    cache.update("__proto__", { n: 1 });
    assert.equal(state.writes.length, 1, "identical entry is a suppressed write");
    assert.equal(Object.hasOwn(cache.snapshot(), "__proto__"), true);
    const got = cache.get("__proto__")!;
    got.n = 99;
    assert.equal(cache.get("__proto__")!.n, 1, "get returns a clone");
    cache.setExtra({ a: 7 });
    cache.update("a", { n: 2 });
    const persisted = state.values.get("cache") as { version: number; agents: Record<string, { n: number }>; extra: unknown };
    assert.equal(Object.hasOwn(persisted.agents, "__proto__"), true);
    assert.deepEqual(persisted.agents.a, { n: 2 });
    assert.deepEqual(persisted.extra, { a: 7 });
  });
});
