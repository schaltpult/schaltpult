// FIX-15 (A-9): activation-owned acquisition inventory and the shared
// shutdown deadline. Ownership outlives maps and root exit; release happens on
// actual retirement only. The deadline is one referenced, cleared timer whose
// expiry callback sweeps synchronous force BEFORE it resolves.

import assert from "node:assert/strict";
import sinon from "sinon";
import {
  createProcessOwnership,
  createShutdownDeadline,
  type ProcessOwner,
} from "../src/host/processOwnership.js";
import { noopLog } from "../src/util/log.js";
import { createRecordingLog } from "./support/recordingLog.js";

function owner(log: string[], overrides: Partial<ProcessOwner> = {}): ProcessOwner {
  return {
    kill: async () => { log.push("kill"); },
    forceKill: () => { log.push("force"); },
    ...overrides,
  };
}

describe("createProcessOwnership (FIX-15)", () => {
  it("settled resolves immediately for an empty inventory", async () => {
    await createProcessOwnership({ log: noopLog }).settled();
  });

  it("settled waits for the final release, including concurrent observers", async () => {
    const ownership = createProcessOwnership({ log: noopLog });
    const a = owner([]);
    const b = owner([]);
    ownership.acquire(a);
    ownership.acquire(b);
    let resolved = 0;
    const observers = [ownership.settled(), ownership.settled()].map((p) => p.then(() => { resolved++; }));
    ownership.release(a);
    await Promise.resolve();
    assert.strictEqual(resolved, 0);
    ownership.release(b);
    await Promise.all(observers);
    assert.strictEqual(resolved, 2);
  });

  it("rejection-arm release wakes settled observers", async () => {
    const ownership = createProcessOwnership({ log: noopLog });
    const a = owner([], { kill: () => Promise.reject(new Error("retired")) });
    ownership.acquire(a);
    const finished = ownership.settled();
    try { await a.kill(); } catch { ownership.release(a); }
    await finished;
    assert.strictEqual(ownership.size(), 0);
  });

  it("empty inventory: killAll/forceAll are no-ops", () => {
    const recorded = createRecordingLog();
    const ownership = createProcessOwnership({ log: recorded.log });
    assert.strictEqual(ownership.size(), 0);
    ownership.killAll();
    ownership.forceAll();
    assert.deepStrictEqual(recorded.entries, []);
  });

  it("acquire tracks one owner; killAll and forceAll act exactly once", () => {
    const calls: string[] = [];
    const ownership = createProcessOwnership({ log: noopLog });
    ownership.acquire(owner(calls));
    assert.strictEqual(ownership.size(), 1);
    ownership.killAll();
    ownership.forceAll();
    assert.deepStrictEqual(calls, ["kill", "force"]);
  });

  it("the same owner acquired twice is one identity — one kill, one force", () => {
    const calls: string[] = [];
    const ownership = createProcessOwnership({ log: noopLog });
    const a = owner(calls);
    ownership.acquire(a);
    ownership.acquire(a);
    assert.strictEqual(ownership.size(), 1);
    ownership.killAll();
    ownership.forceAll();
    assert.deepStrictEqual(calls, ["kill", "force"]);
  });

  it("release is identity-safe: a released owner is never killed or forced", () => {
    const calls: string[] = [];
    const ownership = createProcessOwnership({ log: noopLog });
    const a = owner(calls);
    const b = owner(calls);
    ownership.acquire(a);
    ownership.acquire(b);
    ownership.release(a);
    assert.strictEqual(ownership.size(), 1);
    ownership.killAll();
    ownership.forceAll();
    assert.deepStrictEqual(calls, ["kill", "force"]);
  });

  it("release on the rejection arm removes ownership (actual retirement, either outcome)", async () => {
    const calls: string[] = [];
    const ownership = createProcessOwnership({ log: noopLog });
    const a = owner(calls, { kill: () => Promise.reject(new Error("tree gone")) });
    // The observer contract is two-arm: spawn calls release on fulfillment or
    // rejection. Simulate the rejection arm directly.
    ownership.acquire(a);
    try { await a.kill(); } catch { ownership.release(a); }
    assert.strictEqual(ownership.size(), 0);
    ownership.forceAll();
    assert.deepStrictEqual(calls, []);
  });

  it("a rejecting ordinary kill is observed and logged, never unhandled", async () => {
    const recorded = createRecordingLog();
    const ownership = createProcessOwnership({ log: recorded.log });
    ownership.acquire(owner([], { kill: () => Promise.reject(new Error("kill boom")) }));
    ownership.killAll();
    await new Promise((r) => setImmediate(r));
    assert.ok(
      recorded.entries.some((entry) => entry.level === "error" && entry.line.includes("kill boom")),
      "rejection surfaced through the log at error level",
    );
  });

  it("a throwing ordinary kill never strands siblings", () => {
    const calls: string[] = [];
    const recorded = createRecordingLog();
    const ownership = createProcessOwnership({ log: recorded.log });
    ownership.acquire(owner(calls, { kill: () => { throw new Error("sync boom"); } }));
    ownership.acquire(owner(calls));
    ownership.killAll();
    assert.deepStrictEqual(calls, ["kill"]);
    assert.ok(recorded.entries.some((entry) => entry.level === "error" && entry.line.includes("sync boom")));
  });

  it("per-owner force failure is isolated and logged; siblings still forced", () => {
    const calls: string[] = [];
    const recorded = createRecordingLog();
    const ownership = createProcessOwnership({ log: recorded.log });
    ownership.acquire(owner(calls, { forceKill: () => { throw new Error("force boom"); } }));
    ownership.acquire(owner(calls));
    ownership.forceAll();
    assert.deepStrictEqual(calls, ["force"], "the sibling force still ran");
    assert.ok(recorded.entries.some((entry) => entry.level === "error" && entry.line.includes("force boom")));
  });

  it("forceAll iterates a snapshot: release during the sweep is safe", () => {
    const forced: number[] = [];
    const ownership = createProcessOwnership({ log: noopLog });
    const second = owner([], { forceKill: () => forced.push(2) });
    const first = owner([], { forceKill: () => { forced.push(1); ownership.release(second); } });
    ownership.acquire(first);
    ownership.acquire(second);
    ownership.forceAll();
    assert.deepStrictEqual(forced, [1, 2], "snapshot semantics, no skipped sibling");
  });
});

describe("createShutdownDeadline (FIX-15)", () => {
  it("no force at 2999 ms; force runs before the completion resolves at 3000 ms", async () => {
    const clock = sinon.useFakeTimers();
    try {
      const order: string[] = [];
      const deadline = createShutdownDeadline({
        budgetMs: 3000,
        force: () => order.push("force"),
        log: noopLog,
      });
      void deadline.completion.then(() => order.push("resolved"));
      await clock.tickAsync(2999);
      assert.deepStrictEqual(order, [], "nothing forced before the total budget");
      await clock.tickAsync(1);
      assert.deepStrictEqual(order, ["force", "resolved"], "force precedes expiry resolution");
    } finally {
      clock.restore();
    }
  });

  it("3001 ms never fires twice: the timer is consumed at expiry", async () => {
    const clock = sinon.useFakeTimers();
    try {
      let forced = 0;
      const deadline = createShutdownDeadline({ budgetMs: 3000, force: () => { forced += 1; }, log: noopLog });
      await clock.tickAsync(3001);
      await deadline.completion;
      assert.strictEqual(forced, 1);
      assert.strictEqual(clock.countTimers(), 0, "no timer survives expiry");
    } finally {
      clock.restore();
    }
  });

  it("a throwing force is logged and still resolves the deadline", async () => {
    const clock = sinon.useFakeTimers();
    const recorded = createRecordingLog();
    try {
      const deadline = createShutdownDeadline({
        budgetMs: 3000,
        force: () => { throw new Error("sweep boom"); },
        log: recorded.log,
      });
      await clock.tickAsync(3000);
      await deadline.completion;
      assert.ok(recorded.entries.some((entry) => entry.level === "error" && entry.line.includes("sweep boom")));
    } finally {
      clock.restore();
    }
  });

  it("early cancel clears the referenced timer and never forces", async () => {
    const clock = sinon.useFakeTimers();
    try {
      let forced = 0;
      const deadline = createShutdownDeadline({ budgetMs: 3000, force: () => { forced += 1; }, log: noopLog });
      assert.strictEqual(clock.countTimers(), 1, "one budget timer while pending");
      deadline.cancel();
      assert.strictEqual(clock.countTimers(), 0, "cancel cleared the budget timer");
      await clock.tickAsync(5000);
      assert.strictEqual(forced, 0);
      await deadline.completion;
    } finally {
      clock.restore();
    }
  });

  it("the budget timer is referenced (holds the host while pending)", () => {
    const realSetTimeout = globalThis.setTimeout;
    let captured: NodeJS.Timeout | undefined;
    (globalThis as unknown as { setTimeout: typeof setTimeout }).setTimeout = ((fn: () => void, ms?: number) => {
      captured = realSetTimeout(fn, ms);
      return captured;
    }) as unknown as typeof setTimeout;
    try {
      const deadline = createShutdownDeadline({ budgetMs: 60_000, force: () => {}, log: noopLog });
      assert.ok(captured !== undefined);
      assert.strictEqual(captured.hasRef(), true, "referenced, not unref'd");
      deadline.cancel();
    } finally {
      (globalThis as unknown as { setTimeout: typeof setTimeout }).setTimeout = realSetTimeout;
    }
  });

  it("instances are independent (no module-level shared deadline)", async () => {
    const clock = sinon.useFakeTimers();
    try {
      const order: string[] = [];
      const a = createShutdownDeadline({ budgetMs: 100, force: () => order.push("a"), log: noopLog });
      const b = createShutdownDeadline({ budgetMs: 200, force: () => order.push("b"), log: noopLog });
      await clock.tickAsync(100);
      assert.deepStrictEqual(order, ["a"]);
      b.cancel();
      await a.completion;
      await b.completion;
    } finally {
      clock.restore();
    }
  });
});
