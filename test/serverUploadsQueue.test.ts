// 55-05 (UP-06, AM-14): the shared FIFO owns accepted bytes. A send accepted
// while a turn runs is queued with its bytes, delivered later as the same
// embedded block and released only once sent; Remove, Clear and stop release
// exactly the dropped items with no tombstone, receipt or Failed-to-send row.
// Real server + real stdio agent; every child is disposed in finally.
import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import {
  attachText,
  attachmentsFrame,
  attachmentsOf,
  promptBlocks,
  storeOf,
  waitForAttachmentSupport,
  withUploadServer,
  type UploadClient,
  type UploadFrame,
} from "./support/uploadServerHarness.js";
import { delay } from "./support/ticks.js";
import { waitFor } from "./support/waitFor.js";

const BODY = "queued bytes";
const BASE64_BODY = Buffer.from(BODY).toString("base64");

const queuedFrame = (chatId: string) => (frame: UploadFrame): boolean =>
  frame.t === "queued-prompts" && frame.chatId === chatId;

const queuedItems = (frame: UploadFrame): Array<Record<string, unknown>> =>
  (frame.items as Array<Record<string, unknown>> | undefined) ?? [];

const receiptFrames = (client: UploadClient, actionId: string, from: number): UploadFrame[] =>
  client.frames.slice(from).filter(frame => frame.t === "receipt" && frame.actionId === actionId);

const failedRowsFrames = (client: UploadClient, from: number): UploadFrame[] =>
  client.frames
    .slice(from)
    .filter(frame => frame.t === "failed-work" && Array.isArray(frame.rows) && (frame.rows as unknown[]).length > 0);

/** Start a held turn so every later send is accepted into the FIFO. */
async function holdTurn(client: UploadClient, projectId: string, chatId: string): Promise<void> {
  const from = client.frames.length;
  client.send({ command: "chat/send", projectId, chatId, text: "hold one", actionId: "hold-1" });
  const accepted = await client.waitFor(
    frame => frame.t === "receipt" && frame.actionId === "hold-1",
    "held send accepted",
    from,
  );
  assert.equal(accepted.outcome, "accepted");
}

describe("55-05 queued byte ownership (real server, real agent)", () => {
  it("queues a send with its bytes, delivers the same block later and releases after sent", async function () {
    this.timeout(120_000);
    await withUploadServer({}, async server => {
      const client = await server.connect();
      const { chatId } = await server.launch(client);
      const projectId = server.project.projectId;
      await waitForAttachmentSupport(client, chatId);

      await holdTurn(client, projectId, chatId);
      await server.waitForMarker(lines => lines.includes("prompt-text hold one"), "held turn started");

      const attachedId = String((await attachText(client, { projectId, chatId, bytesBase64: BASE64_BODY })).id);

      const from = client.frames.length;
      client.send({
        command: "chat/send",
        projectId,
        chatId,
        text: "queued with file",
        attachmentIds: [attachedId],
        actionId: "queue-1",
      });
      const accepted = await client.waitFor(
        frame => frame.t === "receipt" && frame.actionId === "queue-1",
        "queued receipt",
        from,
      );
      assert.equal(accepted.outcome, "accepted");
      const queued = await client.waitFor(
        frame => queuedFrame(chatId)(frame) && queuedItems(frame).length === 1,
        "one queued row",
        from,
      );
      const item = queuedItems(queued)[0]!;
      assert.equal(item.attachments, 1, "the row carries the count only");
      assert.deepEqual(Object.keys(item).sort(), ["attachments", "id", "preview", "truncated"], "no handle, name or base64 on the wire");

      // The host confirms the composer is empty after the draft-to-submission transfer.
      await client.waitFor(
        frame => attachmentsFrame(chatId)(frame) && attachmentsOf(frame).length === 0,
        "host-confirmed empty chips",
        from,
      );

      const bytes = storeOf(server);
      assert.equal(bytes.size(), 1, "the queued submission owns the bytes");
      assert.equal(typeof bytes.ownerOf, "function", "the store exposes the owner tuple");
      assert.deepEqual(
        bytes.ownerOf(attachedId),
        { kind: "submission", chatId, actionId: "queue-1" },
        "the submission owner holds the bytes for the whole queue life",
      );

      // Releasing the held turn delivers the queued prompt as the same block.
      await writeFile(server.releasePath, "");
      await server.waitForMarker(lines => lines.includes("prompt-text queued with file"), "queued prompt delivered");
      await client.waitFor(
        frame => frame.t === "receipt" && frame.actionId === "queue-1" && frame.outcome === "sent",
        "sent receipt",
        from,
      );
      assert.equal(bytes.size(), 0, "a sent submission releases its bytes");

      const blocks = promptBlocks(await server.markerLines());
      const delivered = blocks[blocks.length - 1]!;
      assert.deepEqual(delivered.map(block => block.type), ["text", "resource"]);
      assert.equal(delivered[1]!.textLength, Buffer.byteLength(BODY));
      assert.equal(bytes.ownerOf(attachedId), undefined);
    });
  });

  it("Remove releases exactly the dropped item with no receipt, tombstone or failed row", async function () {
    this.timeout(120_000);
    await withUploadServer({}, async server => {
      const client = await server.connect();
      const { chatId } = await server.launch(client);
      const projectId = server.project.projectId;
      await waitForAttachmentSupport(client, chatId);
      await holdTurn(client, projectId, chatId);
      await server.waitForMarker(lines => lines.includes("prompt-text hold one"), "held turn started");
      const attachedId = String((await attachText(client, { projectId, chatId, bytesBase64: BASE64_BODY })).id);

      const queuedFrom = client.frames.length;
      client.send({
        command: "chat/send",
        projectId,
        chatId,
        text: "queued with file",
        attachmentIds: [attachedId],
        actionId: "queue-remove-1",
      });
      const queued = await client.waitFor(
        frame => queuedFrame(chatId)(frame) && queuedItems(frame).length === 1,
        "one queued row",
        queuedFrom,
        30_000,
      );
      const itemId = String(queuedItems(queued)[0]!.id);
      const bytes = storeOf(server);
      assert.equal(bytes.size(), 1, "the queued item owns its bytes");

      const from = client.frames.length;
      client.send({ command: "chat/queue-remove", projectId, chatId, id: itemId });
      await client.waitFor(
        frame => queuedFrame(chatId)(frame) && queuedItems(frame).length === 0 && frame.lastDelta === "removed",
        "removed queue row",
        from,
      );

      assert.equal(bytes.size(), 0, "Remove releases exactly the dropped item's bytes");
      assert.equal(bytes.ownerOf(attachedId), undefined);
      assert.deepEqual(
        receiptFrames(client, "queue-remove-1", from),
        [],
        "Remove writes no receipt",
      );
      assert.deepEqual(failedRowsFrames(client, from), [], "Remove writes no Failed-to-send row");

      // The agent never receives the removed text, even after the hold clears.
      await writeFile(server.releasePath, "");
      await server.waitForMarker(lines => lines.includes("prompt-held"), "held turn completed");
      assert.equal(
        (await server.markerLines()).some(line => line === "prompt-text queued with file"),
        false,
        "the agent never received the removed prompt",
      );
    });
  });

  it("Clear releases every dropped item with no failed row", async function () {
    this.timeout(120_000);
    await withUploadServer({}, async server => {
      const client = await server.connect();
      const { chatId } = await server.launch(client);
      const projectId = server.project.projectId;
      await waitForAttachmentSupport(client, chatId);
      await holdTurn(client, projectId, chatId);
      await server.waitForMarker(lines => lines.includes("prompt-text hold one"), "held turn started");
      const attachedId = String((await attachText(client, { projectId, chatId, bytesBase64: BASE64_BODY })).id);

      const queuedFrom = client.frames.length;
      client.send({
        command: "chat/send",
        projectId,
        chatId,
        text: "queued with file",
        attachmentIds: [attachedId],
        actionId: "queue-clear-1",
      });
      client.send({ command: "chat/send", projectId, chatId, text: "queued text only", actionId: "queue-clear-2" });
      await client.waitFor(
        frame => queuedFrame(chatId)(frame) && queuedItems(frame).length === 2,
        "two queued rows",
        queuedFrom,
      );
      const bytes = storeOf(server);
      assert.equal(bytes.size(), 1, "only the file-carrying item owns bytes");

      const from = client.frames.length;
      client.send({ command: "chat/queue-clear", projectId, chatId });
      await client.waitFor(
        frame => queuedFrame(chatId)(frame) && queuedItems(frame).length === 0 && frame.lastDelta === "cleared",
        "cleared queue",
        from,
      );

      assert.equal(bytes.size(), 0, "Clear releases every dropped item's bytes");
      assert.equal(bytes.ownerOf(attachedId), undefined);
      assert.deepEqual(receiptFrames(client, "queue-clear-1", from), [], "Clear writes no receipt");
      assert.deepEqual(failedRowsFrames(client, from), [], "Clear writes no Failed-to-send row");

      await writeFile(server.releasePath, "");
      await server.waitForMarker(lines => lines.includes("prompt-held"), "held turn completed");
      const lines = await server.markerLines();
      assert.equal(lines.includes("prompt-text queued with file"), false);
      assert.equal(lines.includes("prompt-text queued text only"), false);
    });
  });

  it("replaying a queued action id keeps one owner, one receipt identity and one prompt", async function () {
    this.timeout(120_000);
    await withUploadServer({}, async server => {
      const client = await server.connect();
      const { chatId } = await server.launch(client);
      const projectId = server.project.projectId;
      await waitForAttachmentSupport(client, chatId);
      await holdTurn(client, projectId, chatId);
      await server.waitForMarker(lines => lines.includes("prompt-text hold one"), "held turn started");
      const attachedId = String((await attachText(client, { projectId, chatId, bytesBase64: BASE64_BODY })).id);

      const queuedFrom = client.frames.length;
      client.send({
        command: "chat/send",
        projectId,
        chatId,
        text: "queued with file",
        attachmentIds: [attachedId],
        actionId: "queue-replay-1",
      });
      await client.waitFor(
        frame => queuedFrame(chatId)(frame) && queuedItems(frame).length === 1,
        "one queued row",
        queuedFrom,
      );
      const bytes = storeOf(server);
      assert.equal(bytes.size(), 1);

      // The retry carries the same action id and the same host-minted handle.
      const replayFrom = client.frames.length;
      client.send({
        command: "chat/send",
        projectId,
        chatId,
        text: "queued with file",
        attachmentIds: [attachedId],
        actionId: "queue-replay-1",
      });
      // The barrier proves the replay was handled before reading the window.
      await client.sync();
      assert.deepEqual(
        client.frames.slice(replayFrom).filter(frame => frame.t === "submission-refused"),
        [],
        "a replay is not refused for a handle the submission owner already holds",
      );
      assert.equal(bytes.size(), 1, "a replay transfers nothing");
      assert.deepEqual(
        bytes.ownerOf(attachedId),
        { kind: "submission", chatId, actionId: "queue-replay-1" },
        "exactly one owner holds the bytes",
      );
      assert.deepEqual(
        client.frames.slice(replayFrom).filter(frame => frame.t === "queued-prompts" && frame.chatId === chatId && frame.lastDelta === "enqueued"),
        [],
        "the replay adds no queue membership change",
      );

      await writeFile(server.releasePath, "");
      await server.waitForMarker(lines => lines.includes("prompt-text queued with file"), "queued prompt delivered");
      await client.waitFor(
        frame => frame.t === "receipt" && frame.actionId === "queue-replay-1" && frame.outcome === "sent",
        "sent receipt",
        queuedFrom,
      );
      assert.equal(bytes.size(), 0);
      const receipts = receiptFrames(client, "queue-replay-1", queuedFrom);
      assert.deepEqual(receipts.map(frame => frame.outcome), ["accepted", "sent"], "one receipt identity, settled once");
      assert.equal(
        (await server.markerLines()).filter(line => line === "prompt-text queued with file").length,
        1,
        "the agent receives the prompt exactly once",
      );
    });
  });

  it("a disconnect keeps queued bytes and the resumed context still delivers them", async function () {
    this.timeout(120_000);
    await withUploadServer({}, async server => {
      const first = await server.connect();
      const token = await server.bindFresh(first);
      const { chatId } = await server.launch(first);
      const projectId = server.project.projectId;
      await waitForAttachmentSupport(first, chatId);
      await holdTurn(first, projectId, chatId);
      await server.waitForMarker(lines => lines.includes("prompt-text hold one"), "held turn started");
      const attachedId = String((await attachText(first, { projectId, chatId, bytesBase64: BASE64_BODY })).id);
      const queuedFrom = first.frames.length;
      first.send({
        command: "chat/send",
        projectId,
        chatId,
        text: "queued with file",
        attachmentIds: [attachedId],
        actionId: "queue-disconnect-1",
      });
      await first.waitFor(
        frame => queuedFrame(chatId)(frame) && queuedItems(frame).length === 1,
        "one queued row",
        queuedFrom,
      );
      const bytes = storeOf(server);
      assert.equal(bytes.size(), 1);

      first.ws.terminate();
      await waitFor(
        () => server.runtime.server.projects.get(server.project.projectId)!.tabContexts().get(token)?.owner === undefined,
        "the first tab to disconnect",
        5_000,
      );
      assert.equal(bytes.size(), 1, "a disconnect releases no queued bytes");
      assert.deepEqual(bytes.ownerOf(attachedId), { kind: "submission", chatId, actionId: "queue-disconnect-1" });

      const resumed = await server.connect();
      await server.resumeWith(resumed, token);
      const presentFrom = resumed.frames.length;
      resumed.send({ command: "overview/activate", projectId, chatId });
      const queued = await resumed.waitFor(
        frame => queuedFrame(chatId)(frame) && queuedItems(frame).length === 1,
        "resumed queue row",
        presentFrom,
      );
      assert.equal(queuedItems(queued)[0]!.attachments, 1, "the resumed tab sees the same +1 file(s) fact");

      await writeFile(server.releasePath, "");
      await server.waitForMarker(lines => lines.includes("prompt-text queued with file"), "queued prompt delivered");
      await waitFor(() => bytes.size() === 0, "the sent settle releases the bytes once", 5_000);
      assert.equal(bytes.size(), 0, "the sent settle releases the bytes once");
    });
  });

  it("stopping the chat releases its queued item's bytes with no failed row and one clearance statement", async function () {
    this.timeout(120_000);
    await withUploadServer({}, async server => {
      const client = await server.connect();
      const { chatId } = await server.launch(client);
      const projectId = server.project.projectId;
      await waitForAttachmentSupport(client, chatId);
      await holdTurn(client, projectId, chatId);
      await server.waitForMarker(lines => lines.includes("prompt-text hold one"), "held turn started");
      const attachedId = String((await attachText(client, { projectId, chatId, bytesBase64: BASE64_BODY })).id);
      const queuedFrom = client.frames.length;
      client.send({
        command: "chat/send",
        projectId,
        chatId,
        text: "queued with file",
        attachmentIds: [attachedId],
        actionId: "queue-stop-1",
      });
      await client.waitFor(
        frame => queuedFrame(chatId)(frame) && queuedItems(frame).length === 1,
        "one queued row",
        queuedFrom,
      );
      const bytes = storeOf(server);
      assert.equal(bytes.size(), 1);

      const stopFrom = client.frames.length;
      client.send({ command: "overview/close-request", projectId, chatId });
      await client.waitFor(
        frame => frame.t === "stop/decision" || (frame.t === "stop/stopped" && frame.chatId === chatId),
        "stop decision or direct close",
        stopFrom,
      ).then(async frame => {
        if (frame.t === "stop/decision") {
          client.send({ command: "overview/close-confirm", projectId, chatId });
        }
      });
      const stopped = await client.waitFor(
        frame => frame.t === "stop/stopped" && frame.chatId === chatId,
        "stopped",
        stopFrom,
        30_000,
      );
      assert.equal(stopped.clearedQueued, 1, "the stop states the cleared count once");
      assert.equal(
        client.frames.slice(stopFrom).filter(frame => frame.t === "stop/stopped" && frame.chatId === chatId).length,
        1,
        "exactly one clearance statement",
      );
      assert.equal(bytes.size(), 0, "a stop releases the queued item's bytes");
      assert.equal(bytes.ownerOf(attachedId), undefined);
      assert.deepEqual(failedRowsFrames(client, stopFrom), [], "a stop writes no Failed-to-send row");
      assert.deepEqual(
        receiptFrames(client, "queue-stop-1", stopFrom),
        [],
        "a stop writes no receipt for the cleared queued item",
      );
    });
  });

  it("replaying an acknowledged send with attachments is inert and a changed id list stays a conflict", async function () {
    this.timeout(120_000);
    await withUploadServer({}, async server => {
      const client = await server.connect();
      const { chatId } = await server.launch(client);
      const projectId = server.project.projectId;
      await waitForAttachmentSupport(client, chatId);
      const attachedId = String((await attachText(client, { projectId, chatId, bytesBase64: BASE64_BODY })).id);
      const sentFrom = client.frames.length;
      client.send({
        command: "chat/send",
        projectId,
        chatId,
        text: "acked with file",
        attachmentIds: [attachedId],
        actionId: "acked-replay-1",
      });
      const sent = await client.waitFor(
        frame => frame.t === "receipt" && frame.actionId === "acked-replay-1" && frame.outcome === "sent",
        "sent receipt",
        sentFrom,
        20_000,
      );
      assert.equal(sent.outcome, "sent");
      client.send({ command: "receipt/ack", projectId, chatId, actionId: "acked-replay-1" });
      await client.sync();
      const promptsBefore = (await server.markerLines()).filter(line => line.startsWith("prompt-text ")).length;

      // The same acknowledged action with the same attachment ids replays inert.
      const replayFrom = client.frames.length;
      client.send({
        command: "chat/send",
        projectId,
        chatId,
        text: "acked with file",
        attachmentIds: [attachedId],
        actionId: "acked-replay-1",
      });
      await client.sync();
      assert.deepEqual(
        client.frames.slice(replayFrom).filter(frame =>
          frame.t === "submission-refused" || frame.t === "prompt-error" || frame.t === "receipt"),
        [],
        "a tombstoned replay with attachments is neither refused nor receipted",
      );
      assert.equal(
        (await server.markerLines()).filter(line => line.startsWith("prompt-text ")).length,
        promptsBefore,
        "the replay sends no second prompt",
      );

      // A changed attachment id list is a changed payload.
      client.send({
        command: "chat/send",
        projectId,
        chatId,
        text: "acked with file",
        actionId: "acked-replay-1",
      });
      const conflict = await client.waitFor(
        frame => frame.t === "submission-refused" && frame.actionId === "acked-replay-1",
        "changed attachment ids conflict",
        replayFrom,
      );
      assert.equal(conflict.reason, "action-conflict");
    });
  });
});
