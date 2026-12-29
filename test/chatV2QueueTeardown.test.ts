// Queue teardown, notification order, thought continuity and sendWaiting
// (queue-steer), without a real agent.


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
import { messageText } from "../src/messages/catalog.js";

const compactQueueNotifications = (projections: QueuedPromptProjection[]): string[] =>
  projections.map((projection) =>
    [
      String(projection.count),
      projection.lastDelta ?? "-",
      projection.paused === true ? "paused" : "-",
      projection.items.map((item) =>
        `${item.preview}:${item.state ?? "-"}${item.cancelable === true ? ":c" : ""}`).join(","),
    ].join("|"));

describe("onQueuedChange notification order (characterisation)", () => {
  async function settleIdle(f: Fixture): Promise<void> {
    const first = startPrompt(f, "turn");
    await until(() => f.prompts.length === 1);
    f.prompts[0]!.deferred.resolve({ accepted: { messageId: "m0" }, completion: "state" });
    await first;
    settleTurn(f);
    await settle();
    await settle();
  }

  it("records enqueueNextPrompt and drain notifications in order", async () => {
    const f = makeFixture(2);
    await f.chat.start();
    await settleIdle(f);
    f.queued.length = 0;
    f.chat.enqueueNextPrompt({ text: "n", owner: recordingOwner("act-n", f) });
    await until(() => f.prompts.length === 2);
    f.prompts[1]!.deferred.resolve({ accepted: { messageId: "m1" }, completion: "state" });
    await settle();
    await settle();
    assert.deepEqual(compactQueueNotifications(f.queued), [
      "0|-|-|n:next",
      "0|-|-|",
      "0|-|-|n:delivering",
      "0|-|-|n:sent",
      "0|-|-|",
    ]);
  });

  it("records the v2 mid-turn direct handoff notifications in order", async () => {
    const f = makeFixture(2);
    await f.chat.start();
    const first = startPrompt(f, "turn");
    await until(() => f.prompts.length === 1);
    f.prompts[0]!.deferred.resolve({ accepted: { messageId: "m0" }, completion: "state" });
    await first;
    await settle();
    f.queued.length = 0;
    const held = startPrompt(f, "held send-now");
    await until(() => f.prompts.length === 2);
    assert.deepEqual(compactQueueNotifications(f.queued), [
      "0|-|-|held send-now:delivering",
      "0|-|-|held send-now:sent",
    ]);
    f.prompts[1]!.deferred.resolve({ accepted: { messageId: "m1" }, completion: "state" });
    await held;
    await settle();
    assert.deepEqual(compactQueueNotifications(f.queued), [
      "0|-|-|held send-now:delivering",
      "0|-|-|held send-now:sent",
      "0|-|-|",
    ]);
  });

  it("records Stop pause and resume notifications in order", async () => {
    const f = makeFixture(2);
    await f.chat.start();
    const first = startPrompt(f, "running");
    await until(() => f.prompts.length === 1);
    f.chat.enqueuePrompt({ text: "qa", owner: recordingOwner("act-qa", f) });
    f.chat.enqueuePrompt({ text: "qb", owner: recordingOwner("act-qb", f) });
    f.queued.length = 0;
    const identity = f.chat.turnIdentity();
    assert.equal(identity.status, "active");
    if (identity.status !== "active") return;
    assert.equal(await f.chat.cancelTurn({ generation: identity.generation, turnToken: identity.turnToken }), true);
    f.prompts[0]!.deferred.resolve({ accepted: { messageId: "m0" }, completion: "state" });
    await first;
    settleTurn(f, "cancelled");
    await settle();
    await settle();
    await settle();
    assert.deepEqual(compactQueueNotifications(f.queued), ["2|paused|paused|qa:-,qb:-"]);
    f.queued.length = 0;
    assert.equal(f.chat.resumeQueue(), true);
    await until(() => f.prompts.length === 2);
    f.prompts[1]!.deferred.resolve({ accepted: { messageId: "m1" }, completion: "state" });
    await settle();
    await settle();
    assert.deepEqual(compactQueueNotifications(f.queued), [
      "2|resumed|-|qa:-,qb:-",
      "1|delivered|-|qb:-",
      "1|delivered|-|qa:delivering,qb:-",
      "1|delivered|-|qa:sent,qb:-",
      "1|delivered|-|qb:-",
    ]);
  });
});

describe("teardown queue clearing cells", () => {
  const cells: Array<{ cancel: boolean; queued: boolean; next: boolean }> = [
    { cancel: true, queued: true, next: true },
    { cancel: false, queued: false, next: true },
    { cancel: false, queued: true, next: false },
    { cancel: false, queued: true, next: true },
  ];
  for (const { cancel, queued, next } of cells) {
    it(`${cancel ? "close" : "dispose"} with queued=${queued} next=${next}`, async () => {
      const f = makeFixture(2);
      if (queued) f.chat.enqueuePrompt({ text: "q", owner: recordingOwner("act-q", f) });
      if (next) f.chat.enqueueNextPrompt({ text: "n", owner: recordingOwner("act-n", f) });
      f.queued.length = 0;
      if (cancel) await f.chat.close();
      else await f.chat.dispose();
      await settle();
      const notices = f.chat.snapshot().items
        .filter((item) => item.type === "notice")
        .map((item) => (item as { text: string }).text);
      const expectedNotices: string[] = [];
      if (!cancel) {
        if (queued) expectedNotices.push(messageText("queue.cleared-closed"));
        if (next) expectedNotices.push(messageText("queue.cleared-next", { count: 1 }));
      }
      assert.deepEqual(notices, expectedNotices);
      const expectedDropped = [
        ...(queued ? ["act-q"] : []),
        ...(next ? ["act-n"] : []),
      ];
      assert.deepEqual(f.dropped, expectedDropped);
      const expectedNotifications = !cancel && (queued || next)
        ? [`0|${next ? "discarded" : "cleared"}|-|`]
        : [];
      assert.deepEqual(compactQueueNotifications(f.queued), expectedNotifications);
      assert.equal(f.chat.queuedProjection().count, 0);
    });
  }
});

describe("a message into a running turn does not end the agent's thought", () => {
  const think = (f: Fixture, text: string): void => f.update({
    sessionId: "s1", update: { kind: "messageChunk", role: "thought", messageId: "t1", append: { type: "text", text } },
  });
  const thought = (f: Fixture) => f.rows().find((item) => item.type === "thought") as { text: string; endedAt?: number };
  async function thinking(): Promise<Fixture> {
    const f = makeFixture(2);
    await f.chat.start();
    const first = startPrompt(f, "turn");
    await until(() => f.prompts.length === 1);
    think(f, "one ");
    f.prompts[0]!.deferred.resolve({ accepted: { messageId: "m0" }, completion: "state" });
    await first;
    assert.equal(thought(f).endedAt, undefined, "the answer to the prompt is not the end of the thought");
    return f;
  }

  it("stays open from the send past the insertion, and ends with the turn", async () => {
    const f = await thinking();
    const sent = startPrompt(f, "steer");
    await until(() => f.prompts.length === 2);
    assert.equal(thought(f).endedAt, undefined, "sent");
    think(f, "two ");
    f.update({ sessionId: "s1", update: { kind: "message", role: "user", messageId: "m1", content: { kind: "set", value: [{ type: "text", text: "steer" }] } } });
    f.prompts[1]!.deferred.resolve({ accepted: { messageId: "m1" }, completion: "state" });
    await sent;
    think(f, "three");
    assert.deepEqual([thought(f).text, thought(f).endedAt], ["one two three", undefined], "inserted");
    assert.deepEqual(f.rows().filter((item) => item.type === "user").map((item) => (item as { joined?: true }).joined), [undefined, true]);
    settleTurn(f);
    assert.equal(typeof thought(f).endedAt, "number", "the turn ended");
  });

  it("ends when the agent goes on to something else", async () => {
    const f = await thinking();
    const sent = startPrompt(f, "steer");
    await until(() => f.prompts.length === 2);
    f.prompts[1]!.deferred.resolve({ accepted: { messageId: "m1" }, completion: "state" });
    await sent;
    assert.equal(thought(f).endedAt, undefined);
    f.update({ sessionId: "s1", update: { kind: "messageChunk", role: "agent", messageId: "a1", append: { type: "text", text: "answer" } } });
    assert.equal(typeof thought(f).endedAt, "number");
  });

  it("stays open when the agent refuses the message", async () => {
    const f = await thinking();
    const sent = startPrompt(f, "steer");
    await until(() => f.prompts.length === 2);
    const error = new RequestError(-32602, "no thanks");
    f.prompts[1]!.deferred.reject(error);
    await assert.rejects(sent);
    f.chat.reportPromptFailure(error, "no thanks");
    think(f, "two");
    assert.deepEqual([thought(f).text, thought(f).endedAt], ["one two", undefined]);
  });
});

describe("Send now on a queued row", () => {
  async function running(version: ProtocolVersion): Promise<Fixture> {
    const f = makeFixture(version);
    await f.chat.start();
    void startPrompt(f, "turn");
    await until(() => f.prompts.length === 1);
    for (const text of ["one", "two", "three"]) f.chat.enqueuePrompt({ text, owner: recordingOwner(`act-${text}`, f), idempotencyKey: `key-${text}` });
    return f;
  }
  const rows = (f: Fixture) => f.chat.queuedProjection().items.map((item) => [item.preview, item.state]);

  it("v2: goes out during the turn, past the rows before it, which keep their order", async () => {
    const f = await running(2);
    const two = f.chat.queuedProjection().items[1]!.id;
    assert.equal(f.chat.sendWaiting(two), true);
    assert.deepEqual(rows(f), [["two", "next"], ["one", undefined], ["three", undefined]], "the first request is still open");
    assert.equal(f.chat.sendWaiting(two), false, "it is not queued any more");
    f.prompts[0]!.deferred.resolve({ accepted: { messageId: "m0" }, completion: "state" });
    await until(() => f.prompts.length === 2);
    assert.equal(promptText(f.prompts[1]!), "two");
    assert.equal(f.prompts[1]!.idempotencyKey, "key-two");
    assert.deepEqual(rows(f), [["two", "sent"], ["one", undefined], ["three", undefined]]);
    f.prompts[1]!.deferred.resolve({ accepted: { messageId: "m1" }, completion: "state" });
    await until(() => f.settled.length === 1);
    assert.deepEqual(f.settled, [{ actionId: "act-two", outcome: "sent" }]);
  });

  it("v2: goes out alone from a paused queue", async () => {
    const f = await running(2);
    f.prompts[0]!.deferred.resolve({ accepted: { messageId: "m0" }, completion: "state" });
    await settle();
    const identity = f.chat.state().turnIdentity;
    assert.ok(identity.status === "active");
    await f.chat.cancelTurn({ generation: identity.generation, turnToken: identity.turnToken });
    settleTurn(f, "cancelled");
    assert.equal(f.chat.sendWaiting(f.chat.queuedProjection().items[2]!.id), true);
    await until(() => f.prompts.length === 2);
    assert.equal(promptText(f.prompts[1]!), "three");
    assert.equal(f.chat.queuedProjection().paused, true);
  });

  it("v1: changes nothing", async () => {
    const f = await running(1);
    assert.equal(f.chat.sendWaiting(f.chat.queuedProjection().items[1]!.id), false);
    assert.deepEqual(rows(f), [["one", undefined], ["two", undefined], ["three", undefined]]);
  });
});
