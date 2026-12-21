// HIST-03/D-05 (plan 06-01 Task 1): the versioned session-metadata store —
// upsert idempotency, 50/agent cap, ≤120 firstPrompt/title caps, trailing-edge
// debounced persistence, defensive reads. Metadata only — never transcripts.

import assert from "node:assert/strict";
import sinon from "sinon";
import {
  createHistoryStore,
  HISTORY_STORAGE_KEY,
  FIRST_PROMPT_CAP,
  MAX_ENTRIES_PER_AGENT,
} from "../src/chat/historyStore.js";
import type { WorkspaceStateLike } from "../src/discovery/consent.js";
import { memoryState } from "./support/memoryState.js";

function entry(n: number, agentName = "demo-agent", cwd = "/ws") {
  return {
    agentName,
    cwd,
    sessionId: `sess-${n}`,
    createdAt: n,
    lastActiveAt: n,
  };
}

describe("historyStore: upsert (HIST-03)", () => {
  it("duplicate (agentName, cwd, sessionId) upserts exactly one entry; title/firstPrompt/lastActiveAt update in place", async () => {
    const state = memoryState();
    const store = createHistoryStore(state, { flushMs: 5 });
    store.upsert({ agentName: "demo-agent", cwd: "/ws", sessionId: "s1", firstPrompt: "hello" });
    store.upsert({ agentName: "demo-agent", cwd: "/ws", sessionId: "s1", title: "My chat" });
    store.upsert({ agentName: "demo-agent", cwd: "/ws", sessionId: "s1", firstPrompt: "hello" });
    store.dispose(); // flush
    const persisted = state.get(HISTORY_STORAGE_KEY) as { version: number; entries: unknown[] };
    assert.equal(persisted.version, 1);
    assert.equal(persisted.entries.length, 1, "upsert never duplicates a row");
    const e = persisted.entries[0] as Record<string, unknown>;
    assert.equal(e.sessionId, "s1");
    assert.equal(e.title, "My chat");
    assert.equal(e.firstPrompt, "hello");
    assert.ok(typeof e.createdAt === "number" && typeof e.lastActiveAt === "number");
  });

  it("51st entry for one agentName drops the oldest (createdAt); other agents untouched", async () => {
    const state = memoryState();
    const store = createHistoryStore(state, { flushMs: 5, now: () => 10_000 });
    for (let i = 1; i <= MAX_ENTRIES_PER_AGENT + 1; i++) {
      store.upsert({ agentName: "demo-agent", cwd: "/ws", sessionId: `s-${i}` });
    }
    store.upsert({ agentName: "other", cwd: "/ws", sessionId: "other-1" });
    store.dispose();
    const ids = store.entriesFor("demo-agent", "/ws").map((e) => e.sessionId);
    assert.equal(ids.length, MAX_ENTRIES_PER_AGENT);
    assert.ok(!ids.includes("s-1"), "oldest dropped");
    assert.ok(ids.includes(`s-${MAX_ENTRIES_PER_AGENT + 1}`), "newest kept");
    assert.equal(store.entriesFor("other", "/ws").length, 1, "other agents untouched");
  });

  it("caps firstPrompt at 120 UTF-16 code units and title at the same store-level cap", async () => {
    const state = memoryState();
    const store = createHistoryStore(state, { flushMs: 5 });
    const long = "x".repeat(FIRST_PROMPT_CAP + 50);
    store.upsert({ agentName: "demo-agent", cwd: "/ws", sessionId: "s1", firstPrompt: long, title: long });
    store.dispose();
    const e = store.entriesFor("demo-agent", "/ws")[0];
    assert.equal(e.firstPrompt!.length, FIRST_PROMPT_CAP);
    assert.equal(e.title!.length, FIRST_PROMPT_CAP);
    // UTF-16 units, not code points: a surrogate pair counts as two units
    const pairs = "😀".repeat(80); // 160 UTF-16 units → 120 after cap
    store.upsert({ agentName: "demo-agent", cwd: "/ws", sessionId: "s2", firstPrompt: pairs });
    store.dispose();
    assert.equal(store.entriesFor("demo-agent", "/ws").find((x) => x.sessionId === "s2")!.firstPrompt!.length, FIRST_PROMPT_CAP);
  });

  it("entriesFor filters by agentName AND cwd", async () => {
    const state = memoryState();
    const store = createHistoryStore(state, { flushMs: 5 });
    store.upsert({ agentName: "a", cwd: "/one", sessionId: "s1" });
    store.upsert({ agentName: "a", cwd: "/two", sessionId: "s2" });
    store.upsert({ agentName: "b", cwd: "/one", sessionId: "s3" });
    store.dispose();
    assert.deepEqual(store.entriesFor("a", "/one").map((e) => e.sessionId), ["s1"]);
  });

  it("forget removes exactly the (agentName, cwd, sessionId) row", async () => {
    const state = memoryState();
    const store = createHistoryStore(state, { flushMs: 5 });
    store.upsert({ agentName: "a", cwd: "/ws", sessionId: "s1" });
    store.upsert({ agentName: "a", cwd: "/ws", sessionId: "s2" });
    store.forget("a", "/ws", "s1");
    store.dispose();
    assert.deepEqual(store.entriesFor("a", "/ws").map((e) => e.sessionId), ["s2"]);
  });

  it("never persists a transcript/content field — entry shape is metadata only", async () => {
    const state = memoryState();
    const store = createHistoryStore(state, { flushMs: 5 });
    store.upsert({ agentName: "a", cwd: "/ws", sessionId: "s1", title: "t", firstPrompt: "p" });
    store.dispose();
    const persisted = state.get(HISTORY_STORAGE_KEY) as { entries: Record<string, unknown>[] };
    assert.deepEqual(
      Object.keys(persisted.entries[0]).sort(),
      ["agentName", "createdAt", "cwd", "firstPrompt", "lastActiveAt", "sessionId", "title"].sort(),
    );
  });
});

describe("historyStore: trailing-edge debounce (HIST-03, §4.4)", () => {
  beforeEach(() => sinon.restore());

  it("N activity updates inside one flushMs window produce exactly ONE state.update call", () => {
    const clock = sinon.useFakeTimers();
    const state = memoryState();
    const store = createHistoryStore(state, { flushMs: 1000 });
    store.upsert({ agentName: "a", cwd: "/ws", sessionId: "s1" });
    for (let i = 0; i < 25; i++) store.activity("a", "/ws", "s1");
    assert.equal(state.writes.length, 0, "no write before the window closes");
    clock.tick(999);
    assert.equal(state.writes.length, 0);
    clock.tick(1);
    assert.equal(state.writes.length, 1, "exactly one debounced write per window");
    assert.equal((state.writes[0] as { key: string }).key, HISTORY_STORAGE_KEY);
    // one more activity starts a NEW window (trailing edge, not leading)
    store.activity("a", "/ws", "s1");
    clock.tick(1000);
    assert.equal(state.writes.length, 2);
    store.dispose();
    clock.restore();
  });

  it("the debounce timer is unref'd and dispose() flushes pending immediately", () => {
    const clock = sinon.useFakeTimers();
    const unrefSpy = sinon.spy();
    const state = memoryState();
    const store = createHistoryStore(state, {
      flushMs: 5000,
      timerFactory: () => {
        const t = setTimeout(() => {}, 0);
        const orig = t.unref.bind(t);
        orig(); // baseline
        return {
          start: (cb: () => void, ms: number) => {
            const tt = setTimeout(cb, ms);
            tt.unref = () => { unrefSpy(); return tt; };
            return tt;
          },
          clear: (tt: NodeJS.Timeout) => clearTimeout(tt),
        };
      },
    });
    store.upsert({ agentName: "a", cwd: "/ws", sessionId: "s1" });
    assert.ok(unrefSpy.called, "flush timer must be unref'd (never holds the host open)");
    assert.equal(state.writes.length, 0);
    store.dispose();
    assert.equal(state.writes.length, 1, "dispose flushes the pending window");
    clock.restore();
  });
});

describe("historyStore: defensive reads (T-6-01, Pitfall 8)", () => {
  it("garbage shapes (non-array entries / wrong field types) are discarded and rebuilt without throwing", () => {
    const state = memoryState();
    for (const garbage of [
      "not an object",
      { version: 1, entries: "nope" },
      { version: 1, entries: [{ agentName: 1, cwd: "/ws", sessionId: "s", createdAt: "x", lastActiveAt: 2 }] },
      { version: 1, entries: [{ agentName: "a", cwd: 2, sessionId: "s", createdAt: 1, lastActiveAt: 2 }] },
      null,
    ]) {
      (state as unknown as { update(k: string, v: unknown): void }).update(HISTORY_STORAGE_KEY, garbage);
      const store = createHistoryStore(state, { flushMs: 5 });
      assert.equal(store.entriesFor("a", "/ws").length, 0);
      store.dispose();
    }
  });

  it("an unknown version number is discarded and rebuilt (never crashed on)", () => {
    const state = memoryState();
    (state as unknown as { update(k: string, v: unknown): void }).update(
      HISTORY_STORAGE_KEY,
      { version: 99, entries: [{ agentName: "a", cwd: "/ws", sessionId: "s", createdAt: 1, lastActiveAt: 1 }] },
    );
    const store = createHistoryStore(state, { flushMs: 5 });
    assert.equal(store.entriesFor("a", "/ws").length, 0, "future schema discarded");
    store.upsert({ agentName: "a", cwd: "/ws", sessionId: "s2" });
    store.dispose();
    assert.deepEqual(store.entriesFor("a", "/ws").map((e) => e.sessionId), ["s2"]);
    const rebuilt = createHistoryStore(state, { flushMs: 5 });
    assert.equal(rebuilt.entriesFor("a", "/ws").length, 1, "valid v1 round-trips");
  });

  it("a valid persisted store round-trips through a fresh store instance (persistence)", () => {
    const state = memoryState();
    const first = createHistoryStore(state, { flushMs: 5 });
    first.upsert({ agentName: "a", cwd: "/ws", sessionId: "s1", title: "kept" });
    first.dispose();
    const second = createHistoryStore(state, { flushMs: 5 });
    assert.equal(second.entriesFor("a", "/ws")[0].title, "kept");
  });
});

// --- 06-03 (HIST-04): reconcile-then-prune ----------------------------------

describe("historyStore: reconcile (HIST-04, page-1-never-prunes)", () => {
  function seeded() {
    const store = createHistoryStore(memoryState(), { flushMs: 5 });
    store.upsert({ agentName: "a", cwd: "/ws", sessionId: "remote-1" });
    store.upsert({ agentName: "a", cwd: "/ws", sessionId: "remote-2" });
    store.upsert({ agentName: "a", cwd: "/ws", sessionId: "agent-only" });
    store.upsert({ agentName: "a", cwd: "/other", sessionId: "other-cwd" });
    store.upsert({ agentName: "b", cwd: "/ws", sessionId: "other-agent" });
    return store;
  }

  it("complete + cwd-filtered + error-free prunes entries absent from the page union — exact (agent, cwd, sessionId) key", () => {
    const store = seeded();
    store.reconcile({
      agentName: "a", cwd: "/ws",
      sessions: [{ sessionId: "remote-1" }, { sessionId: "remote-2" }],
      complete: true, cwdFiltered: true, errorFree: true,
    });
    const ids = store.snapshot().map((e) => e.sessionId).sort();
    assert.deepEqual(ids, ["other-agent", "other-cwd", "remote-1", "remote-2"], "'agent-only' pruned; sibling cwd/agent entries untouched");
  });

  it("page-1-of-many input retains everything (nextCursor pending — HIST-04)", () => {
    const store = seeded();
    store.reconcile({
      agentName: "a", cwd: "/ws",
      sessions: [{ sessionId: "remote-1" }],
      complete: false, cwdFiltered: true, errorFree: true,
    });
    assert.equal(store.snapshot().length, 5);
  });

  it("an errored page retains everything", () => {
    const store = seeded();
    store.reconcile({
      agentName: "a", cwd: "/ws",
      sessions: [{ sessionId: "remote-1" }],
      complete: true, cwdFiltered: true, errorFree: false,
    });
    assert.equal(store.snapshot().length, 5);
  });

  it("an unfiltered list retains everything", () => {
    const store = seeded();
    store.reconcile({
      agentName: "a", cwd: "/ws",
      sessions: [{ sessionId: "remote-1" }],
      complete: true, cwdFiltered: false, errorFree: true,
    });
    assert.equal(store.snapshot().length, 5);
  });

  it("a zero-session remote list prunes the (agent, cwd) pair; zero local entries is a no-op", () => {
    const store = seeded();
    store.reconcile({
      agentName: "a", cwd: "/ws", sessions: [],
      complete: true, cwdFiltered: true, errorFree: true,
    });
    assert.equal(store.entriesFor("a", "/ws").length, 0);
    assert.equal(store.snapshot().length, 2);
    // no-op branch: nothing local for this pair
    store.reconcile({
      agentName: "z", cwd: "/nowhere", sessions: [],
      complete: true, cwdFiltered: true, errorFree: true,
    });
    assert.equal(store.snapshot().length, 2);
  });
});

describe("historyStore A04 (deferred durable writes, plan 06.2-27)", () => {
  function deferredState(): WorkspaceStateLike & {
    writes: Array<{ key: string; value: unknown }>;
    settleAll(): Promise<void>;
    rejectNext(e: unknown): void;
  } {
    const writes: Array<{ key: string; value: unknown }> = [];
    const pending: Array<{ resolve(): void; reject(e: unknown): void }> = [];
    return {
      writes,
      get: () => undefined,
      update(key, value) {
        writes.push({ key, value });
        let resolve!: () => void;
        let reject!: (e: unknown) => void;
        const p = new Promise<void>((res, rej) => { resolve = res; reject = rej; });
        pending.push({ resolve, reject });
        return p;
      },
      settleAll: async () => {
        while (pending.length > 0) pending.shift()!.resolve();
      },
      rejectNext: (e) => pending.shift()!.reject(e),
    };
  }

  it("dispose() awaits the REAL update thenable — a deferred write keeps dispose pending", async () => {
    const state = deferredState();
    const store = createHistoryStore(state, { flushMs: 5 });
    store.upsert({ agentName: "demo-agent", cwd: "/ws", sessionId: "s1" });
    let disposed = false;
    const done = Promise.resolve(store.dispose()).then(() => { disposed = true; });
    await new Promise((r) => setImmediate(r));
    assert.equal(disposed, false, "dispose must not resolve while the workspaceState update is deferred");
    assert.equal(state.writes.length, 1, "dispose queued the final debounced write");
    await state.settleAll();
    await done;
    assert.equal(disposed, true);
  });

  it("a failing final write rejects dispose() with the captured failure; the store still flushed once", async () => {
    const state = deferredState();
    const store = createHistoryStore(state, { flushMs: 5 });
    store.upsert({ agentName: "demo-agent", cwd: "/ws", sessionId: "s1" });
    const done = store.dispose();
    await new Promise((r) => setImmediate(r));
    assert.equal(state.writes.length, 1, "dispose queued the final debounced write");
    state.rejectNext(new Error("memento unavailable"));
    await assert.rejects(() => done, /memento unavailable/);
  });
});

// --- 06.3-12 (G-06.3-3): exact-match entry lookup for rung-3 titles ------

describe("historyStore: entryFor (06.3-12 rung-3 exact lookup)", () => {
  function titled() {
    const store = createHistoryStore(memoryState(), { flushMs: 5 });
    store.upsert({ agentName: "a", cwd: "/ws", sessionId: "s1", title: "Kept title" });
    store.upsert({ agentName: "a", cwd: "/ws", sessionId: "s2" }); // no title
    store.upsert({ agentName: "a", cwd: "/other", sessionId: "s1" });
    store.upsert({ agentName: "b", cwd: "/ws", sessionId: "s1" });
    store.dispose();
    return store;
  }

  it("returns the persisted title for the exact (agentName, cwd, sessionId) triple", () => {
    const e = titled().entryFor("a", "/ws", "s1");
    assert.ok(e !== undefined);
    assert.equal(e!.title, "Kept title");
  });

  it("wrong sessionId, cwd, or agentName yields undefined (never a sibling row)", () => {
    const store = titled();
    assert.equal(store.entryFor("a", "/ws", "nope"), undefined);
    assert.equal(store.entryFor("a", "/wrong", "s1"), undefined);
    assert.equal(store.entryFor("b", "/ws", "s1")!.sessionId, "s1", // b's own row exists
      "agentName is part of the key");
    assert.equal(store.entryFor("b", "/ws", "s1")!.title, undefined);
  });

  it("re-caps at the read boundary: an over-length persisted title/firstPrompt comes back capped from every read surface", () => {
    // WR-01: the write-path cap does not protect a tampered or legacy blob —
    // seed workspaceState directly with over-length strings.
    const state = memoryState();
    state.update(HISTORY_STORAGE_KEY, {
      version: 1,
      entries: [{
        agentName: "a", cwd: "/ws", sessionId: "s1",
        title: "t".repeat(FIRST_PROMPT_CAP + 40),
        firstPrompt: "f".repeat(FIRST_PROMPT_CAP + 40),
        createdAt: 1, lastActiveAt: 1,
      }],
    });
    const store = createHistoryStore(state, { flushMs: 5 });
    assert.equal(store.entryFor("a", "/ws", "s1")!.title!.length, FIRST_PROMPT_CAP);
    assert.equal(store.entryFor("a", "/ws", "s1")!.firstPrompt!.length, FIRST_PROMPT_CAP);
    assert.equal(store.entriesFor("a", "/ws")[0].title!.length, FIRST_PROMPT_CAP);
    assert.equal(store.snapshot()[0].title!.length, FIRST_PROMPT_CAP);
  });

  it("is a pure read — no state.update fired", () => {
    const state = memoryState();
    const store = createHistoryStore(state, { flushMs: 5 });
    store.upsert({ agentName: "a", cwd: "/ws", sessionId: "s1", title: "t" });
    store.dispose();
    const writes = state.writes.length;
    store.entryFor("a", "/ws", "s1");
    store.entryFor("a", "/ws", "missing");
    assert.equal(state.writes.length, writes);
  });
});
