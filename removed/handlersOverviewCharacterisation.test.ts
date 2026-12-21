// 8E3 (R-1): characterisation of the remaining command families moved out of
// attachView. Every test drives the pre-move `attachView` dispatch through the
// real channel and pins a case or refusal arm that no existing test reaches.

import assert from "node:assert/strict";
import type { FailedDiscardRequest } from "../src/server/projects.js";
import {
  createFakeProject,
  createFakeProjects,
  startFakeChannel,
  type FakeClient,
} from "./support/fakeRootChannel.js";

const PROJECT = "p1";

async function bind(client: FakeClient): Promise<void> {
  const mark = client.frames.length;
  client.send({ command: "webview/ready", projectId: PROJECT });
  await client.waitFor(frame => frame.t === "tab/resume", "bound project", mark);
  await client.settle(120);
}

async function present(client: FakeClient, chatId: string): Promise<void> {
  const mark = client.frames.length;
  client.send({ command: "webview/ready", projectId: PROJECT, restoreChatId: chatId });
  await client.waitFor(
    frame => frame.t === "view" && frame.view === "show-chat" && frame.chatId === chatId,
    "presented chat",
    mark,
  );
  await client.settle(120);
}

describe("8E3 overview root characterisation", () => {
  it("overview/start is an accepted no-op", async () => {
    const project = createFakeProject(PROJECT, [{ chatId: "chat-1" }]);
    const channel = await startFakeChannel(createFakeProjects(project));
    const client = await channel.connect();
    try {
      await bind(client);
      const mark = client.frames.length;
      client.send({ command: "overview/start", projectId: PROJECT });
      await client.settle(150);
      const added = client.frames.slice(mark);
      assert.equal(added.some(frame => frame.t === "notice" || frame.t === "view"), false, "no refusal or view frame");
    } finally {
      client.close();
      await channel.close();
    }
  });

  it("overview/next-input without a bound runtime posts the no-input notice", async () => {
    const project = createFakeProject(PROJECT, [{ chatId: "chat-1", pending: true }]);
    const channel = await startFakeChannel(createFakeProjects(project));
    const client = await channel.connect();
    try {
      const mark = client.frames.length;
      client.send({ command: "overview/next-input" });
      const notice = await client.waitFor(frame => frame.t === "notice", "no-input notice", mark);
      assert.equal(notice.text, "No conversation needs input.");
    } finally {
      client.close();
      await channel.close();
    }
  });
});

describe("8E3 receipt characterisation", () => {
  it("receipt/ack for an unknown action id changes nothing", async () => {
    const project = createFakeProject(PROJECT, [{ chatId: "chat-1" }]);
    const channel = await startFakeChannel(createFakeProjects(project));
    const client = await channel.connect();
    try {
      await present(client, "chat-1");
      const mark = client.frames.length;
      client.send({ command: "receipt/ack", projectId: PROJECT, chatId: "chat-1", actionId: "missing-action" });
      await client.settle(150);
      assert.equal(
        client.frames.slice(mark).some(frame => typeof frame.t === "string" && frame.t.startsWith("receipt")),
        false,
        "no receipt frame",
      );
    } finally {
      client.close();
      await channel.close();
    }
  });
});

describe("8E3 failed-work characterisation", () => {
  it("failed/retry resends through the runtime and posts the outcome", async () => {
    const requests: FailedDiscardRequest[] = [];
    const project = createFakeProject(PROJECT, [{ chatId: "chat-1" }], {
      retryFailed: async request => {
        requests.push(request);
        return { kind: "retried", recoveryId: request.recoveryId, itemId: request.itemId!, chatId: request.chatId };
      },
    });
    const channel = await startFakeChannel(createFakeProjects(project));
    const client = await channel.connect();
    try {
      const mark = client.frames.length;
      client.send({
        command: "failed/retry",
        projectId: PROJECT,
        chatId: "chat-1",
        itemId: "item-1",
        recoveryId: "recovery-1",
      });
      const outcome = await client.waitFor(
        frame => frame.t === "failed-work-outcome" && frame.chatId === "chat-1",
        "failed retry outcome",
        mark,
      );
      assert.equal(outcome.kind, "retried");
      assert.equal(outcome.itemId, "item-1");
      assert.deepEqual(requests, [{
        tabId: requests[0]?.tabId,
        chatId: "chat-1",
        itemId: "item-1",
        recoveryId: "recovery-1",
      }]);
    } finally {
      client.close();
      await channel.close();
    }
  });
});
