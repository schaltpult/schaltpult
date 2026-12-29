// A04 (plan 06.2-27): the shared versioned durable-write seam — immutable
// payload capture, FIFO serialization over the real update thenable, flush()
// awaits actual persistence and reports captured failures.

import assert from "node:assert/strict";
import { createVersionedWriter, type VersionedWriterPorts } from "../src/storage/versionedWriter.js";
import type { Log } from "../src/util/log.js";
import { createRecordingLog, type RecordingLog } from "./support/recordingLog.js";
import { deferred, type Deferred } from "./support/deferred.js";
import { settle } from "./support/ticks.js";

type Gate = Deferred<void>;

type Recorded = { key: string; value: unknown };

function portsFor(recorded: RecordingLog = createRecordingLog()): VersionedWriterPorts & {
  calls: Recorded[];
  recorded: RecordingLog;
  gate(): Gate;
} {
  const calls: Recorded[] = [];
  let pending: Gate | undefined;
  return {
    calls,
    recorded,
    update(key, value) {
      calls.push({ key, value });
      pending = deferred<void>();
      return pending.promise;
    },
    log: recorded.log as Log,
    gate: () => (pending ??= deferred<void>()),
  };
}

describe("versionedWriter (A04)", () => {
  it("flush() stays pending until the real update thenable settles", async () => {
    const ports = portsFor();
    const writer = createVersionedWriter(ports);
    writer.write("k", { version: 1 });
    assert.equal(ports.calls.length, 1, "idle queue starts the head write synchronously");
    let flushed = false;
    const flushPromise = writer.flush().then(() => { flushed = true; });
    await settle();
    assert.equal(flushed, false, "flush must not resolve while the update thenable is pending");
    ports.gate().resolve();
    await flushPromise;
    assert.equal(flushed, true);
  });

  it("mutation after enqueue cannot alter the captured payload", async () => {
    const ports = portsFor();
    const writer = createVersionedWriter(ports);
    const payload = { version: 1, entries: [{ id: "a" }] };
    writer.write("k", payload);
    payload.version = 99;
    (payload.entries[0] as { id: string }).id = "mutated";
    payload.entries.push({ id: "b" });
    const gate = ports.gate();
    gate.resolve();
    await writer.flush();
    assert.deepEqual(ports.calls[0].value, { version: 1, entries: [{ id: "a" }] },
      "the writer captures an immutable clone at enqueue time");
  });

  it("writes are FIFO-serialized: the second update starts only after the first settles", async () => {
    const ports = portsFor();
    const writer = createVersionedWriter(ports);
    writer.write("k", 1);
    writer.write("k", 2);
    assert.equal(ports.calls.length, 1, "second write must wait for the first thenable");
    const first = ports.gate();
    first.resolve();
    await settle();
    assert.equal(ports.calls.length, 2, "second write proceeds after the first settles");
    ports.gate().resolve();
    await writer.flush();
  });

  it("a rejected write is reported by flush and later writes still proceed; a clean later flush resolves", async () => {
    const ports = portsFor();
    const writer = createVersionedWriter(ports);
    writer.write("k", 1);
    ports.gate().reject(new Error("disk full"));
    await assert.rejects(() => writer.flush(), /disk full/,
      "flush rejects with the captured failure since the prior flush");
    assert.ok(
      ports.recorded.entries.length === 1
      && ports.recorded.entries[0]!.level === "error"
      && ports.recorded.entries[0]!.line.includes("workspaceState.update failed")
      && ports.recorded.entries[0]!.line.includes("disk full"),
      "the failure is logged through the caller's port exactly once at error level",
    );
    writer.write("k", 2);
    await settle(); // the second update has started
    ports.gate().resolve();
    await writer.flush(); // clean flush succeeds after the reported failure
    assert.equal(ports.calls.length, 2, "writes continue after a rejection");
  });

  it("a write arriving in the settle gap of two queued writes still lands last", async () => {
    const recorded = createRecordingLog();
    const calls: number[] = [];
    const gates: Array<{ value: number; gate: Gate }> = [];
    let stored: number | undefined;
    const writer = createVersionedWriter({
      update(_key, value) {
        const n = value as number;
        calls.push(n);
        const gate = deferred<void>();
        gates.push({ value: n, gate });
        return gate.promise;
      },
      log: recorded.log as Log,
    });
    const resolveGate = (index: number): void => {
      const entry = gates[index]!;
      stored = entry.value;
      entry.gate.resolve();
    };
    writer.write("k", 1);
    writer.write("k", 2);
    assert.deepEqual(calls, [1], "the second write waits behind the first");
    // The gap: write 1 settles, write 2 is queued but has not started yet.
    void gates[0]!.gate.promise.then(() => { writer.write("k", 3); });
    resolveGate(0);
    await settle();
    resolveGate(1);
    await settle();
    assert.equal(gates.length, 3, "write 3 starts only after write 2 settles");
    resolveGate(2);
    await settle();
    await writer.flush();
    assert.deepEqual(calls, [1, 2, 3], "writes start in call order");
    assert.equal(stored, 3, "the last write's value is the final stored value");
  });
});
