// queue-steer stage 2 (§6.3): Retry routes through send-now. While a request is
// in flight it becomes a next row (pending outcome, failed row not released
// until insertion); otherwise the direct v2 resend path is unchanged.

import assert from "node:assert/strict";
import { RequestError } from "@agentclientprotocol/sdk/unstable";
import { createFailedWorkStore } from "../src/application/failedWork.js";
import type { FailedRetryResult, FailedWorkChange } from "../src/server/projectTypes.js";
import { createStoppedWorkStore } from "../src/application/stoppedWork.js";
import { createByteOwnership } from "../src/application/byteOwnership.js";
import { createFailedWorkRecovery } from "../src/server/failedWorkRecovery.js";
import type { Submission } from "../src/chat/submission.js";
import type { AttachmentDraft } from "../src/attachments/attachmentDraft.js";
import type { PromptSendOptions } from "../src/chat/chatTypes.js";
import { createChatRegistry, type ChatRegistryEntry } from "../src/chat/chatRegistry.js";
import { createChatApplication } from "../src/application/chatApplication.js";
import { createEmitter } from "../src/util/emitter.js";
import { noopLog } from "../src/util/log.js";
import { fakeChat } from "./support/fakeChat.js";
import { failedWorkStoreSeed } from "./support/failedWorkViewHarness.js";

function makeFixture(options: { requestInFlight: boolean; protocolVersion?: 1 | 2; promptError?: Error }) {
  const failedWork = createFailedWorkStore();
  const bytes = createByteOwnership({ runtimeTag: "5eed0002" });
  const listeners: FailedWorkChange[] = [];
  const failedWorkListeners = createEmitter<[FailedWorkChange]>();
  failedWorkListeners.on((change) => listeners.push(change));
  const added = failedWork.add(failedWorkStoreSeed({
    projectId: "p1",
    chatId: "c1",
    actionId: "act-1",
    agentName: "Agent",
    reason: "original",
    outcome: "uncertain",
    via: "direct",
    idempotencyKey: "key-1",
  }));
  assert.equal(added.kind, "added");
  if (added.kind !== "added") throw new Error("expected failed item");
  const itemId = added.item.itemId;
  const nextCalls: Submission[] = [];
  const promptCalls: Array<{ text: string; attachments: readonly AttachmentDraft[] | undefined; options: PromptSendOptions | undefined }> = [];
  const chat = fakeChat({
    state: () => ({
      lifecycle: { phase: "ready" },
      turn: { phase: "idle" },
      binding: { state: "established", sessionId: "s", intent: { kind: "first-send" } },
      background: [],
      sendNowOffered: false,
      sendNowDefault: false,
      turnIdentity: { status: "absent" },
    }),
    protocolVersion: () => options.protocolVersion ?? 2,
    redactText: (text) => text.replace("ENV-SECRET", "[redacted]"),
    busyForSend: () => true,
    requestInFlight: () => options.requestInFlight,
    enqueueNextPrompt: (submission: Submission) => {
      nextCalls.push(submission);
      return { count: 0, items: [] };
    },
    prompt: async (text, attachments, promptOptions) => {
      promptCalls.push({ text, attachments, options: promptOptions });
      if (options.promptError !== undefined) throw options.promptError;
    },
  });
  const registry = createChatRegistry();
  const entry: ChatRegistryEntry = { chatId: "c1", agentName: "Agent", cwd: "/w", chat };
  registry.get = () => entry;
  const app = createChatApplication({
    registry,
    catalog: () => [],
    consent: { has: () => true },
    resolveCwd: async () => ({ dir: "/w" }),
    createHostDeps: () => {
      throw new Error("no host deps expected");
    },
    log: noopLog,
  });
  const results: FailedRetryResult[] = [];
  const recovery = createFailedWorkRecovery({
    projectId: "p1",
    app: () => app,
    failedWork,
    stoppedWork: createStoppedWorkStore(),
    bytes,
    failedWorkListeners,
    retrying: new Set<string>(),
    previousStoppedRecord: () => undefined,
  });
  return {
    recovery,
    failedWork,
    itemId,
    nextCalls,
    promptCalls,
    listeners,
    results,
    retry: (recoveryId = "r1") => recovery.retryFailed({ tabId: "tab-1", chatId: "c1", itemId, recoveryId }, result => { results.push(result); }),
  };
}

describe("failed-work Retry routes through send-now (queue-steer §6.3)", () => {
  it("becomes a next row while a request is in flight; the failed row stays until insertion", async () => {
    const f = makeFixture({ requestInFlight: true });
    const outcome = await f.retry();
    assert.deepEqual(outcome, { kind: "pending", recoveryId: "r1", itemId: f.itemId, chatId: "c1" });
    assert.equal(f.promptCalls.length, 0, "no direct prompt while the slot is held");
    assert.equal(f.nextCalls.length, 1);
    const call = f.nextCalls[0]!;
    assert.equal(call.text, "hello");
    assert.equal(call.idempotencyKey, "key-1", "same stored idempotency key");
    assert.equal(call.settleAfterAcceptance, true);
    assert.equal(typeof call.owner?.settled, "function");
    assert.equal(f.failedWork.rows("c1").length, 1, "not released before insertion");
    assert.deepEqual(f.listeners, [], "no removal reported yet");

    // A duplicate retry while pending is refused single-winner.
    const duplicate = await f.retry("r2");
    assert.equal(duplicate.kind, "refused");

    call.owner!.settled("sent");
    assert.equal(f.failedWork.rows("c1").length, 0, "released only after insertion settles sent");
    assert.deepEqual(f.listeners, [{ kind: "removed", chatId: "c1", itemId: f.itemId }]);
  });

  it("keeps the failed row with the new reason when the next row fails", async () => {
    const f = makeFixture({ requestInFlight: true });
    const outcome = await f.retry();
    assert.equal(outcome.kind, "pending");
    const call = f.nextCalls[0]!;
    call.owner!.settled("uncertain", { reason: "May already have run" });
    const rows = f.failedWork.rows("c1");
    assert.equal(rows.length, 1, "the row stays");
    assert.equal(rows[0]!.reason, "May already have run");
    assert.deepEqual(f.listeners, [{ kind: "updated", chatId: "c1", itemId: f.itemId }]);
  });

  it("keeps the failed row when the next row is dropped, then allows a fresh retry", async () => {
    const f = makeFixture({ requestInFlight: true });
    await f.retry();
    assert.equal(f.failedWork.rows("c1").length, 1);
    f.nextCalls[0]!.owner!.settled("dropped");
    assert.equal(f.failedWork.rows("c1").length, 1);
    const second = await f.retry("r2");
    assert.equal(second.kind, "pending", "the single-winner latch released on drop");
  });

  it("a pending retry gets its final result, under its own id", async () => {
    for (const [settled, kind] of [["sent", "retried"], ["uncertain", "failed"], ["dropped", "refused"]] as const) {
      const f = makeFixture({ requestInFlight: true });
      await f.retry("mine");
      assert.equal(f.results.length, 0);
      f.nextCalls[0]!.owner!.settled(settled);
      assert.deepEqual(f.results.map(result => [result.kind, result.recoveryId]), [[kind, "mine"]]);
    }
  });

  it("uses the direct prompt path when no request is in flight", async () => {
    const f = makeFixture({ requestInFlight: false });
    const outcome = await f.retry();
    assert.equal(outcome.kind, "retried");
    assert.equal(f.nextCalls.length, 0);
    assert.equal(f.promptCalls.length, 1);
    assert.equal(f.promptCalls[0]!.text, "hello");
    assert.deepEqual(f.promptCalls[0]!.options, { idempotencyKey: "key-1", settleAfterAcceptance: true });
    assert.equal(f.failedWork.rows("c1").length, 0);
  });

  it("keeps the agent's launch values out of the reason of a refused resend", async () => {
    const f = makeFixture({ requestInFlight: false, promptError: new RequestError(-32602, "bad key ENV-SECRET") });
    const outcome = await f.retry();
    assert.deepEqual(outcome, { kind: "failed", recoveryId: "r1", itemId: f.itemId, reason: "bad key [redacted]" });
    assert.equal(f.failedWork.rows("c1")[0]!.reason, "bad key [redacted]");
  });

  it("remains v2-only", async () => {
    const f = makeFixture({ requestInFlight: true, protocolVersion: 1 });
    const outcome = await f.retry();
    assert.equal(outcome.kind, "refused");
    assert.equal(f.failedWork.rows("c1").length, 1);
  });
});
