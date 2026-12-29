// 52-01 (HEALTH-01): live turn-health over real sockets.
import assert from "node:assert/strict";
import { join } from "node:path";
import { connectClient, type Frame, type WsClient } from "./support/wsClient.js";
import { waitFor } from "./support/waitFor.js";
import {
  assertStallHealth,
  isHealth,
  launch,
  recoveryServer,
  send,
  startSecondChat,
} from "./support/recoveryHarness.js";

describe("server live health (52-01, HEALTH-01)", function () {
  this.timeout(90000);
  it("live health pushes the stalled detail to the presenting chat and clears on progress", async function () {
    const server = await recoveryServer();
    let client: WsClient | undefined;
    try {
      client = await connectClient(server.origin, server.cookie, { timeoutMs: 30_000, awaitStatus: false });
      client.send({ command: "webview/ready", projectId: server.projectId });
      const { chatId } = await launch(client, server);

      const from = client.frames.length;
      await send(client, server, chatId, "stay silent");

      const stalled = await client.waitFor(
        frame => isHealth(frame) && frame.chatId === chatId && frame.health !== null,
        "possibly-stalled health",
        from,
      );
      assertStallHealth(stalled.health);

      // Observe-only: no cancel, stop or ended effect follows the fact.
      const afterStall = client.frames.length;
      const cleared = await client.waitFor(
        frame => isHealth(frame) && frame.chatId === chatId && frame.health === null,
        "healthy health after progress",
        afterStall,
      );
      assert.equal(cleared.health, null);
      const effects = client.frames.slice(afterStall).filter(frame =>
        frame.t === "stop/ended"
        || (frame.t === "turn" && frame.phase === "cancelRequested"),
      );
      assert.deepEqual(effects, [], "a health fact never cancels or stops the turn");
    } finally {
      client?.ws.terminate();
      await server.dispose();
    }
  });

  it("a connection presenting another chat receives zero health frames", async function () {
    const server = await recoveryServer();
    let watcher: WsClient | undefined;
    let owner: WsClient | undefined;
    try {
      watcher = await connectClient(server.origin, server.cookie, { timeoutMs: 30_000, awaitStatus: false });
      watcher.send({ command: "webview/ready", projectId: server.projectId });
      const watched = await launch(watcher, server);

      const ownedChatId = await startSecondChat(server);
      assert.notEqual(watched.chatId, ownedChatId);

      owner = await connectClient(server.origin, server.cookie, { timeoutMs: 30_000, awaitStatus: false });
      owner.send({ command: "webview/ready", projectId: server.projectId });
      const activated = owner.frames.length;
      owner.send({ command: "overview/activate", projectId: server.projectId, chatId: ownedChatId });
      await owner.waitFor(frame => frame.t === "view" && frame.view === "show-chat" && frame.chatId === ownedChatId, "owner show-chat", activated);

      const from = watcher.frames.length;
      await send(owner, server, ownedChatId, "stay silent");
      const stalled = await owner.waitFor(
        frame => isHealth(frame) && frame.chatId === ownedChatId && frame.health !== null,
        "owner stall",
        from,
      );
      assert.ok(stalled.health !== null);

      // Negative evidence: the watcher's chat is healthy and never develops a
      // frame for the other chat.
      await watcher.sync();
      const foreign = watcher.frames.slice(from).filter(frame => isHealth(frame) && frame.chatId === ownedChatId);
      assert.deepEqual(foreign, [], "a non-presented chat's health never crosses the connection");
    } finally {
      watcher?.ws.terminate();
      owner?.ws.terminate();
      await server.dispose();
    }
  });

  it("presentation carries the current health in the snapshot tail exactly once", async function () {
    const server = await recoveryServer();
    let owner: WsClient | undefined;
    let joiner: WsClient | undefined;
    try {
      owner = await connectClient(server.origin, server.cookie, { timeoutMs: 30_000, awaitStatus: false });
      owner.send({ command: "webview/ready", projectId: server.projectId });
      await launch(owner, server);
      const chatId = await startSecondChat(server);
      const presented = owner.frames.length;
      owner.send({ command: "overview/activate", projectId: server.projectId, chatId });
      await owner.waitFor(frame => frame.t === "view" && frame.view === "show-chat" && frame.chatId === chatId, "owner presents second chat", presented);

      await send(owner, server, chatId, "stay silent");
      await owner.waitFor(
        frame => isHealth(frame) && frame.chatId === chatId && frame.health !== null,
        "stall before join",
      );

      joiner = await connectClient(server.origin, server.cookie, { timeoutMs: 30_000, awaitStatus: false });
      joiner.send({ command: "webview/ready", projectId: server.projectId });
      const from = joiner.frames.length;
      joiner.send({ command: "overview/activate", projectId: server.projectId, chatId });
      await joiner.waitFor(frame => frame.t === "view" && frame.view === "show-chat" && frame.chatId === chatId, "joined show-chat", from);
      const carried = await joiner.waitFor(
        frame => isHealth(frame) && frame.chatId === chatId && frame.health !== null,
        "carried health",
        from,
      );
      assertStallHealth(carried.health);
      // The presentation burst ends at the carried frame; a later elapsed-second
      // update is a live change, not a re-render of the snapshot tail.
      const carriedAt = joiner.frames.indexOf(carried);
      assert.notEqual(carriedAt, -1, "the carried frame is retained in the client log");
      const healthFrames = joiner.frames
        .slice(from, carriedAt + 1)
        .filter(frame => isHealth(frame) && frame.chatId === chatId);
      assert.equal(healthFrames.length, 1, "presentation carries the fact once, not on every re-render");
    } finally {
      owner?.ws.terminate();
      joiner?.ws.terminate();
      await server.dispose();
    }
  });
});
