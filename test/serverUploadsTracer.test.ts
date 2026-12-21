// 55-01 (UP-01/UP-02/UP-03, AM-14): the real-server tracer. Real bytes picked
// in a browser reach a real ACP agent as an embedded resource block, chips are
// host-owned, ownership is the exact draft tuple, and the handle is released
// once the submission settles sent. Every spawned server/agent is disposed in
// finally; a failed setup disposes before rethrowing (AGENTS.md).
import assert from "node:assert/strict";
import { attachmentsOf, attachmentsFrame, startUploadServer, type UploadClient } from "./support/uploadServerHarness.js";

const BODY = "tracer bytes";
const BASE64_BODY = Buffer.from(BODY).toString("base64");
const ID_SHAPE = /^up-[0-9a-f]{8}-\d+$/;

const blocksLine = (lines: string[]): Array<Record<string, unknown>> | undefined => {
  const line = lines.find(candidate => candidate.startsWith("prompt-blocks "));
  if (line === undefined) return undefined;
  return JSON.parse(line.slice("prompt-blocks ".length)) as Array<Record<string, unknown>>;
};

const textLine = (lines: string[]): string | undefined =>
  lines.find(candidate => candidate.startsWith("prompt-text "))?.slice("prompt-text ".length);

describe("55-01 uploads tracer (real server, real agent)", () => {
  it("carries picker bytes to an embedded block, then releases the draft handle", async function () {
    this.timeout(120_000);
    const server = await startUploadServer();
    const clients: UploadClient[] = [];
    try {
      const client = await server.connect();
      clients.push(client);
      const { chatId } = await server.launch(client);
      const projectId = server.project.projectId;

      // Capabilities arrive from the agent's initialize; only then does the
      // host claim attachment support.
      const supported = await client.waitFor(
        frame => attachmentsFrame(chatId)(frame) && frame.supported === true,
        "attachment support",
        0,
        30_000,
      );
      assert.deepEqual(attachmentsOf(supported), [], "no chips before an attach");

      const attachFrom = client.frames.length;
      client.send({
        command: "chat/attach-client-file",
        projectId,
        chatId,
        bytesBase64: BASE64_BODY,
        name: "notes.txt",
        mimeType: "text/plain",
      });
      // 55-07: the host posts the pending chip first; wait for the accepted one.
      const chipFrame = await client.waitFor(
        frame => attachmentsFrame(chatId)(frame) && attachmentsOf(frame).length === 1 && attachmentsOf(frame)[0]!.pending === undefined,
        "one accepted chip",
        attachFrom,
      );
      const chips = attachmentsOf(chipFrame);
      assert.equal(chips.length, 1);
      const chip = chips[0]!;
      assert.deepEqual(Object.keys(chip).sort(), ["id", "name", "size"], "the chip carries id, name and size only");
      assert.match(String(chip.id), ID_SHAPE);
      assert.equal(chip.name, "notes.txt");
      assert.equal(chip.size, Buffer.byteLength(BODY));

      // Send the text plus the host-held handle.
      const sendFrom = client.frames.length;
      const markerFrom = (await server.markerLines()).length;
      client.send({
        command: "chat/send",
        projectId,
        chatId,
        text: "read this",
        attachmentIds: [chip.id],
        actionId: "tracer-send-1",
      });
      const accepted = await client.waitFor(
        frame => frame.t === "receipt" && frame.actionId === "tracer-send-1",
        "accepted receipt",
        sendFrom,
      );
      assert.equal(accepted.outcome, "accepted");
      const sent = await client.waitFor(
        frame => frame.t === "receipt" && frame.actionId === "tracer-send-1" && frame.outcome === "sent",
        "sent receipt",
        sendFrom,
      );
      assert.equal(sent.outcome, "sent");

      // The host confirms the composer is empty after the draft-to-submission
      // transfer.
      const cleared = await client.waitFor(
        frame => attachmentsFrame(chatId)(frame) && attachmentsOf(frame).length === 0,
        "host-confirmed empty chips",
        sendFrom,
      );
      assert.deepEqual(attachmentsOf(cleared), []);

      await server.waitForMarker(
        lines => lines.slice(markerFrom).includes("prompt-sent"),
        "prompt delivered",
      );
      const lines = await server.markerLines();
      const blocks = blocksLine(lines);
      assert.ok(blocks !== undefined, "the agent recorded its prompt blocks");
      assert.deepEqual(blocks.map(block => block.type), ["text", "resource"], "text block then embedded resource block");
      assert.equal(blocks[1]!.textLength, Buffer.byteLength(BODY));
      assert.equal(textLine(lines), "read this");

      // Release: the submission owner frees the bytes once sent.
      const runtime = server.runtime.server.projects.get(projectId)! as unknown as { bytes(): { size(): number } };
      assert.equal(runtime.bytes().size(), 0, "the byte store holds nothing after a sent submission");

      // A handle this tab does not own resolves to nothing and mutates nothing.
      const promptsBefore = (await server.markerLines()).filter(line => line.startsWith("prompt-blocks ")).length;
      const foreignFrom = client.frames.length;
      client.send({
        command: "chat/send",
        projectId,
        chatId,
        text: "stolen",
        attachmentIds: [`up-${String(chip.id).split("-")[1]}-9999`],
        actionId: "tracer-send-2",
      });
      const refused = await client.waitFor(
        frame => frame.t === "submission-refused" && frame.actionId === "tracer-send-2",
        "attachment refusal",
        foreignFrom,
      );
      assert.equal(refused.reason, "attachment-unavailable", "an unknown id of this runtime is unavailable");
      assert.deepEqual(
        client.frames.slice(foreignFrom).filter(frame => frame.t === "receipt"),
        [],
        "a foreign handle is refused before any receipt",
      );
      await new Promise(resolve => setTimeout(resolve, 250));
      const promptsAfter = (await server.markerLines()).filter(line => line.startsWith("prompt-blocks ")).length;
      assert.equal(promptsAfter, promptsBefore, "the agent received nothing for the refused send");

      // Nothing byte-shaped or path-shaped ever reached this connection.
      const received = JSON.stringify(client.frames);
      assert.equal(received.includes(BASE64_BODY), false, "no received frame carries the base64 body");
      assert.equal(received.includes(BODY), false, "no received frame carries the decoded text");
      assert.equal(received.includes(server.markerPath), false, "no received frame carries an upload temp path");
      assert.equal(received.includes("/notes.txt"), false, "no received frame carries a path-shaped attachment reference");
    } finally {
      for (const client of clients) client.ws.terminate();
      await server.dispose();
    }
  });
});
