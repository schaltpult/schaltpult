// 49-06 (D-14, D-17): the prompt path distinguishes pre-request failures from
// a transport close after the RPC was issued, and descriptors are captured in
// the immutable acceptance without reaching the agent request.

import assert from "node:assert";
import { RequestError } from "@agentclientprotocol/sdk/unstable";
import { settleTicks } from "./support/ticks.js";
import {
  ENTRY,
  disposeServiceFixtures,
  serviceFixture,
} from "./support/chatServiceTestFixture.js";

afterEach(disposeServiceFixtures);

describe("chatService (06.2-21, A08/R02)", () => {
  // 49-06 (D-14, SEND-03): the prompt path distinguishes pre-request failures
  // (definite no execution) from a transport close after the RPC was issued
  // (bytes may have reached the agent). Nothing is inferred from silence,
  // a timeout or message text.
  describe("submission uncertainty (49-06)", () => {
    const identity = (chatId: string) => ({
      runtimeId: "runtime-1",
      projectId: "project-1",
      chatId,
      tabId: "tab-1",
    });

    it("a transport close after the prompt RPC settles uncertain with exactly one prompt request", async () => {
      let promptCalls = 0;
      const f = serviceFixture({
        agentOverrides: {
          prompt: () => {
            promptCalls += 1;
            // Never answer; the transport close below rejects the request.
            return new Promise<never>(() => {});
          },
        },
      });
      const started = await f.service.startConversation(ENTRY);
      assert.strictEqual(started.status, "started");
      if (started.status !== "started") return;
      const pending = f.service.acceptSubmission({
        chatId: started.chatId,
        text: "hello",
        actionId: "act-1",
        draftRevision: 1,
        identity: identity(started.chatId),
      });
      await settleTicks(3);
      assert.strictEqual(promptCalls, 1, "the prompt RPC was issued");
      f.mocks[0]!.connection!.close(new Error("ACP connection closed"));
      const outcome = await pending;
      const uncertain = outcome as {
        status: string;
        acceptance: { outcome: string };
      };
      assert.strictEqual(uncertain.status, "uncertain");
      assert.strictEqual(uncertain.acceptance.outcome, "uncertain");
      assert.strictEqual(promptCalls, 1, "one session/prompt request per accepted action");
    });

    it("a RequestError answer settles failed/agent-refused", async () => {
      let promptCalls = 0;
      const f = serviceFixture({
        agentOverrides: {
          prompt: async () => {
            promptCalls += 1;
            throw new RequestError(-32602, "agent refused the prompt");
          },
        },
      });
      const started = await f.service.startConversation(ENTRY);
      assert.strictEqual(started.status, "started");
      if (started.status !== "started") return;
      const outcome = await f.service.acceptSubmission({
        chatId: started.chatId,
        text: "hello",
        actionId: "act-1",
        draftRevision: 1,
        identity: identity(started.chatId),
      });
      assert.strictEqual(outcome.status, "failed");
      if (outcome.status !== "failed") return;
      assert.strictEqual(outcome.acceptance.outcome, "failed");
      assert.strictEqual(outcome.acceptance.failureKind, "agent-refused");
      assert.strictEqual(promptCalls, 1);
    });

    it("a pre-request budget failure settles failed/pre-delivery and never emits the echo", async () => {
      const f = serviceFixture({ maxPromptFrameBytes: 8 });
      const started = await f.service.startConversation(ENTRY);
      assert.strictEqual(started.status, "started");
      if (started.status !== "started") return;
      const text = "budget busting text";
      const outcome = await f.service.acceptSubmission({
        chatId: started.chatId,
        text,
        actionId: "act-1",
        draftRevision: 1,
        identity: identity(started.chatId),
      });
      assert.strictEqual(outcome.status, "failed");
      if (outcome.status !== "failed") return;
      assert.strictEqual(outcome.acceptance.outcome, "failed");
      assert.strictEqual(outcome.acceptance.failureKind, "pre-delivery");
      const items = f.registry.get(started.chatId)!.chat.snapshot().items;
      assert.ok(
        !items.some((item) => "text" in item && item.text === text),
        "the user echo is never emitted for a pre-request failure",
      );
      assert.ok(
        items.some(
          (item) => "text" in item && item.text.startsWith("prompt failed:"),
        ),
        "the host failure notice remains a timeline row",
      );
    });

    it("an agent internal error after the prompt RPC keeps the user echo as the record", async () => {
      // CR-05: the SDK reports any exception an agent handler throws as
      // -32603. Such an answer can follow streamed output and tool side
      // effects, so it is `uncertain` — the echoed user row must stay.
      const f = serviceFixture({
        agentOverrides: {
          prompt: async () => {
            throw new RequestError(-32603, "internal error");
          },
        },
      });
      const started = await f.service.startConversation(ENTRY);
      assert.strictEqual(started.status, "started");
      if (started.status !== "started") return;
      const text = "uncertain prompt text 49";
      const outcome = await f.service.acceptSubmission({
        chatId: started.chatId,
        text,
        actionId: "act-1",
        draftRevision: 1,
        identity: identity(started.chatId),
      });
      assert.strictEqual(outcome.status, "uncertain");
      assert.strictEqual((outcome as { acceptance: { outcome: string } }).acceptance.outcome, "uncertain");
      const items = f.registry.get(started.chatId)!.chat.snapshot().items;
      assert.ok(
        items.some((item) => "text" in item && item.text === text),
        "the user echo is the transcript record of an uncertain prompt",
      );
    });
  });

  // 49-06 (D-17, G-PARITY): descriptors are captured in the immutable
  // acceptance but never reach the agent request; the native failure surface
  // keeps its HEAD shape and notice text.
  describe("submission descriptors and native parity (49-06)", () => {
    const identity = (chatId: string) => ({
      runtimeId: "runtime-1",
      projectId: "project-1",
      chatId,
      tabId: "tab-1",
    });

    it("captures attachment descriptors while the agent request stays text-only", async () => {
      const seen: { sessionId: string; prompt: { type: string }[] }[] = [];
      const f = serviceFixture({
        agentOverrides: {
          prompt: async (params) => {
            seen.push(params);
            throw new RequestError(-32602, "agent refused the prompt");
          },
        },
      });
      const started = await f.service.startConversation(ENTRY);
      assert.strictEqual(started.status, "started");
      if (started.status !== "started") return;
      const descriptor = { id: "a", name: "n.txt", kind: "text", size: 4 };
      const outcome = await f.service.acceptSubmission({
        chatId: started.chatId,
        text: "hello",
        actionId: "act-1",
        draftRevision: 1,
        identity: identity(started.chatId),
        attachments: [descriptor],
      });
      assert.strictEqual(outcome.status, "failed");
      if (outcome.status !== "failed") return;
      assert.deepStrictEqual(outcome.acceptance.attachments, [descriptor]);
      assert.strictEqual(seen.length, 1);
      assert.deepStrictEqual(seen[0]!.prompt, [{ type: "text", text: "hello" }]);
      assert.ok(
        !Object.prototype.hasOwnProperty.call(seen[0], "attachments"),
        "descriptor-only fields never reach the agent request",
      );
    });

    it("records an omitted attachment list as an empty frozen array", async () => {
      const f = serviceFixture({
        agentOverrides: {
          prompt: async () => {
            throw new RequestError(-32602, "agent refused the prompt");
          },
        },
      });
      const started = await f.service.startConversation(ENTRY);
      assert.strictEqual(started.status, "started");
      if (started.status !== "started") return;
      const outcome = await f.service.acceptSubmission({
        chatId: started.chatId,
        text: "hello",
        actionId: "act-1",
        draftRevision: 1,
        identity: identity(started.chatId),
      });
      assert.strictEqual(outcome.status, "failed");
      if (outcome.status !== "failed") return;
      assert.deepStrictEqual(outcome.acceptance.attachments, []);
      assert.ok(Object.isFrozen(outcome.acceptance.attachments));
    });

    it("one real prompt failure is one error line across service and aggregate; a cancellation is debug only", async () => {
      const failing = serviceFixture({ agentOverrides: { prompt: async () => { throw new RequestError(-32602, "agent refused"); } } });
      const failedChat = await failing.service.startConversation(ENTRY);
      assert.strictEqual(failedChat.status, "started");
      if (failedChat.status !== "started") return;
      const failed = await failing.service.submitPrompt(failedChat.chatId, "go");
      assert.strictEqual(failed.status, "failed");
      assert.strictEqual(
        failing.log.entries.filter((entry) => entry.level === "error" && entry.line.includes("prompt failed")).length,
        1,
        JSON.stringify(failing.log.entries),
      );

      const cancelling = serviceFixture({ agentOverrides: { prompt: async () => { throw new RequestError(-32800, "cancelled"); } } });
      const cancelChat = await cancelling.service.startConversation(ENTRY);
      assert.strictEqual(cancelChat.status, "started");
      if (cancelChat.status !== "started") return;
      await cancelling.service.submitPrompt(cancelChat.chatId, "go");
      assert.strictEqual(cancelling.log.entries.some((entry) => entry.level === "error"), false, JSON.stringify(cancelling.log.entries));
    });

    it("a pre-request failure outcome is a superset of the HEAD keys and keeps the notice text", async () => {
      const f = serviceFixture({ maxPromptFrameBytes: 8 });
      const started = await f.service.startConversation(ENTRY);
      assert.strictEqual(started.status, "started");
      if (started.status !== "started") return;
      const outcome = await f.service.submitPrompt(started.chatId, "budget busting text");
      assert.strictEqual(outcome.status, "failed");
      if (outcome.status !== "failed") return;
      assert.deepStrictEqual(
        Object.keys(outcome).filter((key) => ["status", "chatId", "error"].includes(key)).sort(),
        ["chatId", "error", "status"],
        "HEAD keys are all present",
      );
      assert.strictEqual(outcome.failureKind, "pre-delivery");
      const message = (outcome.error as Error).message;
      const items = f.registry.get(started.chatId)!.chat.snapshot().items;
      assert.ok(
        items.some((item) => "text" in item && item.text === `prompt failed: ${message}`),
        "the appended notice text is unchanged",
      );
    });
  });
});
