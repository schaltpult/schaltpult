// 8E2 (R-1): characterisation of the chat command families moved out of
// attachView. Every test drives the pre-move `attachView` dispatch through the
// real channel and pins a case or refusal arm that no existing test reaches.

import assert from "node:assert/strict";
import type { CatalogEntry } from "../src/discovery/catalog.js";
import type { SessionOptionsView } from "../src/domain/acpProjection.js";
import {
  createFakeProject,
  createFakeProjects,
  startFakeChannel,
  type FakeClient,
} from "./support/fakeRootChannel.js";

const PROJECT = "p1";
const ENTRY: CatalogEntry = { name: "agent", agentDefinition: { command: "agent", args: [] } };

const MODEL_OPTIONS: SessionOptionsView = {
  source: "configOptions",
  options: [{
    id: "model",
    name: "Model",
    category: "model",
    currentValue: "a",
    values: [{ value: "a", label: "A" }, { value: "b", label: "B" }],
  }],
};

async function present(client: FakeClient, chatId: string): Promise<void> {
  const mark = client.frames.length;
  client.send({ command: "webview/ready", projectId: PROJECT, restoreChatId: chatId });
  await client.waitFor(
    frame => frame.t === "view" && frame.view === "show-chat" && frame.chatId === chatId,
    "presented chat",
    mark,
  );
}

async function bind(client: FakeClient): Promise<void> {
  const mark = client.frames.length;
  client.send({ command: "webview/ready", projectId: PROJECT });
  await client.waitFor(frame => frame.t === "tab/resume", "bound project", mark);
}

describe("8E2 chat interaction characterisation", () => {
  it("chat/dismiss-health dismisses through the aggregate and answers the current fact", async () => {
    const project = createFakeProject(PROJECT, [{ chatId: "chat-1", turnPhase: "running" }], { stateFacts: true });
    const channel = await startFakeChannel(createFakeProjects(project));
    const client = await channel.connect();
    try {
      await present(client, "chat-1");
      const mark = client.frames.length;
      client.send({ command: "chat/dismiss-health", projectId: PROJECT, chatId: "chat-1" });
      const health = await client.waitFor(
        frame => frame.t === "turn-health" && frame.chatId === "chat-1" && frame.dismissed === true,
        "dismissed health fact",
        mark,
      );
      assert.equal(health.health, null);
      assert.deepEqual(project.effects.healthDismissals, ["chat-1"]);
    } finally {
      client.close();
      await channel.close();
    }
  });

  it("chat/option-favorite refuses loudly when no favorites store is wired", async () => {
    const project = createFakeProject(PROJECT, [{ chatId: "chat-1", sessionOptions: MODEL_OPTIONS }]);
    const channel = await startFakeChannel(createFakeProjects(project));
    const client = await channel.connect();
    try {
      await present(client, "chat-1");
      const mark = client.frames.length;
      client.send({
        command: "chat/option-favorite",
        projectId: PROJECT,
        chatId: "chat-1",
        configId: "model",
        value: "b",
        favorite: true,
      });
      const refused = await client.waitFor(
        frame => frame.t === "notice" && frame.tone === "error",
        "favorite refusal",
        mark,
      );
      assert.equal(refused.text, "Favorite not saved: unavailable",
        "without a center the boundary still tells the user");
    } finally {
      client.close();
      await channel.close();
    }
  });

  it("chat/auth-cancel aborts the flow and re-projects the card", async () => {
    const project = createFakeProject(PROJECT, [{ chatId: "chat-1" }], {
      auth: { state: "waiting-pick", methodIds: ["method-1"] },
    });
    const channel = await startFakeChannel(createFakeProjects(project));
    const client = await channel.connect();
    try {
      await present(client, "chat-1");
      const mark = client.frames.length;
      client.send({ command: "chat/auth-cancel", projectId: PROJECT, chatId: "chat-1" });
      const card = await client.waitFor(
        frame => frame.t === "auth" && frame.chatId === "chat-1",
        "auth card after cancel",
        mark,
      );
      assert.equal(card.state, "waiting-pick");
      assert.deepEqual(project.effects.authCancels, ["chat-1"]);
    } finally {
      client.close();
      await channel.close();
    }
  });
});

describe("8E2 chat recovery characterisation", () => {
  it("chat/reconnect answers a refused reconnect with one notice", async () => {
    const project = createFakeProject(PROJECT, [{ chatId: "chat-1", lifecyclePhase: "crashed" }], {
      stateFacts: true,
      reconnect: async () => { throw new Error("reconnect refused by test"); },
    });
    const channel = await startFakeChannel(createFakeProjects(project));
    const client = await channel.connect();
    try {
      await present(client, "chat-1");
      const mark = client.frames.length;
      client.send({ command: "chat/reconnect", projectId: PROJECT, chatId: "chat-1" });
      const notice = await client.waitFor(
        frame => frame.t === "notice" && frame.chatId === "chat-1",
        "reconnect notice",
        mark,
      );
      assert.match(String(notice.text), /reconnect refused by test/);
    } finally {
      client.close();
      await channel.close();
    }
  });

  it("recovery/new-session-confirm refuses when the agent left the catalog", async () => {
    const project = createFakeProject(PROJECT, [{
      chatId: "chat-1",
      binding: { state: "failed-open", reason: "error", intent: { kind: "reconnect-restore" } },
    }], { stateFacts: true });
    const channel = await startFakeChannel(createFakeProjects(project), { catalogFor: () => [] });
    const client = await channel.connect();
    try {
      await present(client, "chat-1");
      const armed = client.frames.length;
      client.send({ command: "recovery/new-session", projectId: PROJECT, chatId: "chat-1" });
      await client.waitFor(
        frame => frame.t === "recovery" && frame.chatId === "chat-1" && frame.confirmNewSession === true,
        "armed new-session confirmation",
        armed,
      );
      const mark = client.frames.length;
      client.send({ command: "recovery/new-session-confirm", projectId: PROJECT, chatId: "chat-1" });
      const notice = await client.waitFor(
        frame => frame.t === "notice" && frame.chatId === "chat-1",
        "missing-definition refusal",
        mark,
      );
      assert.match(String(notice.text), /is not in the current effective catalog/);
      assert.equal(project.effects.launches.length, 0, "nothing was started");
    } finally {
      client.close();
      await channel.close();
    }
  });

  it("overview/restart-request refuses before arming when launch authority is gone", async () => {
    const project = createFakeProject(PROJECT, [{ chatId: "chat-1", turnPhase: "running" }]);
    const channel = await startFakeChannel(createFakeProjects(project));
    const client = await channel.connect();
    try {
      await present(client, "chat-1");
      const mark = client.frames.length;
      client.send({ command: "overview/restart-request", projectId: PROJECT, chatId: "chat-1" });
      const notice = await client.waitFor(
        frame => frame.t === "notice" && frame.chatId === "chat-1",
        "launch-authority refusal",
        mark,
      );
      assert.match(String(notice.text), /is not in the current effective catalog/);
      const restarts = client.frames.slice(mark).filter(frame => frame.t === "restart" && frame.confirmRestart === true);
      assert.deepEqual(restarts, [], "nothing was armed");
    } finally {
      client.close();
      await channel.close();
    }
  });

  it("overview/restart-request presents the chat and recovery/restart-cancel disarms it", async () => {
    const project = createFakeProject(PROJECT, [{ chatId: "chat-1", turnPhase: "running" }, { chatId: "chat-2" }], {
      catalog: [ENTRY],
      consentGranted: true,
    });
    const channel = await startFakeChannel(createFakeProjects(project));
    const client = await channel.connect();
    try {
      await bind(client);
      // A fresh bind presents the runtime's latest chat; the request must move
      // the presentation to chat-1 before the confirmation is posted.
      await client.waitFor(
        frame => frame.t === "view" && frame.view === "show-chat" && frame.chatId === "chat-2",
        "bind presents the latest chat",
      );
      const mark = client.frames.length;
      client.send({ command: "overview/restart-request", projectId: PROJECT, chatId: "chat-1" });
      const armed = await client.waitFor(
        frame => frame.t === "restart" && frame.chatId === "chat-1" && frame.confirmRestart === true,
        "armed restart confirmation",
        mark,
      );
      assert.equal(armed.agentName, "agent");
      await client.waitFor(
        frame => frame.t === "view" && frame.view === "show-chat" && frame.chatId === "chat-1",
        "restart confirmation lands in the chat transcript",
        mark,
      );

      const cancelMark = client.frames.length;
      client.send({ command: "recovery/restart-cancel", projectId: PROJECT, chatId: "chat-1" });
      const disarmed = await client.waitFor(
        frame => frame.t === "restart" && frame.chatId === "chat-1",
        "disarmed restart confirmation",
        cancelMark,
      );
      assert.equal(disarmed.confirmRestart, undefined);
    } finally {
      client.close();
      await channel.close();
    }
  });
});
