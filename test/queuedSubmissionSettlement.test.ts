// 51-03 (FAIL-01, D-01, D-02): queued settlements fail or become uncertain,
// reach the failed-work port once, and record the settled outcome.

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

describe("51-03 failed and uncertain settlements (FAIL-01, D-01, D-02)", () => {
  const noticeTexts = (f: Fixture, chatId: string): string[] =>
    chatOf(f, chatId).snapshot().items
      .filter((item) => item.type === "notice")
      .map((item) => (item as { text: string }).text);

  it("a queued delivery the agent refuses settles failed, reaches the port once and leaves a transferred tombstone", async () => {
    const entered = deferred<void>();
    const release = deferred<void>();
    let call = 0;
    const f = createFixture({
      port: true,
      agentOverrides: {
        prompt: async () => {
          call += 1;
          if (call === 1) { entered.resolve(); await release.promise; return { stopReason: "end_turn" as const }; }
          throw new RequestError(-32602, "agent refused the prompt");
        },
      },
    });
    const chatId = await startedChat(f);
    const first = accept(f, chatId, { actionId: "t1", text: "first" });
    await entered.promise;
    assert.strictEqual((await accept(f, chatId, { actionId: "q1", text: "second" })).status, "queued");

    release.resolve();
    await first;
    await settleTicks();

    assert.equal(f.settlements.length, 1, "the port took the payload exactly once");
    const settlement = f.settlements[0]!;
    assert.equal(settlement.outcome, "failed");
    assert.equal(settlement.via, "queued");
    assert.equal(settlement.actionId, "q1");
    assert.equal(settlement.ownerTabId, "tab-1");
    assert.equal(settlement.text, "second");
    assert.match(settlement.reason ?? "", /agent refused/);
    const id = identity(chatId);
    assert.equal(f.service.acceptance().record(id, "q1"), undefined, "the acceptance record no longer holds the text");
    const tombstone = f.service.acceptance().tombstone(id, "q1") as { transferred?: boolean } | undefined;
    assert.equal(tombstone?.transferred, true);
    assert.equal(noticeTexts(f, chatId).some((text) => text.includes("prompt failed")), false,
      "the failed-work row is the record, never a second transcript notice");
  });

  it("a queued delivery whose agent connection closes settles uncertain and is not listed as an uncertain tombstone", async () => {
    const entered = deferred<void>();
    const release = deferred<void>();
    let call = 0;
    const f = createFixture({
      port: true,
      agentOverrides: {
        prompt: async () => {
          call += 1;
          if (call === 1) { entered.resolve(); await release.promise; return { stopReason: "end_turn" as const }; }
          throw new RequestError(-32603, "connection lost");
        },
      },
    });
    const chatId = await startedChat(f);
    const first = accept(f, chatId, { actionId: "t1", text: "first" });
    await entered.promise;
    assert.strictEqual((await accept(f, chatId, { actionId: "q1", text: "second" })).status, "queued");

    release.resolve();
    await first;
    await settleTicks();

    assert.equal(f.settlements.length, 1);
    assert.equal(f.settlements[0]!.outcome, "uncertain");
    assert.equal(f.settlements[0]!.via, "queued");
    assert.deepEqual(f.service.acceptance().uncertainTombstonesByOwner("tab-1"), [],
      "the failed store is the only holder of a transferred uncertain item");
  });

  it("direct idle sends settle failed and uncertain through the same port with via direct", async () => {
    const refused = createFixture({
      port: true,
      agentOverrides: { prompt: async () => { throw new RequestError(-32602, "agent refused"); } },
    });
    const refusedChat = await startedChat(refused);
    const failed = await accept(refused, refusedChat, { actionId: "d1" });
    assert.strictEqual(failed.status, "failed");
    assert.equal(refused.settlements.length, 1);
    assert.equal(refused.settlements[0]!.via, "direct");
    assert.equal(refused.settlements[0]!.outcome, "failed");
    assert.equal(refused.service.acceptance().record(identity(refusedChat), "d1"), undefined);

    const uncertain = createFixture({
      port: true,
      agentOverrides: { prompt: async () => { throw new RequestError(-32603, "connection lost"); } },
    });
    const uncertainChat = await startedChat(uncertain);
    const maybe = await accept(uncertain, uncertainChat, { actionId: "d2" });
    assert.strictEqual(maybe.status, "uncertain");
    assert.equal(uncertain.settlements.length, 1);
    assert.equal(uncertain.settlements[0]!.via, "direct");
    assert.equal(uncertain.settlements[0]!.outcome, "uncertain");
  });

  it("an agent's error is a failure, even in the words the host uses for a chat that is not ready", async () => {
    const entered = deferred<void>();
    const release = deferred<void>();
    let call = 0;
    const f = createFixture({
      port: true,
      agentOverrides: {
        prompt: async () => {
          call += 1;
          if (call === 1) { entered.resolve(); await release.promise; return { stopReason: "end_turn" as const }; }
          throw new RequestError(-32602, "chat is not ready");
        },
      },
    });
    const chatId = await startedChat(f);
    const first = accept(f, chatId, { actionId: "t1", text: "first" });
    await entered.promise;
    assert.strictEqual((await accept(f, chatId, { actionId: "q1", text: "second" })).status, "queued");

    release.resolve();
    await first;
    await settleTicks(4);

    assert.equal(f.settlements.length, 1);
    assert.equal(f.settlements[0]!.actionId, "q1");
    assert.equal(f.settlements[0]!.outcome, "failed");
    assert.equal(chatOf(f, chatId).queuedProjection().count, 0, "the message does not go back into the queue");
    await f.service.closeConversation(chatId);
  });

  it("an owner-carrying head is projected as delivering until its turn is active", async () => {
    const entered = deferred<void>();
    const release = deferred<void>();
    const second = deferred<void>();
    const secondRelease = deferred<void>();
    let call = 0;
    const f = createFixture({
      port: true,
      agentOverrides: {
        prompt: async () => {
          call += 1;
          if (call === 1) { entered.resolve(); await release.promise; return { stopReason: "end_turn" as const }; }
          second.resolve();
          await secondRelease.promise;
          return { stopReason: "end_turn" as const };
        },
      },
    });
    const chatId = await startedChat(f);
    const first = accept(f, chatId, { actionId: "t1", text: "first" });
    await entered.promise;
    assert.strictEqual((await accept(f, chatId, { actionId: "q1", text: "second" })).status, "queued");

    release.resolve();
    await first;
    await second.promise;

    const delivering = f.queuedChanges.filter((projection) =>
      projection.items.some((item) => viewState(item) === "delivering"));
    assert.equal(delivering.length, 1, "the handoff is projected exactly once");
    assert.equal(delivering[0]!.count, 0, "the delivering row is not a queued row");
    assert.equal(delivering[0]!.items[0]!.preview, "second");

    secondRelease.resolve();
    await settleTicks();
    const latest = f.queuedChanges[f.queuedChanges.length - 1]!;
    assert.equal(latest.items.some((item) => viewState(item) === "delivering"), false, "the row is gone after promptSent");
    assert.equal(latest.count, 0);
  });

  it("an owner-carrying settle publishes one failed or uncertain delta; ownerless items never gain either", async () => {
    const entered = deferred<void>();
    const release = deferred<void>();
    let call = 0;
    const f = createFixture({
      port: true,
      agentOverrides: {
        prompt: async () => {
          call += 1;
          if (call === 1) { entered.resolve(); await release.promise; return { stopReason: "end_turn" as const }; }
          throw new RequestError(-32602, "agent refused");
        },
      },
    });
    const chatId = await startedChat(f);
    const first = accept(f, chatId, { actionId: "t1", text: "first" });
    await entered.promise;
    await accept(f, chatId, { actionId: "q1", text: "second" });
    release.resolve();
    await first;
    await settleTicks();

    assert.equal(f.queuedChanges.filter((projection) => deltaOf(projection) === "failed").length, 1);
    assert.equal(f.queuedChanges.some((projection) => deltaOf(projection) === "uncertain"), false);

    const plain = createFixture({
      agentOverrides: { prompt: async () => { throw new RequestError(-32602, "agent refused"); } },
    });
    const plainChat = await startedChat(plain);
    chatOf(plain, plainChat).enqueuePrompt({ text: "ownerless" });
    await settleTicks();
    assert.equal(plain.queuedChanges.some((projection) => projection.items.some((item) => viewState(item) !== undefined)), false,
      "ownerless projections carry no delivering state");
    assert.equal(plain.queuedChanges.some((projection) =>
      deltaOf(projection) === "failed" || deltaOf(projection) === "uncertain"), false,
    "ownerless settles keep the shipped deltas");
  });

  it("a user cancel of a delivered queued turn settles sent and never calls the port", async () => {
    const entered = deferred<void>();
    const release = deferred<void>();
    const second = deferred<void>();
    const secondRelease = deferred<void>();
    let call = 0;
    const f = createFixture({
      port: true,
      agentOverrides: {
        prompt: async () => {
          call += 1;
          if (call === 1) { entered.resolve(); await release.promise; return { stopReason: "end_turn" as const }; }
          second.resolve();
          await secondRelease.promise;
          return { stopReason: "cancelled" as const };
        },
      },
    });
    const chatId = await startedChat(f);
    const chat = chatOf(f, chatId);
    const first = accept(f, chatId, { actionId: "t1", text: "first" });
    await entered.promise;
    await accept(f, chatId, { actionId: "q1", text: "second" });
    release.resolve();
    await first;
    await second.promise;

    const identityNow = chat.turnIdentity();
    assert.equal(identityNow.status, "active");
    assert.equal(await chat.cancelTurn(identityNow as { generation: number; turnToken: number }), true);
    secondRelease.resolve();
    await settleTicks();

    assert.equal(f.service.acceptance().record(identity(chatId), "q1")?.outcome, "sent");
    assert.deepEqual(f.settlements, []);
  });
});
