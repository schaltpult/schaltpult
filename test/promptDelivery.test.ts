// 8D2 (R-1) P: the prompt delivery/queue module through its public surface with
// a fake ctx. Covers queue ordering and projections, drop settlement, the v2
// cancelled-queue failure and every drain hold gate that the real aggregate
// cannot reach deterministically (no connection, mid-turn v1, retained binding).

import assert from "node:assert/strict";
import type { PromptResult } from "../src/protocol/peer.js";
import { recordingOwner } from "./support/submissionOwner.js";
import { settle } from "./support/ticks.js";
import { makeHarness, states } from "./support/promptDeliveryFixture.js";

describe("promptDelivery (8D2)", () => {
  it("queuedPromptText reads waiting items and the in-flight handoff row, and reports unknown/removed ids absent", async () => {
    const h = makeHarness({ version: 2 });
    const first = h.delivery.enqueuePrompt({ text: "waiting full text" });
    const waitId = first.items[0]!.id;
    assert.deepEqual(h.delivery.queuedPromptText(waitId), { found: true, text: "waiting full text" });
    assert.deepEqual(h.delivery.queuedPromptText("forged"), { found: false });
    assert.equal(h.delivery.removeQueued(waitId), true);
    assert.deepEqual(h.delivery.queuedPromptText(waitId), { found: false });
    assert.equal(h.delivery.removeQueued("forged"), false);

    const pending: Array<() => void> = [];
    h.owner.connection!.peer.prompt = () => new Promise((resolve) => {
      pending.push(() => resolve({ accepted: {}, completion: "response", stopReason: "end_turn" }));
    });
    const queued = h.delivery.enqueuePrompt({ text: "sent handoff text", owner: recordingOwner("act-sent", h.records) });
    const id = queued.items[0]!.id;
    await settle();
    assert.ok(h.delivery.queueProjectionNow().items.some((item) => item.id === id && item.state === "sent"),
      "the v2 handoff row reaches sent while the response is pending");
    assert.deepEqual(h.delivery.queuedPromptText(id), { found: true, text: "sent handoff text" });
    pending[0]!();
    await settle();
    assert.deepEqual(h.delivery.queuedPromptText(id), { found: false }, "settled row leaves the handoff");
  });

  it("settles only owner-carrying items when the queue is cleared", () => {
    const h = makeHarness();
    h.delivery.enqueuePrompt({ text: "owner", owner: recordingOwner("act-1", h.records) });
    h.delivery.enqueuePrompt({ text: "ownerless" });
    h.delivery.clearQueued();
    assert.deepEqual(h.records.dropped, ["act-1"]);
  });

  it("pauses a non-empty queue on Stop and keeps every row (v1)", () => {
    const h = makeHarness({ version: 1 });
    h.delivery.enqueuePrompt({ text: "owner", owner: recordingOwner("act-1", h.records) });
    h.delivery.enqueuePrompt({ text: "draft-one" });
    h.delivery.enqueuePrompt({ text: "draft-two" });
    h.delivery.pauseQueueOnStop(h.owner);
    const projection = h.delivery.queueProjectionNow();
    assert.equal(projection.paused, true);
    assert.equal(projection.count, 3);
    assert.equal(projection.lastDelta, "paused");
    assert.deepEqual(h.records.settled, [], "no queued row is failed on Stop");
    assert.deepEqual(h.records.failures, []);
    assert.deepEqual(h.records.rows, []);
  });

  it("does not pause an empty queue on Stop and is a no-op on unpaused resume", () => {
    const empty = makeHarness({ version: 2 });
    empty.delivery.pauseQueueOnStop(empty.owner);
    assert.equal(empty.delivery.queueProjectionNow().paused, undefined);
    assert.equal(empty.delivery.resumeQueue(), false);

    const h = makeHarness({ version: 1 });
    h.delivery.enqueuePrompt({ text: "one" });
    assert.equal(h.delivery.resumeQueue(), false, "an unpaused queue is not resumable");
  });

  it("drains nothing while paused, keeps new enqueues at the back, and resumes on request", async () => {
    const h = makeHarness({ version: 2 });
    h.delivery.enqueuePrompt({ text: "first" });
    h.delivery.pauseQueueOnStop(h.owner);
    h.delivery.enqueuePrompt({ text: "second" });
    assert.equal(h.delivery.queueProjectionNow().count, 2);
    assert.equal(h.delivery.queueProjectionNow().paused, true);
    h.delivery.scheduleQueueDrain(h.owner);
    await settle();
    assert.deepEqual(h.records.delivered, [], "paused FIFO drains nothing");
    assert.equal(h.delivery.queueProjectionNow().count, 2);
    assert.equal(h.delivery.resumeQueue(), true);
    assert.equal(h.delivery.queueProjectionNow().paused, undefined);
    assert.equal(h.delivery.queueProjectionNow().lastDelta, "resumed");
    await settle();
    assert.deepEqual(h.records.delivered, ["first", "second"], "resume drains the FIFO in order");
  });

  it("ends the pause when removal or clear empties the FIFO", () => {
    const h = makeHarness({ version: 2 });
    const first = h.delivery.enqueuePrompt({ text: "one" });
    h.delivery.pauseQueueOnStop(h.owner);
    assert.equal(h.delivery.removeQueued(first.items[0]!.id), true);
    assert.equal(h.delivery.queueProjectionNow().paused, undefined);
    assert.equal(h.delivery.queueProjectionNow().lastDelta, "removed");

    const cleared = makeHarness({ version: 1 });
    cleared.delivery.enqueuePrompt({ text: "one" });
    cleared.delivery.pauseQueueOnStop(cleared.owner);
    cleared.delivery.clearQueued();
    assert.equal(cleared.delivery.queueProjectionNow().paused, undefined);
    assert.equal(cleared.delivery.queueProjectionNow().lastDelta, "cleared");
  });

  it("holds the drain without a live connection", async () => {
    const h = makeHarness({ connection: false });
    h.delivery.enqueuePrompt({ text: "held" });
    h.delivery.scheduleQueueDrain(h.owner);
    await settle();
    assert.equal(states(h.records).some((row) => row.length === 0), false);
    assert.equal(h.delivery.queueProjectionNow().count, 1);
  });

  it("holds the drain while a v1 turn is running", async () => {
    const h = makeHarness({ version: 1, turn: "running" });
    h.delivery.enqueuePrompt({ text: "held" });
    h.delivery.scheduleQueueDrain(h.owner);
    await settle();
    assert.equal(states(h.records).some((row) => row.length === 0), false);
    assert.equal(h.delivery.queueProjectionNow().count, 1);
  });

  it("holds the drain while a v2 turn is running and drains once idle", async () => {
    const running = makeHarness({ version: 2, turn: "running" });
    running.delivery.enqueuePrompt({ text: "held" });
    running.delivery.scheduleQueueDrain(running.owner);
    await settle();
    assert.deepEqual(running.records.delivered, [], "no queued delivery while the v2 turn runs");
    assert.equal(running.delivery.queueProjectionNow().count, 1);

    const idle = makeHarness({ version: 2, turn: "idle" });
    idle.delivery.enqueuePrompt({ text: "goes" });
    await settle();
    assert.deepEqual(idle.records.delivered, ["goes"], "the idle v2 queue drains");
    assert.equal(idle.delivery.queueProjectionNow().count, 0);
  });

  it("clears only waiting rows while a handoff row remains, and refuses a handoff remove", async () => {
    const h = makeHarness({ version: 2 });
    let finish!: () => void;
    h.owner.connection!.peer.prompt = () => new Promise((resolve) => {
      finish = () => resolve({ accepted: { messageId: "m1" }, completion: "state" });
    });
    h.delivery.enqueuePrompt({ text: "handoff", owner: recordingOwner("act-handoff", h.records) });
    await settle();
    const handoff = h.delivery.queueProjectionNow();
    assert.equal(handoff.items.length, 1);
    assert.ok(handoff.items[0]!.state !== undefined, "the delivery row is the handoff row");
    assert.equal(handoff.count, 0, "a handoff row alone is not a queued row");
    assert.equal(h.delivery.removeQueued(handoff.items[0]!.id), false, "a handoff row remove is refused");
    assert.ok(h.delivery.queueProjectionNow().items.some((item) => item.id === handoff.items[0]!.id),
      "the refused remove changed nothing");

    h.delivery.enqueuePrompt({ text: "q1" });
    h.delivery.enqueuePrompt({ text: "q2" });
    const before = h.delivery.queueProjectionNow();
    assert.equal(before.count, 2);
    assert.equal(before.items.length, 3, "handoff row first, then two waiting rows");
    h.delivery.clearQueued();
    const after = h.delivery.queueProjectionNow();
    assert.equal(after.count, 0);
    assert.equal(after.items.length, 1, "Clear removes only the queued rows");
    assert.equal(after.items[0]!.id, handoff.items[0]!.id);
    assert.equal(after.lastDelta, "cleared");
    finish();
    await settle();
  });

  it("holds the drain on a retained failed-open binding", async () => {
    const h = makeHarness({
      binding: { state: "failed-open", sessionId: "s1", reason: "error", intent: { kind: "reconnect-restore" } },
    });
    h.delivery.enqueuePrompt({ text: "held" });
    h.delivery.scheduleQueueDrain(h.owner);
    await settle();
    assert.equal(states(h.records).some((row) => row.length === 0), false);
    assert.equal(h.delivery.queueProjectionNow().count, 1);
  });

});
