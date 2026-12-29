// 51-03 (QUEUE-02/QUEUE-03): a captured turn cancel only reaches its own turn
// and the queued successor stays intact.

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


// 51-03 (QUEUE-02/QUEUE-03): captured-cancel fencing at the aggregate layer.
describe("51-03 QUEUE-02/QUEUE-03 aggregate evidence", () => {
  it("R1: a captured T1 cancel cancels only T1 and pauses the queued item until resumed", async () => {
    const { entered, release, overrides } = blockedPrompt("cancelled");
    const f = createFixture({ agentOverrides: overrides });
    const chatId = await startedChat(f);
    const chat = chatOf(f, chatId);
    const first = chat.prompt("T1");
    await entered.promise;
    const captured = chat.turnIdentity();
    assert.equal(captured.status, "active");
    chat.enqueuePrompt({ text: "T2" });

    assert.equal(await chat.cancelTurn(captured as { generation: number; turnToken: number }), true);
    await settleTicks(2); // the cancel notification is a macrotask, not a microtask
    assert.equal(f.mock().received.cancel.length, 1, "exactly one session/cancel RPC");

    release.resolve();
    await first;
    await settleTicks();
    assert.deepEqual(f.requests.prompt.map(promptTextOf), ["T1"], "the paused queue is untouched by the T1 cancel");
    assert.equal(chat.queuedProjection().paused, true);
    assert.equal(chat.queuedProjection().count, 1);
    assert.equal(chat.resumeQueue(), true, "Send queued releases the successor");
    await settleTicks();
    assert.deepEqual(f.requests.prompt.map(promptTextOf), ["T1", "T2"], "the queued item still delivers once after resume");
  });

  it("R2: a captured T1 cancel after settlement returns false with zero cancel RPCs and leaves the queue intact", async () => {
    const { entered, release, overrides } = blockedPrompt();
    const f = createFixture({ agentOverrides: overrides });
    const chatId = await startedChat(f);
    const chat = chatOf(f, chatId);
    const first = chat.prompt("T1");
    await entered.promise;
    const captured = chat.turnIdentity();
    release.resolve();
    await first;

    // Idle window: T2 is queued, T1 is already settled. cancelTurn's checks
    // run synchronously at call time, so the queue is observed before the
    // drain microtask can shift the item.
    chat.enqueuePrompt({ text: "T2" });
    const before = chat.queuedProjection().count;
    const pending = chat.cancelTurn(captured as { generation: number; turnToken: number });
    assert.equal(chat.queuedProjection().count, before, "the queue is unchanged");
    assert.equal(await pending, false);
    await settleTicks(2);
    assert.equal(f.mock().received.cancel.length, 0, "a retired token sends no cancel RPC");
    assert.equal(before, 1, "T2 was queued at the idle window");
    assert.deepEqual(f.requests.prompt.map(promptTextOf), ["T1", "T2"]);
  });

  it("post-promptSent: a T1 cancel after the successor minted its token is refused with zero cancel RPCs", async () => {
    const entered = deferred<void>();
    const release = deferred<void>();
    const second = deferred<void>();
    const secondRelease = deferred<void>();
    let call = 0;
    const f = createFixture({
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
    const chat = chatOf(f, chatId);
    const first = chat.prompt("T1");
    await entered.promise;
    const captured = chat.turnIdentity();
    assert.equal(captured.status, "active");
    chat.enqueuePrompt({ text: "T2" });

    release.resolve();
    await first;
    await second.promise;

    const successor = chat.turnIdentity();
    assert.equal(successor.status, "active");
    assert.equal(
      (successor as { turnToken: number }).turnToken,
      (captured as { turnToken: number }).turnToken + 1,
      "the successor turn minted its own token",
    );
    const pending = chat.cancelTurn(captured as { generation: number; turnToken: number });
    assert.deepEqual(chat.turnIdentity(), successor, "the successor turn is still running");
    assert.equal(await pending, false);
    await settleTicks(2);
    assert.equal(f.mock().received.cancel.length, 0, "the delayed T1 cancel sent no RPC");

    secondRelease.resolve();
    await settleTicks();
  });
});
