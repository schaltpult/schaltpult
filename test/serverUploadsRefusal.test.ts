// 55-02 (UP-02, T-55-05): a real server with a real agent that advertises
// image support only. A text attachment cannot be represented for it, so the
// whole send is refused before acceptance: no receipt, no prompt at the
// agent, no lost chip and no lost bytes. Every spawned server/agent is
// disposed in finally (AGENTS.md).
import assert from "node:assert/strict";
import { attachmentsOf, attachmentsFrame, startUploadServer, type UploadClient } from "./support/uploadServerHarness.js";

const BODY = "refusal bytes";

const blocksOf = (lines: string[]): Array<Record<string, unknown>> | undefined => {
  const line = lines.find(candidate => candidate.startsWith("prompt-blocks "));
  return line === undefined ? undefined : JSON.parse(line.slice("prompt-blocks ".length)) as Array<Record<string, unknown>>;
};

describe("55-02 whole-send refusal (real server, real agent)", () => {
  it("refuses a text attachment for an image-only agent before acceptance", async function () {
    this.timeout(120_000);
    const server = await startUploadServer({ env: { UPLOAD_CAPS: "image" } });
    const clients: UploadClient[] = [];
    try {
      const client = await server.connect();
      clients.push(client);
      const { chatId } = await server.launch(client);
      const projectId = server.project.projectId;

      await client.waitFor(
        frame => attachmentsFrame(chatId)(frame) && frame.supported === true,
        "attachment support",
        0,
        30_000,
      );

      const attachFrom = client.frames.length;
      client.send({
        command: "chat/attach-client-file",
        projectId,
        chatId,
        bytesBase64: Buffer.from(BODY).toString("base64"),
        name: "notes.txt",
        mimeType: "text/plain",
      });
      const chipFrame = await client.waitFor(
        frame => attachmentsFrame(chatId)(frame) && attachmentsOf(frame).length === 1,
        "one chip",
        attachFrom,
      );
      const chip = attachmentsOf(chipFrame)[0]!;

      const markerFrom = (await server.markerLines()).length;
      const sendFrom = client.frames.length;
      client.send({
        command: "chat/send",
        projectId,
        chatId,
        text: "read this",
        attachmentIds: [chip.id],
        actionId: "refusal-send-1",
      });
      const refused = await client.waitFor(
        frame => frame.t === "submission-refused" && frame.actionId === "refusal-send-1",
        "whole-send refusal",
        sendFrom,
      );
      assert.equal(refused.reason, "attachment-unrepresentable");

      // The refusal is the one status-bearing frame: no receipt, no prompt error.
      const statusFrames = client.frames.slice(sendFrom)
        .filter(frame => frame.t === "receipt" || frame.t === "prompt-error" || frame.t === "submission-refused")
        .map(frame => `${String(frame.t)}:${String(frame.reason ?? frame.outcome ?? "")}`);
      assert.deepEqual(statusFrames, ["submission-refused:attachment-unrepresentable"]);

      // The chip is re-projected, not silently dropped.
      const refreshed = client.frames.slice(sendFrom).filter(attachmentsFrame(chatId));
      assert.ok(refreshed.length > 0, "the host re-projected chips after the refusal");
      assert.equal(attachmentsOf(refreshed[refreshed.length - 1]!).length, 1);

      // The bytes stay owned by this tab's draft.
      const runtime = server.runtime.server.projects.get(projectId)! as unknown as {
        bytes(): { size(): number };
      };
      assert.equal(runtime.bytes().size(), 1, "the draft still owns its bytes");

      // The agent received nothing at all.
      await new Promise(resolve => setTimeout(resolve, 250));
      const lines = await server.markerLines();
      assert.deepEqual(
        lines.slice(markerFrom).filter(line => line.startsWith("prompt-blocks ")),
        [],
        "no prompt reached the agent",
      );
    } finally {
      for (const client of clients) client.ws.terminate();
      await server.dispose();
    }
  });

  it("refuses a frame over the seam budget with one prompt-too-large notice", async function () {
    this.timeout(120_000);
    const server = await startUploadServer({ maxPromptFrameBytes: 400 });
    const clients: UploadClient[] = [];
    try {
      const client = await server.connect();
      clients.push(client);
      const { chatId } = await server.launch(client);
      const projectId = server.project.projectId;
      await client.waitFor(
        frame => attachmentsFrame(chatId)(frame) && frame.supported === true,
        "attachment support",
        0,
        30_000,
      );

      const from = client.frames.length;
      client.send({
        command: "chat/send",
        projectId,
        chatId,
        text: "a".repeat(2_000),
        actionId: "too-large-1",
      });
      const refused = await client.waitFor(
        frame => frame.t === "submission-refused" && frame.actionId === "too-large-1",
        "prompt-too-large refusal",
        from,
      );
      assert.equal(refused.reason, "prompt-too-large");

      const notices = client.frames.slice(from).filter(frame => frame.t === "notice" && frame.chatId === chatId);
      assert.equal(notices.length, 1, "one chat-scoped notice");
      assert.equal(notices[0]!.tone, "error");
      assert.match(String(notices[0]!.text), /^prompt failed: this prompt is too large to send /);
      assert.deepEqual(
        client.frames.slice(from).filter(frame => frame.t === "receipt"),
        [],
        "nothing was accepted",
      );
    } finally {
      for (const client of clients) client.ws.terminate();
      await server.dispose();
    }
  });

  it("refuses childId together with attachment ids", async function () {
    this.timeout(120_000);
    const server = await startUploadServer();
    const clients: UploadClient[] = [];
    try {
      const client = await server.connect();
      clients.push(client);
      const { chatId } = await server.launch(client);
      const projectId = server.project.projectId;
      await client.waitFor(
        frame => attachmentsFrame(chatId)(frame) && frame.supported === true,
        "attachment support",
        0,
        30_000,
      );
      const attachFrom = client.frames.length;
      client.send({
        command: "chat/attach-client-file",
        projectId,
        chatId,
        bytesBase64: Buffer.from(BODY).toString("base64"),
        name: "notes.txt",
        mimeType: "text/plain",
      });
      const chipFrame = await client.waitFor(
        frame => attachmentsFrame(chatId)(frame) && attachmentsOf(frame).length === 1,
        "one chip",
        attachFrom,
      );
      const chip = attachmentsOf(chipFrame)[0]!;

      const from = client.frames.length;
      client.send({
        command: "chat/send",
        projectId,
        chatId,
        text: "for the child",
        attachmentIds: [chip.id],
        childId: "child-1",
        actionId: "child-send-1",
      });
      const refused = await client.waitFor(
        frame => frame.t === "submission-refused" && frame.actionId === "child-send-1",
        "child refusal",
        from,
      );
      assert.equal(refused.reason, "attachment-unrepresentable");
      assert.deepEqual(client.frames.slice(from).filter(frame => frame.t === "receipt"), []);
    } finally {
      for (const client of clients) client.ws.terminate();
      await server.dispose();
    }
  });

  it("accepts an attachments-only send", async function () {
    this.timeout(120_000);
    const server = await startUploadServer();
    const clients: UploadClient[] = [];
    try {
      const client = await server.connect();
      clients.push(client);
      const { chatId } = await server.launch(client);
      const projectId = server.project.projectId;
      await client.waitFor(
        frame => attachmentsFrame(chatId)(frame) && frame.supported === true,
        "attachment support",
        0,
        30_000,
      );
      const attachFrom = client.frames.length;
      client.send({
        command: "chat/attach-client-file",
        projectId,
        chatId,
        bytesBase64: Buffer.from(BODY).toString("base64"),
        name: "notes.txt",
        mimeType: "text/plain",
      });
      const chipFrame = await client.waitFor(
        frame => attachmentsFrame(chatId)(frame) && attachmentsOf(frame).length === 1,
        "one chip",
        attachFrom,
      );
      const chip = attachmentsOf(chipFrame)[0]!;

      const markerFrom = (await server.markerLines()).length;
      const from = client.frames.length;
      client.send({
        command: "chat/send",
        projectId,
        chatId,
        text: "",
        attachmentIds: [chip.id],
        actionId: "attachments-only-1",
      });
      const sent = await client.waitFor(
        frame => frame.t === "receipt" && frame.actionId === "attachments-only-1" && frame.outcome === "sent",
        "sent receipt",
        from,
      );
      assert.equal(sent.outcome, "sent");
      await server.waitForMarker(
        lines => lines.slice(markerFrom).includes("prompt-sent"),
        "prompt delivered",
      );
      const blocks = blocksOf((await server.markerLines()).slice(markerFrom));
      assert.deepEqual(blocks?.map(block => block.type), ["text", "resource"]);
    } finally {
      for (const client of clients) client.ws.terminate();
      await server.dispose();
    }
  });
});
