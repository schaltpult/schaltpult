// 51-03 (QUEUE-01): acceptance routes a busy submission into the chat-shared
// FIFO, send-now on v1 downgrades to queue, and connecting chats queue until ready.

import assert from "node:assert/strict";
import { RequestError } from "@agentclientprotocol/sdk/unstable";
import { routeChatSubmission } from "../src/application/submissionRouting.js";
import { settleTicks } from "./support/ticks.js";
import { deferred } from "./support/deferred.js";
import {
  accept,
  blockedPrompt,
  chatOf,
  createFixture,
  deltaOf,
  ENTRY,
  identity,
  promptTextOf,
  recordOf,
  startedChat,
  viewState,
  type Fixture,
} from "./support/queuedSubmissionFixture.js";
import type { AcceptSubmitOutcome } from "../src/application/submissionTypes.js";
import type { SubmissionAcceptanceRecord } from "../src/application/submissionAcceptance.js";
import type { QueuedPromptProjection } from "../src/chat/promptQueue.js";

describe("51-03 queued submission route (QUEUE-01)", () => {
  it("a busy submission is accepted, queued, delivered after the running turn and settled sent", async () => {
    const { entered, release, overrides } = blockedPrompt();
    const f = createFixture({ port: true, agentOverrides: overrides });
    const chatId = await startedChat(f);
    const chat = chatOf(f, chatId);
    const first = accept(f, chatId, { actionId: "t1", text: "first" });
    await entered.promise;
    f.accepted.length = 0;

    const queued = await accept(f, chatId, { actionId: "q1", text: "second" });
    assert.strictEqual(queued.status, "queued");
    assert.equal(f.accepted.length, 1, "onAccepted fired once for the queued submission");
    assert.equal(recordOf(queued).outcome, "accepted", "the capture stays accepted until delivery settles");
    assert.equal(chat.queuedProjection().count, 1, "the busy submission joined the shared FIFO");
    assert.equal(f.requests.prompt.length, 1, "nothing is delivered while the running turn owns the slot");

    release.resolve();
    assert.strictEqual((await first).status, "accepted-and-sent");
    await settleTicks();

    assert.equal(f.requests.prompt.length, 2, "exactly one more prompt RPC for the queued item");
    assert.equal(promptTextOf(f.requests.prompt[1]), "second");
    assert.equal(
      f.service.acceptance().record(identity(chatId), "q1")?.outcome,
      "sent",
      "the queued item settled under its own action id",
    );
    assert.deepEqual(f.settlements, [], "a delivered queued item never reaches the failed-work port");
  });

  it("back-to-back same-tick sends enqueue in acceptance order", async () => {
    const { entered, release, overrides } = blockedPrompt();
    const f = createFixture({ port: true, agentOverrides: overrides });
    const chatId = await startedChat(f);
    const first = accept(f, chatId, { actionId: "t1", text: "first" });
    await entered.promise;

    const one = accept(f, chatId, { actionId: "q1", text: "one" });
    const two = accept(f, chatId, { actionId: "q2", text: "two" });
    assert.strictEqual((await one).status, "queued");
    assert.strictEqual((await two).status, "queued");
    assert.equal(chatOf(f, chatId).queuedProjection().count, 2);

    release.resolve();
    await first;
    await settleTicks();

    assert.deepEqual(
      f.requests.prompt.map(promptTextOf),
      ["first", "one", "two"],
      "the FIFO order equals acceptance order",
    );
  });

  it("without the owner port a busy send is still refused busy and queues nothing", async () => {
    const { entered, release, overrides } = blockedPrompt();
    const f = createFixture({ agentOverrides: overrides });
    const chatId = await startedChat(f);
    const first = accept(f, chatId, { actionId: "t1", text: "first" });
    await entered.promise;

    const busy = await accept(f, chatId, { actionId: "q1", text: "while busy" });
    assert.strictEqual(busy.status, "refused");
    assert.equal((busy as { reason: string }).reason, "busy");
    assert.equal(chatOf(f, chatId).queuedProjection().count, 0, "a port-less service never queues");

    release.resolve();
    assert.strictEqual((await first).status, "accepted-and-sent");
    await settleTicks();
    assert.equal(f.requests.prompt.length, 1, "the refused busy send never prompted");
  });

  it("replaying a queued action id never enqueues a second item", async () => {
    const { entered, release, overrides } = blockedPrompt();
    const f = createFixture({ port: true, agentOverrides: overrides });
    const chatId = await startedChat(f);
    const first = accept(f, chatId, { actionId: "t1", text: "first" });
    await entered.promise;

    assert.strictEqual((await accept(f, chatId, { actionId: "q1", text: "second" })).status, "queued");
    const replay = await accept(f, chatId, { actionId: "q1", text: "second" });
    assert.strictEqual(replay.status, "replayed");
    assert.equal(chatOf(f, chatId).queuedProjection().count, 1, "a replay adds no second item");

    release.resolve();
    await first;
    await settleTicks();
    assert.deepEqual(f.requests.prompt.map(promptTextOf), ["first", "second"]);
  });

  it("idle with a non-empty FIFO queues behind the waiting row (queue-steer §11.11)", async () => {
    const gates: Array<{ resolve(): void; promise: Promise<void> }> = [];
    const f = createFixture({
      port: true,
      agentOverrides: {
        prompt: async () => {
          const gate = deferred<void>();
          gates.push(gate);
          await gate.promise;
          return { stopReason: "end_turn" as const };
        },
      },
    });
    const chatId = await startedChat(f);
    const chat = chatOf(f, chatId);
    // Idle, but a waiting row exists before its drain microtask runs.
    chat.enqueuePrompt({ text: "waiting head" });
    const second = accept(f, chatId, { actionId: "q2", text: "second" });
    const immediate = chat.queuedProjection();
    assert.equal(immediate.count, 2, "the idle submission joins the FIFO behind the waiting head");
    assert.deepEqual(immediate.items.map((item) => item.preview), ["waiting head", "second"]);
    assert.strictEqual((await second).status, "queued");

    for (let i = 0; i < 20 && f.requests.prompt.length < 1; i += 1) await settleTicks();
    assert.equal(f.requests.prompt.length, 1, "only the waiting head drains");
    assert.equal(promptTextOf(f.requests.prompt[0]), "waiting head", "the head goes first");
    assert.equal(chat.queuedProjection().count, 1, "the new submission still waits");

    gates[0]!.resolve();
    for (let i = 0; i < 20 && f.requests.prompt.length < 2; i += 1) await settleTicks();
    assert.equal(f.requests.prompt.length, 2);
    assert.equal(promptTextOf(f.requests.prompt[1]), "second");
    gates[1]?.resolve();
    await settleTicks();
  });

  it("a submission while paused joins the back of the paused FIFO instead of sending (queue-steer §5.5)", async () => {
    const entered = deferred<void>();
    const release = deferred<void>();
    let call = 0;
    const f = createFixture({
      port: true,
      agentOverrides: {
        prompt: async () => {
          call += 1;
          if (call === 1) { entered.resolve(); await release.promise; return { stopReason: "cancelled" as const }; }
          return { stopReason: "end_turn" as const };
        },
      },
    });
    const chatId = await startedChat(f);
    const chat = chatOf(f, chatId);
    const first = accept(f, chatId, { actionId: "t1", text: "first" });
    await entered.promise;
    assert.strictEqual((await accept(f, chatId, { actionId: "q1", text: "q1" })).status, "queued");
    const identity = chat.turnIdentity();
    assert.equal(identity.status, "active");
    if (identity.status !== "active") return;
    assert.equal(await chat.cancelTurn({ generation: identity.generation, turnToken: identity.turnToken }), true);
    release.resolve();
    await first;
    await settleTicks();
    const paused = chat.queuedProjection();
    assert.equal(paused.paused, true);
    assert.equal(paused.count, 1);
    assert.equal(chat.busyForSend(), true, "the paused FIFO still counts as busy for send");

    assert.strictEqual((await accept(f, chatId, { actionId: "q2", text: "q2" })).status, "queued");
    const after = chat.queuedProjection();
    assert.equal(after.count, 2);
    assert.equal(after.paused, true);
    assert.deepEqual(after.items.map((item) => item.preview), ["q1", "q2"]);
    assert.deepEqual(f.requests.prompt.map(promptTextOf), ["first"], "nothing sends while paused");

    assert.equal(chat.resumeQueue(), true);
    for (let i = 0; i < 20 && f.requests.prompt.length < 2; i += 1) await settleTicks();
    assert.equal(promptTextOf(f.requests.prompt[1]!), "q1", "Send queued drains the head first");
  });
});

// 51-03 (QUEUE-02/QUEUE-03): acceptance order, identity and captured-cancel
// fencing at the aggregate/service layer.
describe("51-03 QUEUE-02/QUEUE-03 aggregate evidence", () => {
  it("identical texts are two items with distinct wire ids and distinct action ids, delivered in order", async () => {
    const { entered, release, overrides } = blockedPrompt();
    const f = createFixture({ port: true, agentOverrides: overrides });
    const chatId = await startedChat(f);
    const chat = chatOf(f, chatId);
    const first = accept(f, chatId, { actionId: "t1", text: "first" });
    await entered.promise;

    assert.strictEqual((await accept(f, chatId, { actionId: "a1", text: "same" })).status, "queued");
    assert.strictEqual((await accept(f, chatId, { actionId: "a2", text: "same" })).status, "queued");
    const items = chat.queuedProjection().items;
    assert.equal(items.length, 2);
    assert.notEqual(items[0]!.id, items[1]!.id, "the wire ids stay distinct");
    assert.ok(f.service.acceptance().record(identity(chatId), "a1"));
    assert.ok(f.service.acceptance().record(identity(chatId), "a2"));

    release.resolve();
    await first;
    await settleTicks();
    assert.deepEqual(f.requests.prompt.map(promptTextOf), ["first", "same", "same"]);
  });

  it("removing the middle of three queued items keeps the other two in their original order", async () => {
    const { entered, release, overrides } = blockedPrompt();
    const f = createFixture({ port: true, agentOverrides: overrides });
    const chatId = await startedChat(f);
    const chat = chatOf(f, chatId);
    const first = accept(f, chatId, { actionId: "t1", text: "first" });
    await entered.promise;

    for (const [actionId, text] of [["a", "A"], ["b", "B"], ["c", "C"]] as const) {
      assert.strictEqual((await accept(f, chatId, { actionId, text })).status, "queued");
    }
    const before = chat.queuedProjection().items.map((item) => item.id);
    assert.equal(chat.removeQueued(before[1]!), true);
    assert.deepEqual(chat.queuedProjection().items.map((item) => item.id), [before[0], before[2]]);

    release.resolve();
    await first;
    await settleTicks();
    assert.deepEqual(f.requests.prompt.map(promptTextOf), ["first", "A", "C"]);
  });

  it("51 gap: remove and clear release a queued capture without failed work", async () => {
    const { entered, release, overrides } = blockedPrompt();
    const f = createFixture({ port: true, agentOverrides: overrides });
    const chatId = await startedChat(f);
    const chat = chatOf(f, chatId);
    const first = accept(f, chatId, { actionId: "t1", text: "first" });
    await entered.promise;
    assert.strictEqual((await accept(f, chatId, { actionId: "a1", text: "A" })).status, "queued");
    assert.strictEqual((await accept(f, chatId, { actionId: "a2", text: "B" })).status, "queued");
    f.settlements.length = 0;

    assert.equal(chat.removeQueued(chat.queuedProjection().items[0]!.id), true);
    assert.equal(
      f.service.acceptance().record(identity(chatId), "a1"),
      undefined,
      "the removed capture is released",
    );
    assert.deepEqual(f.settlements, [], "a queue remove is not a failed-work settlement");

    chat.clearQueued();
    assert.equal(
      f.service.acceptance().record(identity(chatId), "a2"),
      undefined,
      "the cleared capture is released",
    );
    assert.deepEqual(f.settlements, [], "a queue clear is not a failed-work settlement");
    assert.equal(chat.queuedProjection().count, 0);

    release.resolve();
    await first;
    await settleTicks();
    assert.deepEqual(f.requests.prompt.map(promptTextOf), ["first"], "nothing dropped is delivered");
  });
});

describe("send-now on v1 while busy downgrades to queue (queue-steer §6.1)", () => {
  it("accepts the stale send-now intent into the FIFO and stores mode queue", async () => {
    const { entered, release, overrides } = blockedPrompt();
    const f = createFixture({ port: true, agentOverrides: overrides });
    const chatId = await startedChat(f);
    const chat = chatOf(f, chatId);
    const first = accept(f, chatId, { actionId: "t1", text: "first" });
    await entered.promise;
    const downgraded = await accept(f, chatId, { actionId: "s1", text: "send now on v1", mode: "send-now" });
    assert.strictEqual(downgraded.status, "queued");
    const record = recordOf(downgraded);
    assert.equal(record.mode, "queue", "the stored submission records the v1 downgrade");
    assert.equal(chat.queuedProjection().count, 1, "it joins the FIFO and counts");
    assert.equal(f.requests.prompt.length, 1, "nothing is sent mid-turn on v1");

    release.resolve();
    await first;
    await settleTicks();
    assert.equal(f.requests.prompt.length, 2);
    assert.equal(promptTextOf(f.requests.prompt[1]), "send now on v1");
    assert.equal(f.service.acceptance().record(identity(chatId), "s1")?.outcome, "sent");
  });

  it("replays a send-now submission as the same action when only busy routing changes its mode", async () => {
    const { entered, release, overrides } = blockedPrompt();
    const f = createFixture({ port: true, agentOverrides: overrides });
    const chatId = await startedChat(f);
    const first = accept(f, chatId, { actionId: "now-1", text: "send now once", mode: "send-now" });
    await entered.promise;
    const busyReplay = await accept(f, chatId, { actionId: "now-1", text: "send now once", mode: "send-now" });
    assert.strictEqual(busyReplay.status, "replayed", "the same requested mode is the same action");
    assert.equal(f.requests.prompt.length, 1, "the retry sends no second prompt");
    assert.equal(chatOf(f, chatId).queuedProjection().count, 0, "the retry queues nothing");
    const conflict = await accept(f, chatId, { actionId: "now-1", text: "send now once", mode: "queue" });
    assert.strictEqual(conflict.status, "refused");
    assert.equal((conflict as { reason?: string }).reason, "action-conflict", "a different requested mode stays a conflict");
    release.resolve();
    assert.strictEqual((await first).status, "accepted-and-sent");
  });
});

describe("queue until ready", () => {
  it("a submission while the chat connects routes to the queue and is delivered once ready", async () => {
    const gate = deferred<void>();
    const f = createFixture({ initializeGate: gate.promise });
    const started = f.service.startConversation(ENTRY);
    for (let i = 0; i < 50 && f.registry.all().length === 0; i += 1) await settleTicks();
    const chatId = f.registry.all()[0]!.chatId;
    const chat = chatOf(f, chatId);
    for (let i = 0; i < 50 && chat.state().lifecycle.phase !== "connecting"; i += 1) await settleTicks();
    assert.equal(chat.state().lifecycle.phase, "connecting");
    assert.equal(chat.busyForSend(), true, "a connecting chat is busy for send");
    // The VS Code composer routes with the queue always available.
    assert.equal(routeChatSubmission(chat, { queueAvailable: true }), "queue");
    chat.enqueuePrompt({ text: "early" });
    for (let i = 0; i < 20; i += 1) await settleTicks();
    assert.equal(f.requests.prompt.length, 0, "nothing is sent before the chat is ready");

    gate.resolve();
    const outcome = await started;
    assert.equal(outcome.status, "started");
    for (let i = 0; i < 200 && f.requests.prompt.length === 0; i += 1) await settleTicks();
    assert.deepEqual(f.requests.prompt.map(promptTextOf), ["early"], "the queued prompt is delivered once ready");
    assert.equal(chat.busyForSend(), false, "ready and idle again after delivery");
  });
});
