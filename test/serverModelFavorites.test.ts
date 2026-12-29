// 50-03 (MODEL-04/MODEL-05/MODEL-06): project model favourites over real sockets
// and durable storage.
import assert from "node:assert/strict";
import { mkdir, stat } from "node:fs/promises";
import { rm } from "node:fs/promises";
import { join } from "node:path";
import { messageText } from "../src/messages/catalog.js";
import { connectClient, type Frame, type WsClient } from "./support/wsClient.js";
import {
  establishedOptions,
  favoriteFailureText,
  isFavoriteFailure,
  isFavoritePatch,
  isShowChat,
  isShowChatTail,
  launch,
  launchGranted,
  promptOnce,
  sessionServer,
} from "./support/sessionControlsHarness.js";

describe("server project model favorites (50-03, MODEL-04/MODEL-05)", function () {
  this.timeout(180000);
  it("persists a star durably, echoes once per project tab and projects it after a restart", async function () {
    const server = await sessionServer();
    let a: WsClient | undefined;
    let b: WsClient | undefined;
    let c: WsClient | undefined;
    try {
      a = await connectClient(server.origin, server.cookie);
      const chatId = await launch(a, server, "one");
      await promptOnce(a, server, chatId, "establish");
      await establishedOptions(a, chatId);
      assert.deepEqual(isShowChatTail(a.frames)?.modelFavorites, {}, "a fresh state root presents an empty projection");

      b = await connectClient(server.origin, server.cookie);
      const bFrom = b.frames.length;
      b.send({ command: "overview/activate", projectId: server.projectId, chatId });
      const tailB = await b.waitFor(isShowChat, "second tab show-chat", bFrom);
      assert.deepEqual(tailB.modelFavorites, {}, "the second tab's tail carries the same empty projection");

      const aFrom = a.frames.length;
      a.send({ command: "chat/option-favorite", projectId: server.projectId, chatId, configId: "model", value: "m2", favorite: true });
      await a.waitFor(frame => isFavoritePatch(frame, chatId, { model: ["m2"] }), "the favorite echo", aFrom);
      await b.waitFor(frame => isFavoritePatch(frame, chatId, { model: ["m2"] }), "the second tab's favorite patch", bFrom);
      await a.sync();

      const echoesA = a.frames.slice(aFrom).filter(frame => isFavoritePatch(frame, chatId, { model: ["m2"] }));
      assert.equal(echoesA.length, 1, "the acting tab receives exactly one project-scoped favorites patch");
      const written = await server.document();
      assert.notEqual(written, null, "the durable write settled before the echo was observed");
      assert.deepEqual(JSON.parse(written!), {
        version: 1,
        records: [{ projectId: server.projectId, agents: { one: { model: ["m2"] } } }],
      });

      const echoesB = b.frames.filter(frame => isFavoritePatch(frame, chatId, { model: ["m2"] }));
      assert.equal(echoesB.length, 1, "the second tab of the same project is patched too");
      assert.deepEqual(
        [...a.frames, ...b.frames].filter(frame => frame.t === "model-favorites/effective"),
        [],
        "the internal project event never reaches a socket raw",
      );

      // Restart over the same state root through the composition root: a new
      // presentation already carries the persisted set for that agent.
      const persistedProjectId = server.projectId;
      await server.restart();
      assert.equal(server.projectId, persistedProjectId, "the project identity is stable across a restart");
      c = await connectClient(server.origin, server.cookie);
      await launchGranted(c, server, "one");
      assert.deepEqual(isShowChatTail(c.frames)?.modelFavorites, { model: ["m2"] }, "the restarted tail projects the persisted set");
      for (const frame of c.frames) assert.notEqual(frame.t, "model-favorites/effective", "no raw event after a restart either");

      // `favorite: false` removes the value and echoes the emptied map.
      const restartedChatId = String(isShowChatTail(c.frames)!.chatId);
      await promptOnce(c, server, restartedChatId, "establish again");
      await establishedOptions(c, restartedChatId);
      const unstarFrom = c.frames.length;
      c.send({ command: "chat/option-favorite", projectId: server.projectId, chatId: restartedChatId, configId: "model", value: "m2", favorite: false });
      await c.waitFor(frame => isFavoritePatch(frame, restartedChatId, {}), "cleared favorites echo", unstarFrom, 15_000);
      assert.deepEqual(JSON.parse((await server.document())!), { version: 1, records: [] }, "the removal is durable");
    } finally {
      a?.ws.terminate();
      b?.ws.terminate();
      c?.ws.terminate();
      await server.dispose();
    }
  });
});

describe("server favorite write failures (50-03, MODEL-05)", function () {
  this.timeout(180000);
  it("reports a failed durable write to the acting tab only and recovers on the next star", async function () {
    const faultPath = (stateDir: string): string => join(stateDir, "model-favorites.json");
    const server = await sessionServer({
      // A directory at the document path: reads fail, the atomic rename fails.
      prepare: async ({ stateDir }) => { await mkdir(faultPath(stateDir)); },
    });
    let a: WsClient | undefined;
    let b: WsClient | undefined;
    try {
      a = await connectClient(server.origin, server.cookie);
      const chatId = await launch(a, server, "one");
      await promptOnce(a, server, chatId, "establish");
      await establishedOptions(a, chatId);
      await a.sync();

      b = await connectClient(server.origin, server.cookie);
      const bFrom = b.frames.length;
      b.send({ command: "overview/activate", projectId: server.projectId, chatId });
      await b.waitFor(isShowChat, "second tab show-chat", bFrom);
      await b.sync();
      const bSettled = b.frames.length;

      const aFrom = a.frames.length;
      a.send({ command: "chat/option-favorite", projectId: server.projectId, chatId, configId: "model", value: "m2", favorite: true });
      const error = await a.waitFor(frame => isFavoriteFailure(frame, chatId), "favorite failure message", aFrom);
      assert.equal(favoriteFailureText(error), messageText("favorite.not-saved", { reason: "write-failed" }),
        "a read/rename I/O fault is a write failure");
      assert.equal((error.message as { severity?: string }).severity, "warning");
      assert.deepEqual((error.message as { scope?: unknown }).scope, { kind: "field", chatId, field: "option:model" });
      assert.ok(String((error.message as { key?: string }).key).startsWith(`favorite-not-saved:${chatId}:tab:`), "keyed for the acting tab");
      await a.sync();
      await b.sync();
      assert.equal(a.frames.slice(aFrom).filter(frame => isFavoriteFailure(frame, chatId)).length, 1, "exactly one failure message");
      assert.deepEqual(b.frames.slice(bSettled).filter(frame => isFavoriteFailure(frame, chatId)), [], "the failure never reaches another tab");
      assert.deepEqual(a.frames.slice(aFrom).filter(frame => frame.t === "model-favorites"), [], "no echo for a failed write");
      assert.deepEqual(b.frames.slice(bSettled).filter(frame => frame.t === "model-favorites"), [], "no patch for a failed write");
      assert.equal((await stat(faultPath(server.stateDir))).isDirectory(), true, "the faulting path is untouched");
      assert.equal(await server.document(), null, "no document was created");

      // The unchanged projection still rides a fresh presentation.
      const c = await connectClient(server.origin, server.cookie);
      const cFrom = c.frames.length;
      c.send({ command: "overview/activate", projectId: server.projectId, chatId });
      const tail = await c.waitFor(isShowChat, "tail after the failure", cFrom);
      assert.deepEqual(tail.modelFavorites, {}, "the failed write leaves the projection empty");

      // Remove the fault: the next star succeeds and persists.
      await rm(faultPath(server.stateDir), { recursive: true, force: true });
      const retryFrom = a.frames.length;
      a.send({ command: "chat/option-favorite", projectId: server.projectId, chatId, configId: "model", value: "m2", favorite: true });
      await a.waitFor(frame => isFavoritePatch(frame, chatId, { model: ["m2"] }), "recovered echo", retryFrom);
      assert.deepEqual(JSON.parse((await server.document())!), {
        version: 1,
        records: [{ projectId: server.projectId, agents: { one: { model: ["m2"] } } }],
      }, "the recovery star is durable");
    } finally {
      a?.ws.terminate();
      b?.ws.terminate();
      await server.dispose();
    }
  });
});

describe("server favorite authorization matrix (50-03, MODEL-06)", function () {
  this.timeout(180000);
  it("refuses every forged, stale, non-model, non-boolean, child-scoped and cross-project favorite with zero effects", async function () {
    this.timeout(240_000);
    const server = await sessionServer();
    let a: WsClient | undefined;
    let c: WsClient | undefined;
    let d: WsClient | undefined;
    let e: WsClient | undefined;
    let f: WsClient | undefined;
    try {
      // a: the acting tab, focused on a live agent-`one` chat with options.
      a = await connectClient(server.origin, server.cookie);
      const chatId = await launch(a, server, "one");
      await promptOnce(a, server, chatId, "establish");
      await establishedOptions(a, chatId);
      await a.sync();

      // c: another chat of the SAME project running a different agent.
      c = await connectClient(server.origin, server.cookie);
      const otherAgentChatId = await launch(c, server, "two");
      await promptOnce(c, server, otherAgentChatId, "establish");
      await establishedOptions(c, otherAgentChatId);
      await c.sync();

      // d: a tab bound to ANOTHER project.
      d = await connectClient(server.origin, server.cookie);
      const foreignProjectChatId = await launch(d, server, "two", server.otherProjectId);
      await promptOnce(d, server, foreignProjectChatId, "establish", server.otherProjectId);
      await d.sync();

      // e: a legacy `modes` chat — no favorite-able model picker.
      e = await connectClient(server.origin, server.cookie);
      const legacyChatId = await launch(e, server, "legacy");
      await promptOnce(e, server, legacyChatId, "establish");
      await e.sync();

      // f: a connection holding no chat view at all.
      f = await connectClient(server.origin, server.cookie);
      await f.sync();

      const aFrom = a.frames.length;
      const cFrom = c.frames.length;
      const dFrom = d.frames.length;
      const eFrom = e.frames.length;
      const fFrom = f.frames.length;
      assert.equal(await server.document(), null, "nothing is stored before the matrix runs");

      const star = (chatIdValue: string, extra: Record<string, unknown> = {}) => ({
        command: "chat/option-favorite",
        projectId: server.projectId,
        chatId: chatIdValue,
        configId: "model",
        value: "m2",
        favorite: true,
        ...extra,
      });
      // Every forgery originates from a focused `show-chat` tab unless stated.
      a.send(star(otherAgentChatId)); // foreign chat id
      a.send({ ...star(chatId), projectId: "00000000-0000-4000-8000-000000000000" }); // unknown project
      a.send(star(chatId, { value: "m9" })); // stale/unadvertised value
      a.send(star(chatId, { configId: "thought", value: "on" })); // non-Model category
      a.send(star(chatId, { favorite: "yes" })); // non-boolean state
      f.send(star(chatId)); // outside the chat view / foreign owning chat
      e.send(star(legacyChatId, { value: "m1" })); // legacy modes
      for (const client of [a, c, d, e, f]) await client.sync();

      assert.equal(await server.document(), null, "no refusal wrote the document");
      for (const [client, from, label] of [
        [a, aFrom, "acting tab"], [c, cFrom, "other agent"], [d, dFrom, "other project"],
        [e, eFrom, "legacy chat"], [f, fFrom, "no chat view"],
      ] as const) {
        const frames = client.frames.slice(from).filter(frame =>
          isFavoriteFailure(frame, chatId) || frame.t === "model-favorites");
        assert.deepEqual(frames, [], `${label}: a refusal emits no favorite message`);
      }

      // The same connection still performs a valid intent, which echoes only
      // inside this project and only to tabs of the same agent.
      const validFrom = a.frames.length;
      a.send(star(chatId));
      await a.waitFor(frame => isFavoritePatch(frame, chatId, { model: ["m2"] }), "valid star after refusals", validFrom);
      assert.deepEqual(JSON.parse((await server.document())!), {
        version: 1,
        records: [{ projectId: server.projectId, agents: { one: { model: ["m2"] } } }],
      });
      await c.sync();
      await d.sync();
      assert.deepEqual(
        c.frames.slice(cFrom).filter(frame => frame.t === "model-favorites"),
        [],
        "a different agent of the same project is never patched",
      );
      assert.deepEqual(
        d.frames.slice(dFrom).filter(frame => frame.t === "model-favorites"),
        [],
        "another project's tab receives no patch",
      );
      assert.deepEqual(isShowChatTail(d.frames)?.modelFavorites, {}, "another project's tail stays empty");
      assert.deepEqual(isShowChatTail(c.frames)?.modelFavorites, {}, "another agent's tail stays empty");

      // Unstar returns to the empty map; the per-agent keying held throughout.
      const clearFrom = a.frames.length;
      a.send({ ...star(chatId), favorite: false });
      await a.waitFor(frame => isFavoritePatch(frame, chatId, {}), "cleared after the matrix", clearFrom);
      assert.deepEqual(JSON.parse((await server.document())!), { version: 1, records: [] });
    } finally {
      a?.ws.terminate();
      c?.ws.terminate();
      d?.ws.terminate();
      e?.ws.terminate();
      f?.ws.terminate();
      await server.dispose();
    }
  });
});
