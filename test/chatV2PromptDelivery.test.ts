// V9 P: v2 prompt delivery rules without a real agent — a hand-built AcpPeer
// makes the one-in-flight send order, the echo-at-insertion buffer (and its
// bound) and the idempotency key observable frame by frame.


import assert from "node:assert/strict";
import { promptTextOf } from "./support/v1Updates.js";
import { RequestError } from "@agentclientprotocol/sdk/unstable";
import { createChatAggregate } from "../src/chat/chatAggregate.js";
import type {
  ChatAggregate,
  ChatAggregateDeps,
  ChatConnection,
  ChatHooks,
  OutEnvelope,
  PromptSendOptions,
} from "../src/chat/chatTypes.js";
import type { NewSessionResult } from "../src/protocol/peer.js";
import type { ProtocolVersion } from "../src/domain/agentProtocol.js";
import type { PeerCapabilities } from "../src/connection/initializeTypes.js";
import type { InitializeResult } from "../src/connection/initializeTypes.js";
import type { AgentDefinition } from "../src/connection/spawnTypes.js";
import type { QueuedPromptProjection } from "../src/chat/promptQueue.js";
import { BASE_CAPABILITIES } from "./support/fakePeer.js";
import { settle, settleTicks, until } from "./support/ticks.js";
import type { Log } from "../src/util/log.js";
import { recordingOwner } from "./support/submissionOwner.js";
import { makeFixture, promptText, settleTurn, startPrompt, users, type Fixture } from "./support/v2DeliveryFixture.js";

describe("v2 prompt delivery rules (V9)", () => {
  it("sends the next queued prompt only after the turn settles on v2", async () => {
    const f = makeFixture(2);
    await f.chat.start();
    const first = startPrompt(f, "first");
    await until(() => f.prompts.length === 1);
    assert.equal(f.chat.state().turn.phase, "running", "v2 starts the turn optimistically");
    f.chat.enqueuePrompt({ text: "second", owner: recordingOwner("action-2", f), idempotencyKey: "key-second" });
    await settleTicks(20);
    assert.equal(f.prompts.length, 1, "one session/prompt in flight per chat");
    assert.equal(f.chat.queuedProjection().count, 1, "the queued item waits in the FIFO");
    assert.equal(f.chat.queuedProjection().items[0]!.state, undefined, "no handoff row while the turn runs");
    f.prompts[0]!.deferred.resolve({ accepted: { messageId: "m1" }, completion: "state" });
    await first;
    await settleTicks(20);
    assert.equal(f.prompts.length, 1, "the prompt response alone never drains the queue");
    settleTurn(f);
    await until(() => f.prompts.length === 2);
    assert.equal(f.prompts[1]!.idempotencyKey, "key-second", "the queued item's stored key is sent");
    assert.equal(f.chat.queuedProjection().count, 0, "the shifted handoff row is not a queued row");
    f.prompts[1]!.deferred.resolve({ accepted: { messageId: "m2" }, completion: "state" });
  });

  it("queue mode: two queued prompts wait until settlement, then the first handoff leaves count 1 (§11.1)", async () => {
    const f = makeFixture(2);
    await f.chat.start();
    const first = startPrompt(f, "turn");
    await until(() => f.prompts.length === 1);
    f.chat.enqueuePrompt({ text: "q1", owner: recordingOwner("act-q1", f) });
    f.chat.enqueuePrompt({ text: "q2", owner: recordingOwner("act-q2", f) });
    const queued = f.chat.queuedProjection();
    assert.equal(queued.count, 2, "both queued rows count");
    assert.equal(queued.items.length, 2);
    assert.deepEqual(queued.items.map((item) => item.state), [undefined, undefined], "no row claims Sending now");
    await settleTicks(20);
    assert.equal(f.prompts.length, 1, "neither queued message is sent mid-turn");

    f.prompts[0]!.deferred.resolve({ accepted: { messageId: "m0" }, completion: "state" });
    await first;
    settleTurn(f);
    await until(() => f.prompts.length === 2, "first queued item drains at settlement");
    const after = f.chat.queuedProjection();
    assert.equal(after.count, 1, "the handoff row is not counted; the second queued row is");
    assert.equal(after.items.length, 2);
    assert.equal(after.items[0]!.preview, "q1");
    assert.ok(after.items[0]!.state === "sent" || after.items[0]!.state === "delivering", "first is the handoff row");
    assert.equal(after.items[1]!.preview, "q2");
    assert.equal(after.items[1]!.state, undefined);
    f.prompts[1]!.deferred.resolve({ accepted: { messageId: "m1" }, completion: "state" });
    settleTurn(f, "cancelled");
    await until(() => f.prompts.length === 3, "second queued item drains at the next settlement");
    f.prompts[2]!.deferred.resolve({ accepted: { messageId: "m2" }, completion: "state" });
    await settle();
  });

  it("buffers an early user_message until the response names its id, then shows the bubble", async () => {
    const f = makeFixture(2);
    await f.chat.start();
    const prompting = startPrompt(f, "submitted");
    await until(() => f.prompts.length === 1);
    const message = {
      kind: "message",
      role: "user",
      messageId: "u1",
      content: { kind: "set", value: [{ type: "text", text: "agent echo" }] },
    };
    f.update({ sessionId: "s1", update: message });
    assert.equal(users(f).length, 0, "the v2 bubble waits for insertion");
    f.prompts[0]!.deferred.resolve({ accepted: { messageId: "u1" }, completion: "state" });
    await prompting;
    assert.deepEqual(users(f).map((row) => row.text), ["agent echo"]);
  });

  it("bounds the early-update buffer to 32 ids and logs the drop", async () => {
    const f = makeFixture(2);
    await f.chat.start();
    const prompting = startPrompt(f, "bound");
    await until(() => f.prompts.length === 1);
    for (let i = 1; i <= 33; i += 1) {
      f.update({
        sessionId: "s1",
        update: {
          kind: "message",
          role: "user",
          messageId: `u${i}`,
          content: { kind: "set", value: [{ type: "text", text: `text-${i}` }] },
        },
      });
    }
    assert.ok(f.logs.some((line) => line.includes("dropped buffered user_message updates for u1")));
    f.prompts[0]!.deferred.resolve({ accepted: { messageId: "u33" }, completion: "state" });
    await prompting;
    const texts = users(f).map((row) => row.text);
    assert.ok(texts.includes("text-33"), "the named id's update claims the echo");
    assert.equal(texts.some((text) => text === "text-1"), false, "the dropped id is never applied");
  });

  it("mints a fresh v2 key when none is supplied and never sends one on v1", async () => {
    const v2 = makeFixture(2);
    await v2.chat.start();
    const prompting = startPrompt(v2, "mint");
    await until(() => v2.prompts.length === 1);
    const key = v2.prompts[0]!.idempotencyKey;
    assert.equal(typeof key, "string");
    assert.ok(typeof key === "string" && key.length > 0 && key.length <= 255);
    v2.prompts[0]!.deferred.resolve({ accepted: { messageId: "m" }, completion: "state" });
    await prompting;

    const v1 = makeFixture(1);
    await v1.chat.start();
    const first = startPrompt(v1, "no key");
    await until(() => v1.prompts.length === 1);
    assert.equal(v1.prompts[0]!.idempotencyKey, undefined, "v1 wire stays free of the field");
    v1.prompts[0]!.deferred.resolve({ accepted: {}, completion: "response", stopReason: "end_turn" });
    await first;
  });

  it("keeps another message's report when the submission is rejected", async () => {
    const f = makeFixture(2);
    await f.chat.start();
    const prompting = startPrompt(f, "rejected");
    await until(() => f.prompts.length === 1);
    f.update({
      sessionId: "s1",
      update: {
        kind: "message",
        role: "user",
        messageId: "other",
        content: { kind: "set", value: [{ type: "text", text: "from elsewhere" }] },
      },
    });
    f.prompts[0]!.deferred.reject(new RequestError(-32603, "nope"));
    await assert.rejects(prompting);
    assert.deepEqual(users(f).map((row) => row.text), ["from elsewhere"]);
  });

  for (const inserted of [false, true]) {
    it(`Stop keeps the queue paused and handles the ownerless in-flight prompt as before when it is ${inserted ? "inserted" : "cancelled"}`, async () => {
      const f = makeFixture(2);
      await f.chat.start();
      const first = startPrompt(f, "running");
      await until(() => f.prompts.length === 1);
      f.prompts[0]!.deferred.resolve({ accepted: { messageId: "m0" }, completion: "state" });
      await first;
      settleTurn(f);
      await settle();
      f.chat.enqueuePrompt({ text: "in flight" });
      await until(() => f.prompts.length === 2);
      f.chat.enqueuePrompt({ text: "still queued" });
      const identity = f.chat.turnIdentity();
      assert.equal(identity.status, "active");
      if (identity.status !== "active") return;
      await f.chat.cancelTurn(identity);
      if (inserted) f.prompts[1]!.deferred.resolve({ accepted: { messageId: "m1" }, completion: "state" });
      else f.prompts[1]!.deferred.reject(new RequestError(-32800, "cancelled"));
      if (!inserted) await until(() => f.restored.length > 0);
      await settleTicks(20);
      assert.deepEqual(f.restored, inserted ? [] : ["in flight"],
        "the cancelled ownerless prompt restores its draft; an inserted prompt restores nothing");
      const projection = f.chat.queuedProjection();
      assert.equal(projection.count, 1, "the queued row survives Stop");
      assert.equal(projection.paused, true, "the queue is paused");
      assert.equal(projection.items[0]!.preview, "still queued");
    });
  }

  it("clears an ownerless sent row when the prompt exceeds the frame budget", async () => {
    const text = "x".repeat(600);
    const f = makeFixture(2, BASE_CAPABILITIES, { maxPromptFrameBytes: 500 });
    await f.chat.start();
    const first = startPrompt(f, "first");
    await until(() => f.prompts.length === 1);
    f.prompts[0]!.deferred.resolve({ accepted: { messageId: "m1" }, completion: "state" });
    await first;
    settleTurn(f);
    await settle();

    f.chat.enqueuePrompt({ text });
    await until(() => f.restored.length > 0 && f.chat.queuedProjection().count === 0);
    assert.equal(f.prompts.length, 1, "the oversized prompt never reaches the wire");
    assert.deepEqual(f.restored, [text], "the text is handed back for recovery");
  });

  describe("held-prompt cancel (dev.schaltpult/heldPromptCancel)", () => {
    const cancelCapabilities: PeerCapabilities = { ...BASE_CAPABILITIES, heldPromptCancel: true };

    async function deliverSecond(f: Fixture): Promise<string> {
      const first = startPrompt(f, "first");
      await until(() => f.prompts.length === 1);
      f.prompts[0]!.deferred.resolve({ accepted: { messageId: "m1" }, completion: "state" });
      await first;
      settleTurn(f);
      await settle();
      const id = f.chat.enqueuePrompt({ text: "second", owner: recordingOwner("action-2", f), idempotencyKey: "key-second" }).items[0]!.id;
      await until(() => f.prompts.length === 2);
      return id;
    }

    it("cancels the held request by its delivery signal and drops the row silently", async () => {
      const f = makeFixture(2, cancelCapabilities);
      await f.chat.start();
      const id = await deliverSecond(f);
      const view = f.queued.at(-1)!.items[0]!;
      assert.equal(view.state, "sent");
      assert.equal(view.cancelable, true);

      assert.equal(f.chat.removeQueued(id), true);
      assert.equal(f.prompts[1]!.signal?.aborted, true, "the per-request signal aborts");

      f.prompts[1]!.deferred.reject(new RequestError(-32800, "cancelled"));
      await until(() => f.queued.at(-1)!.items.length === 0);
      assert.deepEqual(f.restored, [], "no failed-work row");
      assert.deepEqual(f.settled, [], "no delivery settlement");
      assert.deepEqual(f.dropped, ["action-2"], "the acceptance is released as a drop");
      assert.deepEqual(f.cancels, [], "a row cancel never sends session/cancel");
      assert.equal(f.queued.at(-1)!.lastDelta, "removed");
    });

    it("keeps an insertion that wins the race with its cancel", async () => {
      const f = makeFixture(2, cancelCapabilities);
      await f.chat.start();
      const id = await deliverSecond(f);

      assert.equal(f.chat.removeQueued(id), true);
      f.prompts[1]!.deferred.resolve({ accepted: { messageId: "m2" }, completion: "state" });
      await until(() => users(f).length === 2);
      assert.deepEqual(users(f).map((row) => row.text), ["first", "second"]);
      assert.deepEqual(f.restored, []);
      assert.deepEqual(f.dropped, []);
      assert.deepEqual(f.settled, [{ actionId: "action-2", outcome: "sent" }]);
      assert.equal(f.queued.at(-1)!.items.length, 0);
    });

    it("offers no cancel and refuses a delivering remove without the advertised capability", async () => {
      const f = makeFixture(2);
      await f.chat.start();
      const id = await deliverSecond(f);
      const view = f.queued.at(-1)!.items[0]!;
      assert.equal(view.state, "sent");
      assert.equal(view.cancelable, undefined);

      assert.equal(f.chat.removeQueued(id), false);
      assert.equal(f.prompts[1]!.signal?.aborted, false);
      f.prompts[1]!.deferred.resolve({ accepted: { messageId: "m2" }, completion: "state" });
      await until(() => users(f).length === 2);
    });

    it("settles a non-cancel failure after a row cancel as failed work", async () => {
      const f = makeFixture(2, cancelCapabilities);
      await f.chat.start();
      const id = await deliverSecond(f);

      assert.equal(f.chat.removeQueued(id), true);
      f.prompts[1]!.deferred.reject(new RequestError(-32603, "internal"));
      await until(() => f.queued.at(-1)!.items.length === 0);
      assert.deepEqual(f.dropped, [], "not a silent drop");
      assert.equal(f.settled.length, 1);
      assert.equal(f.settled[0]!.actionId, "action-2");
      assert.equal(f.settled[0]!.outcome, "uncertain");
    });

    it("Stop clears the sent row's cancel and keeps its -32800 as failed work", async () => {
      const f = makeFixture(2, cancelCapabilities);
      await f.chat.start();
      const id = await deliverSecond(f);
      assert.equal(f.queued.at(-1)!.items[0]!.cancelable, true);

      const identity = f.chat.turnIdentity();
      assert.equal(identity.status, "active");
      if (identity.status !== "active") return;
      assert.equal(await f.chat.cancelTurn({ generation: identity.generation, turnToken: identity.turnToken }), true);
      assert.equal(f.queued.at(-1)!.items[0]!.cancelable, undefined, "Stop owns the in-flight prompt");
      assert.equal(f.chat.removeQueued(id), false);

      f.prompts[1]!.deferred.reject(new RequestError(-32800, "cancelled"));
      await until(() => f.queued.at(-1)!.items.length === 0);
      assert.deepEqual(f.dropped, []);
      assert.equal(f.settled.length, 1);
      assert.equal(f.settled[0]!.actionId, "action-2");
      assert.equal(f.settled[0]!.outcome, "failed");
    });

    it("a delivering row cancelled before the wire leaves the turn idle and lets the next queued prompt drain", async () => {
      let release!: () => void;
      const gate = new Promise<void>((resolve) => { release = resolve; });
      const f = makeFixture(2, cancelCapabilities, {
        beforeHandOver: (text) => text === "second" ? gate : undefined,
      });
      await f.chat.start();
      const first = startPrompt(f, "first");
      await until(() => f.prompts.length === 1);
      f.prompts[0]!.deferred.resolve({ accepted: { messageId: "m1" }, completion: "state" });
      await first;
      settleTurn(f);
      await settle();

      const id = f.chat.enqueuePrompt({ text: "second", owner: recordingOwner("action-2", f), idempotencyKey: "key-second" }).items[0]!.id;
      await until(() => f.queued.at(-1)!.items[0]?.state === "delivering");
      assert.equal(f.chat.removeQueued(id), true);
      release();
      await until(() => f.dropped.includes("action-2"));
      assert.equal(f.prompts.length, 1, "the cancelled prompt was never sent");
      assert.equal(f.chat.state().turn.phase, "idle", "a prompt cancelled before the wire never starts a turn");
      assert.deepEqual(f.settled, []);
      assert.deepEqual(f.restored, []);

      f.chat.enqueuePrompt({ text: "third" });
      await until(() => f.prompts.length === 2, "the next queued prompt is delivered");
      const nextText = promptTextOf(f.prompts[1]!.prompt);
      assert.equal(nextText, "third");
      f.prompts[1]!.deferred.resolve({ accepted: { messageId: "m3" }, completion: "state" });
      await settle();
    });
  });

  it("fail-drop: a drained item that fails before insertion lets the next attempt immediately", async () => {
    const f = makeFixture(2);
    await f.chat.start();
    const first = startPrompt(f, "turn");
    await until(() => f.prompts.length === 1);
    f.chat.enqueuePrompt({ text: "will-fail" });
    f.chat.enqueuePrompt({ text: "will-go" });
    f.prompts[0]!.deferred.resolve({ accepted: { messageId: "m0" }, completion: "state" });
    await first;
    settleTurn(f);
    await until(() => f.prompts.length === 2);
    const failed = f.prompts[1]!;
    failed.deferred.reject(new RequestError(-32602, "agent rejected before insertion"));
    await until(() => f.prompts.length === 3, "next item attempted");
    const nextText = promptTextOf(f.prompts[2]!.prompt);
    assert.equal(nextText, "will-go");
    const next = users(f).map((row) => row.text);
    assert.deepEqual(next, ["turn"], "neither failed nor next queued item has a user bubble yet");
    f.prompts[2]!.deferred.resolve({ accepted: { messageId: "m2" }, completion: "state" });
    await settle();
    assert.equal(f.chat.queuedProjection().count, 0);
  });
});
