// Chat-scoped messages (option and attachment failures) die with the chat that
// leaves the registry — every path, both hosts — while a chat that stays
// registered keeps them and app-scoped stop outcomes stay visible.

import assert from "node:assert/strict";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  flushTwice,
  loadHostPanel,
  startChat,
  waitFor,
  type HostHarness,
} from "./support/panelHostHarness.js";
import {
  optionFailure,
  optionFailureKey,
  raiseFieldFailure,
} from "../src/messages/optionFailures.js";
import { attachmentNotAddedKey } from "../src/messages/refusalMessages.js";
import {
  hostStatusSink,
  raiseStopCloseFailed,
  raiseStopStopped,
} from "../src/messages/deliveryMessages.js";
import { startStandalone } from "../src/server/server.js";
import type { ChatAggregateDeps } from "../src/chat/chatTypes.js";
import { noopLog } from "../src/util/log.js";

const seedChatMessages = (h: HostHarness, chatId: string): void => {
  raiseFieldFailure(h.panel.messages, optionFailure(chatId, "model", "Model", "refused"));
  const attachmentKey = attachmentNotAddedKey(chatId, "file", 0);
  h.panel.messages.raise(
    "attachment.not-added",
    { kind: "field", chatId, field: "composer" },
    { kind: "file", reason: "too large" },
    { key: attachmentKey },
  );
  h.panel.messages.raise("turn.stalled", { kind: "chat", chatId }, { secondsSinceProgress: 450, thresholdSeconds: 300 }, { episode: 1 });
  h.panel.messages.raise("connection.reconnecting", { kind: "app" });
};

const assertChatMessagesCleared = (h: HostHarness, chatId: string): void => {
  assert.equal(h.panel.messages.get(optionFailureKey(chatId)), undefined, "option failure cleared");
  assert.equal(h.panel.messages.get(attachmentNotAddedKey(chatId, "file", 0)), undefined, "attachment notice cleared");
  assert.equal(h.panel.messages.get(`turn.stalled:chat:${chatId}`), undefined, "chat message cleared");
  assert.ok(h.panel.messages.get("connection.reconnecting:app"), "app-scoped message stays");
};

describe("chat message scope retirement — VS Code panel host", () => {
  it("doClose clears the chat's messages and keeps the stop outcome visible", async () => {
    const h = loadHostPanel();
    try {
      const chatId = await startChat(h);
      seedChatMessages(h, chatId);
      h.panel.overviewActions.closeRequest(chatId);
      await waitFor(() => (h.registry.get(chatId) === undefined ? true : undefined));
      await flushTwice();
      assertChatMessagesCleared(h, chatId);
      assert.equal(h.panel.messages.get("stop:panel")?.code, "stop.successor-launcher", "stop outcome stays visible");
    } finally {
      h.dispose();
    }
  });

  it("doClose announces the user's title captured before retirement", async () => {
    const h = loadHostPanel();
    try {
      const chatId = await startChat(h);
      h.panel.overviewActions.rename(chatId, "My Conversation");
      await flushTwice();
      h.panel.overviewActions.closeRequest(chatId);
      await waitFor(() => (h.registry.get(chatId) === undefined ? true : undefined));
      await flushTwice();
      assert.equal(
        h.panel.messages.get("stop:panel")?.text,
        "Stopped My Conversation. No other conversation is open; showing the new-conversation launcher.",
        "the stop sentence uses the user's title, not the fallback after retire",
      );
    } finally {
      h.dispose();
    }
  });

  it("agent removal (teardownAgentChats) clears the removed chats' messages", async () => {
    const h = loadHostPanel(undefined, undefined, {
      removeAgent: async () => ({ ok: true, target: "user", apply: async () => ({}) }),
    });
    try {
      const chatId = await startChat(h);
      seedChatMessages(h, chatId);
      h.panel.messages.raise("turn.stalled", { kind: "chat", chatId: "other" }, { secondsSinceProgress: 450, thresholdSeconds: 300 }, { key: "sibling:key", episode: 1 });
      await h.panel.requestRemoveAgent("demo-agent");
      await h.receive({ command: "welcome/remove-confirm", agentName: "demo-agent" });
      await waitFor(() => (h.registry.get(chatId) === undefined ? true : undefined));
      await flushTwice();
      assertChatMessagesCleared(h, chatId);
      assert.ok(h.panel.messages.get("sibling:key"), "another chat's message stays");
    } finally {
      h.dispose();
    }
  });

  it("a natural close (closed lifecycle, not doClose) clears its messages when the registry drops it", async () => {
    const h = loadHostPanel();
    try {
      const chatId = await startChat(h);
      seedChatMessages(h, chatId);
      const entry = h.registry.get(chatId);
      assert.ok(entry);
      await entry.chat.close();
      await waitFor(() => (h.registry.get(chatId) === undefined ? true : undefined));
      await flushTwice();
      assertChatMessagesCleared(h, chatId);
    } finally {
      h.dispose();
    }
  });

  it("a teardown failure clears the stale chat messages and keeps the stop-close-failed warning", async () => {
    const h = loadHostPanel(undefined, (real) => ({
      ...real,
      close: async (chatId: string) => {
        await real.close(chatId);
        throw new Error("teardown failed");
      },
    }));
    try {
      const chatId = await startChat(h);
      seedChatMessages(h, chatId);
      h.panel.overviewActions.closeRequest(chatId);
      await waitFor(() => (h.panel.messages.get(`chat.stop-close-failed:chat:${chatId}`) ? true : undefined));
      await flushTwice();
      assert.equal(h.panel.messages.get(optionFailureKey(chatId)), undefined, "option failure cleared");
      assert.equal(
        h.panel.messages.get(`chat.stop-close-failed:chat:${chatId}`)?.code,
        "chat.stop-close-failed",
        "the failed-teardown warning stays visible",
      );
    } finally {
      h.dispose();
    }
  });

  it("a crashed chat that stays registered keeps its messages", async () => {
    const h = loadHostPanel();
    try {
      const chatId = await startChat(h);
      await h.receive({ command: "chat/send", chatId, text: "hello" });
      seedChatMessages(h, chatId);
      h.toolsFor(chatId).crash({ code: 1, signal: null, stderr: "boom" });
      await flushTwice();
      assert.ok(h.registry.get(chatId), "the crashed chat stays registered for reconnect");
      assert.ok(h.panel.messages.get(optionFailureKey(chatId)), "option failure survives");
      assert.ok(h.panel.messages.get(attachmentNotAddedKey(chatId, "file", 0)), "attachment notice survives");
      assert.ok(h.panel.messages.get(`turn.stalled:chat:${chatId}`), "chat message survives");
    } finally {
      h.dispose();
    }
  });
});

describe("chat message scope retirement — standalone server host", () => {
  it("clears a chat's scope when it leaves the registry and keeps app messages, stop outcomes and teardown warnings", async () => {
    const root = await mkdtemp(join(tmpdir(), "acp-chat-scope-"));
    const stateDir = join(root, "state");
    const projectDir = await realpath(await mkdtemp(join(root, "project-")));
    const configPath = join(root, "agents.json");
    await mkdir(stateDir);
    await writeFile(configPath, "{}");
    const runtime = await startStandalone({
      port: 0,
      config: { kind: "path", path: configPath },
      stateDir,
    });
    try {
      const selected = await runtime.server.projects.select(projectDir);
      assert.equal(selected.ok, true);
      if (!selected.ok) return;
      const project = runtime.server.projects.get(selected.projectId);
      assert.ok(project);
      const stubDeps: ChatAggregateDeps = {
        spawnAgent: (() => {
          throw new Error("spawn not expected");
        }) as never,
        createConnection: (() => {
          throw new Error("connection not expected");
        }) as never,
        initialize: () => Promise.resolve({ protocolVersion: 1 } as never),
        isAuthIntent: () => false,
        isAuthRequired: () => false,
        log: noopLog,
        emit: () => {},
        onStateChange: () => {},
      };
      const application = project.activate({
        catalog: () => [],
        createHostDeps: () => stubDeps,
        log: noopLog,
      }).application;
      const center = runtime.server.messageCenters.forProject(selected.projectId);
      const register = (chatId: string): void => {
        application.registry.register({
          chatId,
          agentName: "mock",
          cwd: "/ws",
          agentDefinition: { command: "mock", args: [] },
          deps: stubDeps,
        });
      };
      register("a");
      register("b");
      raiseFieldFailure(center, optionFailure("a", "model", "Model", "refused"));
      const attachmentKey = attachmentNotAddedKey("a", "file", 0);
      center.raise(
        "attachment.not-added",
        { kind: "field", chatId: "a", field: "composer" },
        { kind: "file", reason: "too large" },
        { key: attachmentKey },
      );
      center.raise("turn.stalled", { kind: "chat", chatId: "a" }, { secondsSinceProgress: 450, thresholdSeconds: 300 }, { episode: 1 });
      center.raise("turn.stalled", { kind: "chat", chatId: "b" }, { secondsSinceProgress: 450, thresholdSeconds: 300 }, { key: "sibling:key", episode: 1 });
      center.raise("connection.reconnecting", { kind: "app" });

      await application.service.closeConversation("a");
      assert.equal(center.get(optionFailureKey("a")), undefined, "option failure cleared");
      assert.equal(center.get(attachmentKey), undefined, "attachment notice cleared");
      assert.equal(center.get("turn.stalled:chat:a"), undefined, "chat message cleared");
      assert.ok(center.get("sibling:key"), "another chat's message stays");
      assert.ok(center.get("connection.reconnecting:app"), "app-scoped message stays");
      raiseStopStopped(hostStatusSink(center), "stop:tab-1", 0, false, "tab-1");
      assert.equal(center.get("stop:tab-1")?.code, "stop.conversation-stopped", "stop outcome stays visible");

      register("c");
      raiseFieldFailure(center, optionFailure("c", "model", "Model", "refused"));
      const failing = application.registry.get("c");
      assert.ok(failing);
      failing.chat.close = async () => {
        throw new Error("teardown failed");
      };
      await assert.rejects(() => application.service.closeConversation("c"));
      assert.equal(center.get(optionFailureKey("c")), undefined, "messages cleared on removal before the teardown rejects");
      raiseStopCloseFailed(hostStatusSink(center), "c", "Chat C");
      assert.equal(
        center.get("chat.stop-close-failed:chat:c")?.code,
        "chat.stop-close-failed",
        "the failed-teardown warning stays visible",
      );
    } finally {
      await runtime.server.shutdown().catch(() => undefined);
      await runtime.dispose();
      await rm(root, { recursive: true, force: true });
    }
  });
});
