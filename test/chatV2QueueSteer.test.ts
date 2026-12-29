// Queue-steer (queue-steer §5.2/§6/§6.3/§7.1): send-now routing, next rows
// and their settlement observers, without a real agent.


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

describe("send-now routing and next rows (queue-steer §5.2/§6/§7.1)", () => {
  it("an idle direct send has no handoff row; a mid-turn send-now shows the handoff row and leaves the queued row waiting", async () => {
    const f = makeFixture(2);
    await f.chat.start();
    const idle = startPrompt(f, "idle send");
    await until(() => f.prompts.length === 1);
    assert.equal(f.chat.queuedProjection().count, 0);
    assert.equal(f.chat.queuedProjection().items.length, 0, "an idle send-now creates no row");
    f.prompts[0]!.deferred.resolve({ accepted: { messageId: "m0" }, completion: "state" });
    await idle;

    f.chat.enqueuePrompt({ text: "queued behind", owner: recordingOwner("act-q", f) });
    const sendNow = startPrompt(f, "send now");
    await until(() => f.prompts.length === 2);
    const during = f.chat.queuedProjection();
    assert.equal(during.count, 1, "the queued row is the only counted row");
    assert.deepEqual(during.items.map((item) => [item.preview, item.state]), [
      ["send now", "sent"],
      ["queued behind", undefined],
    ]);
    assert.equal(f.chat.removeQueued(during.items[0]!.id), false, "the handoff row is not removable");
    f.prompts[1]!.deferred.resolve({ accepted: { messageId: "m1" }, completion: "state" });
    await sendNow;
    await settleTicks(10);
    assert.deepEqual(f.chat.queuedProjection().items.map((item) => [item.preview, item.state]), [["queued behind", undefined]]);
    assert.equal(f.prompts.length, 2, "the queued row stays until the turn settles");
    settleTurn(f);
    await until(() => f.prompts.length === 3, "queued row drains at settlement");
    assert.equal(promptText(f.prompts[2]!), "queued behind");
    f.prompts[2]!.deferred.resolve({ accepted: { messageId: "m2" }, completion: "state" });
    await settle();
  });

  it("next rows are projected above queued rows, uncounted, and drain in order as the slot frees before any queued row", async () => {
    const f = makeFixture(2);
    await f.chat.start();
    const first = startPrompt(f, "turn");
    await until(() => f.prompts.length === 1);
    f.prompts[0]!.deferred.resolve({ accepted: { messageId: "m0" }, completion: "state" });
    await first;

    f.chat.enqueuePrompt({ text: "queued head", owner: recordingOwner("act-q", f) });
    const queuedNext = f.chat.enqueueNextPrompt({ text: "next one", owner: recordingOwner("act-n1", f), idempotencyKey: "key-n1" });
    const nextId = queuedNext.items.find((item) => item.state === "next")!.id;
    assert.deepEqual(queuedNext.items.map((item) => [item.preview, item.state]), [
      ["next one", "next"],
      ["queued head", undefined],
    ]);
    await until(() => f.prompts.length === 2, "next row drains while the turn is still active");
    assert.equal(promptText(f.prompts[1]!), "next one");
    assert.equal(f.prompts[1]!.idempotencyKey, "key-n1");
    let proj = f.chat.queuedProjection();
    assert.deepEqual(proj.items.map((item) => [item.preview, item.state]), [
      ["next one", "sent"],
      ["queued head", undefined],
    ]);
    assert.equal(proj.count, 1);
    assert.equal(f.chat.queuedPromptText(nextId).found, true, "full-text lookup covers the handoff row");

    const secondNext = f.chat.enqueueNextPrompt({ text: "next two", owner: recordingOwner("act-n2", f) });
    const secondId = secondNext.items.find((item) => item.state === "next")!.id;
    assert.equal(f.chat.queuedPromptText(secondId).found, true, "full-text lookup covers next rows");
    proj = f.chat.queuedProjection();
    assert.deepEqual(proj.items.map((item) => [item.preview, item.state]), [
      ["next one", "sent"],
      ["next two", "next"],
      ["queued head", undefined],
    ]);
    assert.equal(proj.count, 1, "next rows never count");
    assert.equal(f.prompts.length, 2, "one request in flight");

    f.prompts[1]!.deferred.resolve({ accepted: { messageId: "m1" }, completion: "state" });
    await until(() => f.prompts.length === 3, "second next row drains when the slot frees");
    assert.equal(promptText(f.prompts[2]!), "next two");
    proj = f.chat.queuedProjection();
    assert.deepEqual(proj.items.map((item) => [item.preview, item.state]), [
      ["next two", "sent"],
      ["queued head", undefined],
    ]);
    f.prompts[2]!.deferred.resolve({ accepted: { messageId: "m2" }, completion: "state" });
    await settleTicks(10);
    assert.equal(f.prompts.length, 3, "the queued row still waits for an idle settlement");
    settleTurn(f);
    await until(() => f.prompts.length === 4);
    assert.equal(promptText(f.prompts[3]!), "queued head");
    f.prompts[3]!.deferred.resolve({ accepted: { messageId: "m3" }, completion: "state" });
    await settle();
  });

  it("removing a next row announces next-removed, drops its acceptance, and refuses the handoff row", async () => {
    const f = makeFixture(2);
    await f.chat.start();
    const first = startPrompt(f, "turn");
    await until(() => f.prompts.length === 1);
    const next = f.chat.enqueueNextPrompt({ text: "waiting next", owner: recordingOwner("act-next", f) });
    const id = next.items.find((item) => item.state === "next")!.id;
    assert.equal(f.chat.removeQueued(id), true);
    assert.deepEqual(f.dropped, ["act-next"], "the acceptance capture is released");
    assert.equal(f.queued.at(-1)!.lastDelta, "next-removed");
    assert.equal(f.chat.queuedProjection().count, 0);
    f.prompts[0]!.deferred.resolve({ accepted: { messageId: "m0" }, completion: "state" });
    await first;
    settleTurn(f);
    f.chat.enqueuePrompt({ text: "queued only", owner: recordingOwner("act-q", f) });
    await until(() => f.prompts.length === 2);
    const handoffId = f.chat.queuedProjection().items[0]!.id;
    assert.equal(f.chat.removeQueued(handoffId), false, "handoff rows refuse remove");
    f.prompts[1]!.deferred.resolve({ accepted: { messageId: "m1" }, completion: "state" });
    settleTurn(f);
    await settleTicks(10);
  });

  it("marks a held prompt's insertion active while idle — response before the running update", async () => {
    const f = makeFixture(2);
    await f.chat.start();
    const first = startPrompt(f, "turn");
    await until(() => f.prompts.length === 1);
    f.prompts[0]!.deferred.resolve({ accepted: { messageId: "m0" }, completion: "state" });
    await first;

    const held = startPrompt(f, "held send-now");
    await until(() => f.prompts.length === 2);
    f.chat.enqueuePrompt({ text: "queued waits", owner: recordingOwner("act-q", f) });
    settleTurn(f);
    await settle();
    assert.equal(f.chat.state().turn.phase, "idle");
    f.prompts[1]!.deferred.resolve({ accepted: { messageId: "m1" }, completion: "state" });
    await held;
    await settleTicks(10);
    assert.equal(f.chat.state().turn.phase, "running", "insertion while idle reactivates the turn");
    assert.equal(f.prompts.length, 2, "the queued row must not drain between insertion and the next idle update");
    assert.equal(f.chat.queuedProjection().count, 1);
    assert.equal(f.chat.queuedProjection().items.some((item) => item.state === "sent"), false,
      "the queued row never claims the handoff state");

    f.update({ sessionId: "s1", update: { kind: "foregroundState", state: "running" } });
    assert.equal(f.chat.state().turn.phase, "running", "a duplicate running update changes nothing");
    assert.equal(f.prompts.length, 2);
    settleTurn(f);
    await until(() => f.prompts.length === 3, "queued row drains only after the next idle update");
    assert.equal(promptText(f.prompts[2]!), "queued waits");
    f.prompts[2]!.deferred.resolve({ accepted: { messageId: "m2" }, completion: "state" });
    await settle();
  });

  const joined = (f: Fixture): string[] => f.rows().flatMap(row => row.type === "user" && row.joined === true ? [row.text] : []);

  it("marks a prompt inserted into the running turn as part of that turn", async () => {
    const f = makeFixture(2);
    await f.chat.start();
    const first = startPrompt(f, "turn");
    await until(() => f.prompts.length === 1);
    f.prompts[0]!.deferred.resolve({ accepted: { messageId: "m0" }, completion: "state" });
    await first;
    const second = startPrompt(f, "and this");
    await until(() => f.prompts.length === 2);
    f.prompts[1]!.deferred.resolve({ accepted: { messageId: "m1" }, completion: "state" });
    await second;
    assert.deepEqual(joined(f), ["and this"]);
    settleTurn(f);
    await settle();
  });

  it("marks insertion active while idle — running update before the response changes nothing", async () => {
    const f = makeFixture(2);
    await f.chat.start();
    const first = startPrompt(f, "turn");
    await until(() => f.prompts.length === 1);
    f.prompts[0]!.deferred.resolve({ accepted: { messageId: "m0" }, completion: "state" });
    await first;

    const held = startPrompt(f, "held send-now");
    await until(() => f.prompts.length === 2);
    f.chat.enqueuePrompt({ text: "queued waits", owner: recordingOwner("act-q", f) });
    settleTurn(f);
    await settle();
    f.update({ sessionId: "s1", update: { kind: "foregroundState", state: "running" } });
    assert.equal(f.chat.state().turn.phase, "running");
    f.prompts[1]!.deferred.resolve({ accepted: { messageId: "m1" }, completion: "state" });
    await held;
    await settleTicks(10);
    assert.equal(f.chat.state().turn.phase, "running");
    assert.equal(f.prompts.length, 2, "the queued row still waits for an idle update");
    assert.deepEqual(joined(f), [], "the held prompt begins this turn");
    settleTurn(f);
    await until(() => f.prompts.length === 3);
    assert.equal(promptText(f.prompts[2]!), "queued waits");
    f.prompts[2]!.deferred.resolve({ accepted: { messageId: "m2" }, completion: "state" });
    await settle();
  });

  it("marks insertion active when the user_message update arrives before the response", async () => {
    const f = makeFixture(2);
    await f.chat.start();
    const first = startPrompt(f, "turn");
    await until(() => f.prompts.length === 1);
    f.prompts[0]!.deferred.resolve({ accepted: { messageId: "m0" }, completion: "state" });
    await first;

    const held = startPrompt(f, "held send-now");
    await until(() => f.prompts.length === 2);
    f.chat.enqueuePrompt({ text: "queued waits", owner: recordingOwner("act-q", f) });
    settleTurn(f);
    await settle();
    f.update({
      sessionId: "s1",
      update: {
        kind: "message",
        role: "user",
        messageId: "u-held",
        content: { kind: "set", value: [{ type: "text", text: "held send-now" }] },
      },
    });
    assert.equal(f.chat.state().turn.phase, "running", "the early user_message update is insertion");
    f.prompts[1]!.deferred.resolve({ accepted: { messageId: "u-held" }, completion: "state" });
    await held;
    await settleTicks(10);
    assert.equal(f.prompts.length, 2, "no queued item drains after the early insertion update");
    settleTurn(f);
    await until(() => f.prompts.length === 3);
    assert.equal(promptText(f.prompts[2]!), "queued waits");
    f.prompts[2]!.deferred.resolve({ accepted: { messageId: "m2" }, completion: "state" });
    await settle();
  });

  it("sendNowOffered is live v2 and busy for send; requestInFlight tracks the operation slot", async () => {
    const v2 = makeFixture(2);
    await v2.chat.start();
    assert.equal(v2.chat.sendNowOffered(), false, "idle v2 offers nothing");
    assert.equal(v2.chat.requestInFlight(), false);
    const first = startPrompt(v2, "turn");
    await until(() => v2.prompts.length === 1);
    assert.equal(v2.chat.requestInFlight(), true);
    assert.equal(v2.chat.sendNowOffered(), true, "running v2 offers Send now");
    v2.prompts[0]!.deferred.resolve({ accepted: { messageId: "m0" }, completion: "state" });
    await first;
    assert.equal(v2.chat.requestInFlight(), false);
    assert.equal(v2.chat.sendNowOffered(), true, "turn still active");
    v2.chat.enqueuePrompt({ text: "queued" });
    settleTurn(v2);
    await until(() => v2.prompts.length === 2);

    const v1 = makeFixture(1);
    await v1.chat.start();
    const running = startPrompt(v1, "turn");
    await until(() => v1.prompts.length === 1);
    assert.equal(v1.chat.sendNowOffered(), false, "v1 never offers Send now");
    v1.prompts[0]!.deferred.resolve({ accepted: {}, completion: "response", stopReason: "end_turn" });
    await running;
  });
});

describe("next-row settlement observers and failures (queue-steer §6.3)", () => {
  it("a next row settles sent, failed, or dropped once and never restores the draft on failure", async () => {
    const f = makeFixture(2);
    await f.chat.start();
    const first = startPrompt(f, "turn");
    await until(() => f.prompts.length === 1);
    f.prompts[0]!.deferred.resolve({ accepted: { messageId: "m0" }, completion: "state" });
    await first;

    const settlements: Array<{ outcome: string; reason?: string }> = [];
    f.chat.enqueueNextPrompt({ text: "next sent", idempotencyKey: "key-next",
      settleAfterAcceptance: true,
      owner: { settled: (outcome, detail) => settlements.push({ outcome, ...(detail?.reason !== undefined ? { reason: detail.reason } : {}) }) } });
    await until(() => f.prompts.length === 2);
    f.prompts[1]!.deferred.resolve({ accepted: { messageId: "m1" }, completion: "state" });
    await settleTicks(10);
    assert.deepEqual(settlements, [{ outcome: "sent" }]);

    const failed: Array<{ outcome: string; reason?: string }> = [];
    f.chat.enqueueNextPrompt({ text: "next failed", owner: { settled: (outcome, detail) => failed.push({ outcome, ...(detail?.reason !== undefined ? { reason: detail.reason } : {}) }) } });
    await until(() => f.prompts.length === 3);
    f.prompts[2]!.deferred.reject(new RequestError(-32602, "agent refused"));
    await settleTicks(10);
    assert.equal(failed.length, 1);
    assert.equal(failed[0]!.outcome, "failed");
    assert.match(failed[0]!.reason ?? "", /agent refused/);
    assert.deepEqual(f.restored, [], "a retried next row failure keeps the failed-work row instead of restoring a draft");

    const dropped: string[] = [];
    const pending = f.chat.enqueueNextPrompt({ text: "next removed", owner: { settled: (outcome) => dropped.push(outcome) } });
    const id = pending.items.find((item) => item.state === "next")!.id;
    assert.equal(f.chat.removeQueued(id), true);
    assert.deepEqual(dropped, ["dropped"]);
    await f.chat.close();
  });
});

describe("next-row retry settlement flag propagation (queue-steer §6.3)", () => {
  it("settleAfterAcceptance lets an accepted duplicate-key next row settle the optimistic turn", async () => {
    const f = makeFixture(2);
    await f.chat.start();
    f.chat.enqueueNextPrompt({ text: "retry duplicate", settleAfterAcceptance: true });
    await until(() => f.prompts.length === 1);
    assert.equal(f.chat.state().turn.phase, "running");
    f.prompts[0]!.deferred.resolve({ accepted: { messageId: "m-dup" }, completion: "state" });
    await settleTicks(10);
    assert.equal(f.chat.state().turn.phase, "idle",
      "a duplicate-key acceptance that starts no work settles the optimistic turn");
    assert.equal(f.chat.queuedProjection().count, 0);
  });
});
