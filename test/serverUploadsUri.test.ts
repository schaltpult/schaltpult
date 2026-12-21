// 55-04 (UP-04, T-55-11/12/13): a pasted file:// string is refused by the
// browser host with a bounded answer and ZERO filesystem effects. Spies wrap
// the CommonJS fs/fs-promises objects before startStandalone so the real server
// process uses the wrapped functions; a positive control proves they are live.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { startUploadServer, type UploadClient, type UploadFrame } from "./support/uploadServerHarness.js";
import { installFsSpy } from "./support/fsSpy.js";

// 8E: the command families moved into src/server/handlers/, so the "channel never
// does X" guards read the channel and every handler module together.
const CHANNEL_SOURCE = [
  "src/server/channel.ts",
  ...readdirSync(join(process.cwd(), "src/server/handlers"))
    .filter(name => name.endsWith(".ts"))
    .sort()
    .map(name => `src/server/handlers/${name}`),
].map(file => readFileSync(join(process.cwd(), file), "utf8")).join("\n");

const refusedFrame = (chatId: string, frames: readonly UploadFrame[], from: number): number =>
  frames.findIndex((frame, index) => index >= from && frame.t === "attachment-refused" && frame.chatId === chatId);

describe("55-04 URI-only paste refusal (real server, fs spies)", () => {
  it("answers one bounded refusal with zero filesystem calls touching the sentinel", async function () {
    this.timeout(120_000);
    const token = `uri-refusal-${Date.now()}-${Math.random().toString(16).slice(2)}`;
    const sentinel = `file:///srv/${token}/secret.png`;
    const spy = installFsSpy(token);
    spy.install();
    const server = await startUploadServer();
    const clients: UploadClient[] = [];
    try {
      const client = await server.connect();
      clients.push(client);
      const { chatId } = await server.launch(client);
      // The ready transition posts chat frames; keep it out of the window below.
      await server.waitForChatReady(chatId);
      // waitForChatReady polls host state; the attachment-support flip it
      // triggers can still be in flight to this client. Receive it first so
      // the "no chip frame" window below starts after it.
      await client.waitFor(
        candidate => candidate.t === "chat-attachments" && candidate.chatId === chatId && candidate.supported === true,
        "attachment support",
        0,
        30_000,
      );
      const projectId = server.project.projectId;

      const storeBefore = (server.runtime.server.projects.get(projectId)! as unknown as {
        bytes(): { size(): number; draftsOf(owner: unknown): unknown[] };
      }).bytes();
      const sizeBefore = storeBefore.size();
      const from = client.frames.length;
      client.send({ command: "chat/attach-paste-uri", projectId, chatId, uri: sentinel, fileName: "secret.png" });
      const frame = await client.waitFor(
        candidate => candidate.t === "attachment-refused" && candidate.chatId === chatId,
        "attachment-refused frame",
        from,
      );
      assert.deepEqual(Object.keys(frame).sort(), ["chatId", "reason", "t"]);
      assert.equal(frame.reason, "uri-only");
      assert.equal(typeof frame.chatId, "string");
      assert.ok(!JSON.stringify(frame).includes(token), "the sentinel never appears in a frame");

      // 4F: the same refusal is one composer field message on this tab.
      const message = await client.waitFor(
        candidate => candidate.t === "message/set"
          && (candidate.message as { code?: unknown } | undefined)?.code === "attachment.uri-only",
        "attachment.uri-only message",
        from,
      );
      assert.deepEqual(
        (message.message as { scope?: unknown }).scope,
        { kind: "field", chatId, field: "composer" },
      );

      const index = refusedFrame(chatId, client.frames, from);
      assert.ok(index >= 0);
      assert.equal(
        client.frames.slice(from).filter(candidate => candidate.t === "attachment-refused").length,
        1,
        "exactly one refusal",
      );
      assert.equal(
        client.frames.slice(from).filter(candidate => candidate.t === "chat-attachments" && candidate.chatId === chatId).length,
        0,
        "no chip frame",
      );
      assert.equal(storeBefore.size(), sizeBefore, "the byte store is unchanged");
      assert.deepEqual(spy.calls, [], "no fs call touching the sentinel");

      // Positive control: the spies are live and record a real call.
      const fs = require("node:fs") as { statSync(path: string): unknown };
      try { fs.statSync(sentinel.replace(/^file:\/\//, "")); } catch { /* nonexistent path is fine */ }
      assert.equal(spy.calls.length, 1, "fs spies observed the positive control");
    } finally {
      for (const client of clients) client.ws.terminate();
      await server.dispose();
      spy.restore();
    }
  });

  it("answers refused envelopes without echoing the uri, path or name", async function () {
    this.timeout(120_000);
    const token = `bad-envelope-${Date.now()}-${Math.random().toString(16).slice(2)}`;
    const sentinel = `file:///srv/${token}/leak.png`;
    const spy = installFsSpy(token);
    spy.install();
    const server = await startUploadServer();
    const clients: UploadClient[] = [];
    try {
      const client = await server.connect();
      clients.push(client);
      const { chatId } = await server.launch(client);
      const projectId = server.project.projectId;
      const refused: Array<Record<string, unknown>> = [];
      const badEnvelopes: Array<Record<string, unknown>> = [
        { command: "chat/attach-paste-uri", projectId, chatId, uri: `file://${"x".repeat(4_100)}` },
        { command: "chat/attach-paste-uri", projectId, chatId, uri: "https://example.com/x.png" },
        { command: "chat/attach-paste-uri", projectId, tabId: client.tabId, chatId, uri: sentinel, fsPath: sentinel },
        { command: "chat/attach-paste-uri", projectId, tabId: client.tabId, chatId, uri: sentinel, path: sentinel },
        { command: "chat/attach-paste-uri", projectId, tabId: client.tabId, chatId, uri: sentinel, handle: sentinel },
      ];
      for (const envelope of badEnvelopes) {
        const from = client.frames.length;
        client.send(envelope);
        const frame = await client.waitFor(
          candidate => candidate.t === "attachment-refused" && candidate.chatId === chatId,
          "refusal for malformed envelope",
          from,
        );
        assert.deepEqual(Object.keys(frame).sort(), ["chatId", "reason", "t"]);
        assert.equal(frame.reason, "uri-only");
        assert.ok(!JSON.stringify(frame).includes(token), "no sentinel in the answer");
        refused.push(frame);
      }
      assert.equal(refused.length, badEnvelopes.length);
      assert.deepEqual(spy.calls, []);
    } finally {
      for (const client of clients) client.ws.terminate();
      await server.dispose();
      spy.restore();
    }
  });
});
