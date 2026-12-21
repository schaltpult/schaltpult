// Queue-steer stage 3: the host pushes the effective busy-send default next to
// sendNowOffered on turn and queued frames and re-pushes it on a setting change.

import assert from "node:assert/strict";
import { loadHostPanel, startChat, flushTwice } from "./support/panelHostHarness.js";
import { createFakeProject, createFakeProjects, startFakeChannel } from "./support/fakeRootChannel.js";
import { resolveEffectiveSettings } from "../src/server/settings.js";
import { createStandalonePorts } from "../src/server/standalonePorts.js";
import { noopLog } from "../src/util/log.js";

describe("busy-send default fact (queue-steer stage 3)", () => {
  it("native: pushes sendNowDefault with sendNowOffered on turn and queued frames and re-pushes on change", async () => {
    let defaultSendNow = false;
    const h = loadHostPanel(() => ({}), undefined, {
      aggregateDeps: () => ({ sendNowDefault: () => defaultSendNow }),
    });
    try {
      const chatId = await startChat(h);
      await flushTwice();
      const turnFrames = () => h.posts.filter(p => p.t === "turn" && p.chatId === chatId);
      const queuedFrames = () => h.posts.filter(p => p.t === "queued-prompts" && p.chatId === chatId);
      assert.ok(turnFrames().length > 0, "turn frames posted");
      assert.ok(queuedFrames().length > 0, "queued frames posted");
      assert.equal(turnFrames().at(-1)!.sendNowDefault, false);
      assert.equal(queuedFrames().at(-1)!.sendNowDefault, false);
      assert.equal(typeof turnFrames().at(-1)!.sendNowOffered, "boolean");
      assert.equal(typeof queuedFrames().at(-1)!.sendNowOffered, "boolean");

      defaultSendNow = true;
      const from = h.posts.length;
      h.panel.onBusySendModeChanged();
      await flushTwice();
      const turn = h.posts.slice(from).find(p => p.t === "turn" && p.chatId === chatId);
      const queued = h.posts.slice(from).find(p => p.t === "queued-prompts" && p.chatId === chatId);
      assert.ok(turn, "turn frame re-pushed");
      assert.ok(queued, "queued frame re-pushed");
      assert.equal(turn!.sendNowDefault, true);
      assert.equal(queued!.sendNowDefault, true);
      assert.equal(typeof turn!.sendNowOffered, "boolean");
      assert.equal(h.registry.get(chatId)!.chat.sendNowDefault(), true);
      assert.equal(h.registry.get(chatId)!.chat.state().sendNowDefault, true);
    } finally {
      h.dispose();
    }
  });

  it("browser: pushes sendNowDefault with sendNowOffered on turn and queued frames and re-pushes after settings save", async () => {
    let stored: "queue" | "sendNow" = "queue";
    const project = createFakeProject(
      "p1",
      [{ chatId: "a", turnPhase: "running", sendNowOffered: true, sendNowDefault: false }],
      { stateFacts: true },
    );
    const channel = await startFakeChannel(createFakeProjects(project), {
      settings: {
        resolve: (projectId) => resolveEffectiveSettings({
          global: {},
          project: projectId === "p1" ? { busySendMode: stored } : {},
        }),
        save: async (request) => {
          if (request.key === "busySendMode") {
            stored = request.value === "sendNow" ? "sendNow" : "queue";
            project.setRootState("a", { sendNowDefault: stored === "sendNow" });
          }
          return { ok: true, entryRevision: "rev-1", revision: "rev-1", created: false };
        },
        remove: async () => ({ ok: true, entryRevision: null, revision: "rev-1", created: false }),
        refreshInactivity: () => {},
      },
    });
    const client = await channel.connect();
    try {
      client.send({ command: "overview/activate", projectId: "p1", chatId: "a" });
      const turn = await client.waitFor(f => f.t === "turn" && f.chatId === "a", "initial turn");
      const queue = await client.waitFor(f => f.t === "queued-prompts" && f.chatId === "a", "initial queue");
      assert.equal(turn.sendNowOffered, true);
      assert.equal(turn.sendNowDefault, false);
      assert.equal(queue.sendNowOffered, true);
      assert.equal(queue.sendNowDefault, false);

      const from = client.frames.length;
      client.send({
        command: "settings/save",
        projectId: "p1",
        scope: "project",
        key: "busySendMode",
        value: "sendNow",
        expectedRevision: null,
      });
      const saved = await client.waitFor(f => f.t === "settings/saved", "saved", from);
      assert.equal(saved.key, "busySendMode");
      const repushedTurn = await client.waitFor(
        f => f.t === "turn" && f.chatId === "a" && f.sendNowDefault === true,
        "repushed turn",
        from,
      );
      const repushedQueue = await client.waitFor(
        f => f.t === "queued-prompts" && f.chatId === "a" && f.sendNowDefault === true,
        "repushed queued-prompts",
        from,
      );
      assert.equal(repushedTurn.sendNowOffered, true);
      assert.equal(repushedQueue.sendNowOffered, true);
    } finally {
      client.close();
      await channel.close();
    }
  });

  it("standalone ports compute sendNowDefault from the chat project's effective setting", () => {
    const settings = {
      effective: (projectId: string) => resolveEffectiveSettings({
        global: {},
        project: projectId === "p2" ? { busySendMode: "sendNow" } : {},
      }),
    };
    const ports = createStandalonePorts({ log: noopLog, clientVersion: "0.0.0-test", settings });
    assert.equal(ports.createHostDeps("agent", "p1").sendNowDefault?.(), false);
    assert.equal(ports.createHostDeps("agent", "p2").sendNowDefault?.(), true);
  });
});
