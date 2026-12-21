// 8C (M-5): direct tests for the coalesced snapshot publisher. The scheduler
// is injected, so coalescing is exercised without timers: a manual queue holds
// the flush callbacks the old queueMicrotask would have run.

import assert from "node:assert/strict";
import { createCoalescedPublisher } from "../src/server/coalescedPublisher.js";

type Snapshot = { readonly n: number };
type Sent = { snapshot: Snapshot; revision: number };

function manual(): { schedule(flush: () => void): void; queued(): number; run(): void } {
  const pending: Array<() => void> = [];
  return {
    schedule: flush => { pending.push(flush); },
    queued: () => pending.length,
    run() {
      const next = pending.shift();
      assert.ok(next !== undefined, "a flush was queued");
      next();
    },
  };
}

describe("coalescedPublisher (8C)", () => {
  it("stamps a 1-based revision only when a frame is sent", () => {
    const sent: Sent[] = [];
    let next: Snapshot | undefined;
    const publisher = createCoalescedPublisher<Snapshot>({
      build: () => next,
      send: (snapshot, revision) => sent.push({ snapshot, revision }),
    });

    publisher.publish();
    assert.deepEqual(sent, [], "undefined build sends nothing");

    next = { n: 1 };
    publisher.publish();
    next = { n: 2 };
    publisher.publish();
    assert.deepEqual(sent, [
      { snapshot: { n: 1 }, revision: 1 },
      { snapshot: { n: 2 }, revision: 2 },
    ]);

    next = undefined;
    publisher.publish({ force: true });
    assert.equal(sent.length, 2, "a forced publish still needs a snapshot");
  });

  it("coalesces every scheduled request in one tick into one flush", () => {
    const scheduler = manual();
    const sent: Sent[] = [];
    const publisher = createCoalescedPublisher<Snapshot>({
      build: () => ({ n: sent.length + 1 }),
      send: (snapshot, revision) => sent.push({ snapshot, revision }),
      schedule: scheduler.schedule,
    });

    publisher.schedule();
    publisher.schedule();
    publisher.schedule();
    assert.equal(scheduler.queued(), 1, "the second and third requests coalesce");

    scheduler.run();
    assert.deepEqual(sent, [{ snapshot: { n: 1 }, revision: 1 }]);

    publisher.schedule();
    assert.equal(scheduler.queued(), 1, "a later tick schedules again");
    scheduler.run();
    assert.deepEqual(sent, [
      { snapshot: { n: 1 }, revision: 1 },
      { snapshot: { n: 2 }, revision: 2 },
    ]);
  });

  it("an immediate publish consumes a queued flush", () => {
    const scheduler = manual();
    const sent: Sent[] = [];
    const publisher = createCoalescedPublisher<Snapshot>({
      build: () => ({ n: sent.length + 1 }),
      send: (snapshot, revision) => sent.push({ snapshot, revision }),
      schedule: scheduler.schedule,
    });

    publisher.schedule();
    publisher.publish();
    assert.deepEqual(sent, [{ snapshot: { n: 1 }, revision: 1 }], "the immediate publish wins");

    scheduler.run();
    assert.equal(sent.length, 1, "the stale microtask is a no-op");
  });

  it("dedupes equal serialized snapshots unless forced", () => {
    const sent: Sent[] = [];
    const publisher = createCoalescedPublisher<Snapshot>({
      build: () => ({ n: 1 }),
      send: (snapshot, revision) => sent.push({ snapshot, revision }),
      serialize: snapshot => JSON.stringify(snapshot),
    });

    publisher.publish();
    publisher.publish();
    publisher.publish();
    assert.deepEqual(sent, [{ snapshot: { n: 1 }, revision: 1 }], "one frame for equal content");

    publisher.publish({ force: true });
    assert.deepEqual(sent, [
      { snapshot: { n: 1 }, revision: 1 },
      { snapshot: { n: 1 }, revision: 2 },
    ], "a forced answer is never deduped");
  });

  it("without serialize the builder owns the dedupe (the roots rule)", () => {
    const sent: Sent[] = [];
    const publisher = createCoalescedPublisher<Snapshot>({
      build: () => ({ n: 1 }),
      send: (snapshot, revision) => sent.push({ snapshot, revision }),
    });

    publisher.publish();
    publisher.publish();
    assert.equal(sent.length, 2, "equal snapshots still send; build returns undefined for a repeat");
    assert.deepEqual(sent.map(entry => entry.revision), [1, 2]);
  });

  it("dispose cancels a queued flush and refuses later work", () => {
    const scheduler = manual();
    const sent: Sent[] = [];
    const publisher = createCoalescedPublisher<Snapshot>({
      build: () => ({ n: sent.length + 1 }),
      send: (snapshot, revision) => sent.push({ snapshot, revision }),
      schedule: scheduler.schedule,
    });

    publisher.schedule();
    publisher.dispose();
    scheduler.run();
    assert.deepEqual(sent, [], "a queued flush after dispose sends nothing");

    publisher.publish();
    publisher.publish({ force: true });
    publisher.schedule();
    assert.equal(scheduler.queued(), 0, "a disposed publisher never schedules");
    assert.deepEqual(sent, []);
  });

  it("keeps the revision across scheduled, immediate and forced sends", () => {
    const scheduler = manual();
    const sent: Sent[] = [];
    let n = 0;
    const publisher = createCoalescedPublisher<Snapshot>({
      build: () => ({ n: ++n }),
      send: (snapshot, revision) => sent.push({ snapshot, revision }),
      serialize: snapshot => JSON.stringify(snapshot),
      schedule: scheduler.schedule,
    });

    publisher.schedule();
    scheduler.run();
    publisher.publish();
    publisher.publish({ force: true });
    publisher.schedule();
    scheduler.run();
    assert.deepEqual(sent.map(entry => entry.revision), [1, 2, 3, 4]);
    assert.deepEqual(sent.map(entry => entry.snapshot.n), [1, 2, 3, 4]);
  });
});

// Compile-time proof that an immediate publisher cannot queue a flush: the
// uncoalesced form is expressed by the absent scheduler, not by a silent
// different timing class.
function illegalCombinations(): void {
  const immediate = createCoalescedPublisher<Snapshot>({
    build: () => ({ n: 1 }),
    send: () => {},
  });
  // @ts-expect-error — no coalescing primitive was injected.
  immediate.schedule();
  void immediate;
}
void illegalCombinations;
