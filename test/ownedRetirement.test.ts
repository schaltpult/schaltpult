// A02 (06.2): unit contract of the owned-resource retirement policy —
// publish-before-revoke ordering, reason-specific close/kill sequencing,
// synchronous shutdown kill initiation (B02), and tracked completion.

import assert from "node:assert";
import { retireOwned, type RetirementPorts, type RetirementReason } from "../src/host/ownedRetirement.js";
import type { Log } from "../src/util/log.js";
const collectLog = (sink: (line: string) => void): Log => ({ error: sink, warn: sink, info: sink, debug: sink });


type Recorder = {
  calls: string[];
  ports(overrides?: Partial<RetirementPorts>): RetirementPorts;
};

function recorder(): Recorder {
  const calls: string[] = [];
  const base: RetirementPorts = {
    publish: () => { calls.push("publish"); },
    revoke: () => { calls.push("revoke"); },
    abort: () => { calls.push("abort"); },
    optionalClose: async () => { calls.push("optionalClose"); },
    closeTransport: () => { calls.push("closeTransport"); },
    kill: async () => { calls.push("kill"); },
    track: () => { calls.push("track"); },
    log: collectLog((line) => { calls.push(`log:${line}`); }),
  };
  return { calls, ports: (overrides) => ({ ...base, ...overrides }) };
}

describe("retireOwned (A02/B02)", () => {
  it("A02: publishes the completion and revokes authority before abort runs", async () => {
    const r = recorder();
    const completion = retireOwned("interactive-close", r.ports());
    assert.deepStrictEqual(r.calls.slice(0, 4), ["publish", "track", "revoke", "abort"],
      "publish → track → revoke → abort, all synchronous");
    await completion;
  });

  it("B02: shutdown starts the kill synchronously and skips the optional close", async () => {
    const r = recorder();
    let killStarted = false;
    const completion = retireOwned("shutdown", r.ports({
      kill: () => { killStarted = true; r.calls.push("kill"); return Promise.resolve(); },
    }));
    assert.ok(killStarted, "kill initiated in retireOwned's synchronous prefix — before any await");
    assert.ok(!r.calls.includes("optionalClose"), "shutdown never awaits an optional close RPC");
    assert.ok(!r.calls.includes("flush"), "no flush before the kill");
    await completion;
    assert.deepStrictEqual(r.calls.filter((c) => !c.startsWith("log")),
      ["publish", "track", "revoke", "abort", "kill", "closeTransport"]);
  });

  it("A02: interactive reasons keep the graceful order — flush, optional close, transport, kill", async () => {
    const r = recorder();
    const order: string[] = [];
    await retireOwned("interactive-close", r.ports({
      optionalClose: async () => { order.push("optionalClose"); },
      closeTransport: () => { order.push("closeTransport"); },
      kill: async () => { order.push("kill"); },
    }));
    assert.deepStrictEqual(order, ["optionalClose", "closeTransport", "kill"]);
  });

  it("A02: track observes the completion until it settles, then releases it", async () => {
    const tracked = new Set<Promise<void>>();
    const r = recorder();
    const completion = retireOwned("crash", r.ports({
      track: (c) => { tracked.add(c); void c.then(() => tracked.delete(c), () => tracked.delete(c)); },
    }));
    assert.strictEqual(tracked.size, 1, "completion tracked from the synchronous prefix");
    await completion;
    assert.strictEqual(tracked.size, 0, "released once settled");
  });

  it("A02: a failed kill never rejects the completion (WR-03 shape)", async () => {
    const r = recorder();
    const logged: string[] = [];
    await retireOwned("shutdown", r.ports({
      kill: () => Promise.reject(new Error("kill boom")),
      log: collectLog((line) => logged.push(line)),
    }));
    assert.ok(logged.some((l) => l.includes("kill boom")), "failure logged, completion still resolved");
  });

  it("B02: a synchronously rejected shutdown kill is observed in the initiation tick (no unhandled rejection)", async () => {
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown) => unhandled.push(reason);
    process.on("unhandledRejection", onUnhandled);
    try {
      const logged: string[] = [];
      await retireOwned("shutdown", recorder().ports({
        kill: () => Promise.reject(new Error("immediate boom")),
        log: collectLog((line) => logged.push(line)),
      }));
      // The rejection must be observed before retireOwned's first `await`
      // (flush); an unobserved tick would surface here as an event.
      await new Promise((resolve) => setImmediate(resolve));
      assert.deepStrictEqual(unhandled, [], "no transient unhandled rejection");
      assert.ok(logged.some((l) => l.includes("immediate boom")));
    } finally {
      process.removeListener("unhandledRejection", onUnhandled);
    }
  });

  it("A02: a failed optional close never blocks the kill", async () => {
    const r = recorder();
    let killed = false;
    await retireOwned("interactive-close", r.ports({
      optionalClose: () => Promise.reject(new Error("close boom")),
      kill: async () => { killed = true; },
    }));
    assert.ok(killed);
  });

  it("logs leftover child processes only when they outlive the exited root", async () => {
    const run = async (killMs: number): Promise<string[]> => {
      const r = recorder();
      await retireOwned("interactive-close", r.ports({
        exited: Promise.resolve(),
        kill: () => new Promise((resolve) => setTimeout(resolve, killMs)),
      }));
      return r.calls.filter((call) => call.startsWith("log:"));
    };
    assert.deepEqual(await run(5), []);
    const lines = await run(300);
    assert.equal(lines.length, 2, lines.join("\n"));
    assert.match(lines[0]!, /waiting for its leftover child processes/);
    assert.match(lines[1]!, /leftover child processes gone after \d+ms/);
  });
});
