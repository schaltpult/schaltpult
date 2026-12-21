// queue-steer stage 2 (§6.3): Retry routes through send-now. While a request is
// in flight it becomes a next row (pending outcome, failed row not released
// until insertion); otherwise the direct v2 resend path is unchanged.

import assert from "node:assert/strict";
import { createFailedWorkStore } from "../src/application/failedWork.js";
import type { FailedWorkChange } from "../src/server/projectTypes.js";
import { createStoppedWorkStore } from "../src/application/stoppedWork.js";
import { createByteOwnership } from "../src/application/byteOwnership.js";
import { createFailedWorkRecovery } from "../src/server/failedWorkRecovery.js";
import { createEmitter } from "../src/util/emitter.js";

type NextCall = {
  text: string;
  attachments: readonly unknown[] | undefined;
  options: {
    idempotencyKey?: string;
    settleAfterAcceptance?: true;
    onSettled?: (outcome: "sent" | "failed" | "uncertain" | "dropped", detail?: { reason?: string; failureKind?: string }) => void;
  } | undefined;
};

function makeFixture(options: { requestInFlight: boolean; protocolVersion?: 1 | 2 }) {
  const failedWork = createFailedWorkStore();
  const bytes = createByteOwnership({ runtimeTag: "5eed0002" });
  const listeners: FailedWorkChange[] = [];
  const failedWorkListeners = createEmitter<[FailedWorkChange]>();
  failedWorkListeners.on((change) => listeners.push(change));
  const added = failedWork.add({
    projectId: "p1",
    chatId: "c1",
    actionId: "act-1",
    agentName: "Agent",
    text: "hello",
    attachments: [],
    reason: "original",
    outcome: "uncertain",
    via: "direct",
    idempotencyKey: "key-1",
  });
  assert.equal(added.kind, "added");
  if (added.kind !== "added") throw new Error("expected failed item");
  const itemId = added.item.itemId;
  const nextCalls: NextCall[] = [];
  const promptCalls: Array<{ text: string; attachments: readonly unknown[] | undefined; options: unknown }> = [];
  const chat = {
    state: () => ({ binding: { state: "established" }, lifecycle: { phase: "ready" } }),
    protocolVersion: () => options.protocolVersion ?? 2,
    busyForSend: () => true,
    requestInFlight: () => options.requestInFlight,
    enqueueNextPrompt: (
      text: string,
      attachments: readonly unknown[] | undefined,
      callOptions: NextCall["options"],
    ) => {
      nextCalls.push({ text, attachments, options: callOptions });
      return { count: 0, items: [] };
    },
    prompt: async (text: string, attachments: readonly unknown[] | undefined, promptOptions: unknown) => {
      promptCalls.push({ text, attachments, options: promptOptions });
    },
  };
  const recovery = createFailedWorkRecovery({
    projectId: "p1",
    app: () => ({ registry: { get: (chatId: string) => (chatId === "c1" ? { chat } : undefined) } }) as never,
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
    retry: (recoveryId = "r1") => recovery.retryFailed({ tabId: "tab-1", chatId: "c1", itemId, recoveryId }),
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
    assert.equal(call.options?.idempotencyKey, "key-1", "same stored idempotency key");
    assert.equal(call.options?.settleAfterAcceptance, true);
    assert.equal(typeof call.options?.onSettled, "function");
    assert.equal(f.failedWork.rows("c1").length, 1, "not released before insertion");
    assert.deepEqual(f.listeners, [], "no removal reported yet");

    // A duplicate retry while pending is refused single-winner.
    const duplicate = await f.retry("r2");
    assert.equal(duplicate.kind, "refused");

    call.options!.onSettled!("sent");
    assert.equal(f.failedWork.rows("c1").length, 0, "released only after insertion settles sent");
    assert.deepEqual(f.listeners, [{ kind: "removed", chatId: "c1", itemId: f.itemId }]);
  });

  it("keeps the failed row with the new reason when the next row fails", async () => {
    const f = makeFixture({ requestInFlight: true });
    const outcome = await f.retry();
    assert.equal(outcome.kind, "pending");
    const call = f.nextCalls[0]!;
    call.options!.onSettled!("uncertain", { reason: "May already have run" });
    const rows = f.failedWork.rows("c1");
    assert.equal(rows.length, 1, "the row stays");
    assert.equal(rows[0]!.reason, "May already have run");
    assert.deepEqual(f.listeners, [{ kind: "updated", chatId: "c1", itemId: f.itemId }]);
  });

  it("keeps the failed row when the next row is dropped, then allows a fresh retry", async () => {
    const f = makeFixture({ requestInFlight: true });
    await f.retry();
    assert.equal(f.failedWork.rows("c1").length, 1);
    f.nextCalls[0]!.options!.onSettled!("dropped");
    assert.equal(f.failedWork.rows("c1").length, 1);
    const second = await f.retry("r2");
    assert.equal(second.kind, "pending", "the single-winner latch released on drop");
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

  it("remains v2-only", async () => {
    const f = makeFixture({ requestInFlight: true, protocolVersion: 1 });
    const outcome = await f.retry();
    assert.equal(outcome.kind, "refused");
    assert.equal(f.failedWork.rows("c1").length, 1);
  });
});
