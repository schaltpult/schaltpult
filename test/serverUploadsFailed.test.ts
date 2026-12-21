// 55-06 (UP-06, AM-14): a failed or uncertain submission keeps its bytes. The
// chat-owned failed row owns the handles; Recover commits the acting tab's
// complete destination (text and usable chips) before the row is consumed, and
// the same embedded block can be resent. Real server + real stdio agent; every
// child is disposed in finally (AGENTS.md: never leak a child).
import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { attachmentsOf, attachmentsFrame, startUploadServer, type UploadClient, type UploadFrame } from "./support/uploadServerHarness.js";
import type { ProjectRuntime } from "../src/server/projectTypes.js";

const BODY = "failed bytes";
const BASE64_BODY = Buffer.from(BODY).toString("base64");
// The shipped agent refuses any prompt starting with "refuse", so the
// refuse-once trigger must be a text it will later answer.
const REFUSED_TEXT = "reject once";

type ByteOwner = { kind: string; tabId?: string; chatId?: string; actionId?: string; recordId?: string };
type ByteStore = { size(): number; ownerOf(id: string): ByteOwner | undefined };

type Server = Awaited<ReturnType<typeof startUploadServer>>;

const failedRows = (frame: UploadFrame): Array<Record<string, unknown>> =>
  (frame.rows as Array<Record<string, unknown>> | undefined) ?? [];

const byteStore = (server: Server): ByteStore =>
  (server.runtime.server.projects.get(server.project.projectId)! as unknown as { bytes(): ByteStore }).bytes();

const runtimeOf = (server: Server): ProjectRuntime =>
  server.runtime.server.projects.get(server.project.projectId)!;

/** Drive the one stop transaction: request, then confirm if a decision is asked. */
async function stopChat(client: UploadClient, projectId: string, chatId: string): Promise<void> {
  const from = client.frames.length;
  client.send({ command: "chat/stop", projectId, chatId });
  const first = await client.waitFor(
    frame => (frame.t === "stop/decision" || frame.t === "stop/stopped") && frame.chatId === chatId,
    "stop request",
    from,
  );
  if (first.t === "stop/decision") {
    const confirmFrom = client.frames.length;
    client.send({ command: "chat/close-stop", projectId, chatId });
    await client.waitFor(frame => frame.t === "stop/stopped" && frame.chatId === chatId, "stop confirmed", confirmFrom);
  }
}

/** Present an existing chat on this connection (a second tab's view). */
async function presentChat(client: UploadClient, projectId: string, chatId: string): Promise<void> {
  const from = client.frames.length;
  client.send({ command: "overview/activate", projectId, chatId });
  await client.waitFor(frame => frame.t === "view" && frame.view === "show-chat" && frame.chatId === chatId, "presented chat", from);
}

const stoppedRecordFor = (server: Server, tabId: string, chatId: string): string | undefined =>
  runtimeOf(server).stoppedChats.stoppedWork(tabId).find(summary => summary.chatId === chatId)?.recordId;

/** Attach one host-held text file and return its opaque id. */
async function attachFile(client: UploadClient, chatId: string, projectId: string, name = "notes.txt", expected = 1): Promise<string> {
  const from = client.frames.length;
  client.send({
    command: "chat/attach-client-file",
    projectId,
    chatId,
    bytesBase64: BASE64_BODY,
    name,
    mimeType: "text/plain",
  });
  const frame = await client.waitFor(
    candidate => attachmentsFrame(chatId)(candidate) && attachmentsOf(candidate).length === expected,
    `${expected} attachment chip(s)`,
    from,
    30_000,
  );
  const attached = attachmentsOf(frame);
  return String(attached[attached.length - 1]!.id);
}

/** Refuse one attachment send and return the failed row it produced. */
async function failOneAttachmentSend(
  server: Server,
  client: UploadClient,
  chatId: string,
  projectId: string,
  actionId: string,
  text = REFUSED_TEXT,
  name = "notes.txt",
  expectedChips = 1,
): Promise<{ id: string; row: Record<string, unknown> }> {
  const id = await attachFile(client, chatId, projectId, name, expectedChips);
  const from = client.frames.length;
  client.send({ command: "chat/send", projectId, chatId, text, attachmentIds: [id], actionId });
  await client.waitFor(
    frame => frame.t === "receipt" && frame.actionId === actionId && frame.outcome === "accepted",
    "accepted receipt",
    from,
  );
  const settled = await client.waitFor(
    frame => frame.t === "receipt" && frame.actionId === actionId && frame.outcome === "failed",
    "settled failed receipt",
    from,
  );
  assert.equal(settled.failedWork, true, "a failed attachment send is failed work, not rejected work");
  const failed = await client.waitFor(
    frame => frame.t === "failed-work" && frame.chatId === chatId && failedRows(frame).length === 1,
    "one failed row",
    from,
  );
  return { id, row: failedRows(failed)[0]! };
}

describe("55-06 failed attachment sends keep their bytes (real server, real agent)", () => {
  it("moves a refused attachment send to the chat-owned failed owner and back into the draft on Recover", async function () {
    this.timeout(120_000);
    const server = await startUploadServer({ env: { UPLOAD_REFUSE_ONCE: REFUSED_TEXT } });
    const client = await server.connect();
    try {
      const token = await server.bindFresh(client);
      const { chatId } = await server.launch(client);
      const projectId = server.project.projectId;
      await client.waitFor(
        frame => attachmentsFrame(chatId)(frame) && frame.supported === true,
        "attachment support",
        0,
        30_000,
      );

      const { id, row } = await failOneAttachmentSend(server, client, chatId, projectId, "failed-bytes-1");
      const bytes = byteStore(server);

      // The row carries the descriptor only; the owner tuple never reaches the wire.
      const descriptors = row.attachments as Array<Record<string, unknown>>;
      assert.equal(descriptors.length, 1);
      assert.equal(descriptors[0]!.id, id);
      assert.equal(descriptors[0]!.name, "notes.txt");
      assert.equal(descriptors[0]!.kind, "file");
      assert.equal(typeof descriptors[0]!.size, "number");
      assert.deepEqual(
        Object.keys(descriptors[0]!).sort(),
        ["id", "kind", "name", "size"],
        "the descriptor carries no bytes, base64 or owner tuple",
      );
      assert.deepEqual(bytes.ownerOf(id), { kind: "failed", chatId, actionId: "failed-bytes-1" });
      assert.equal(bytes.size(), 1, "the failed row keeps the only copy of the bytes");

      // Recover into this tab's empty draft: chips and text land, then the row goes.
      const recoverFrom = client.frames.length;
      const itemId = String(row.itemId);
      client.send({ command: "failed/recover", projectId, chatId, itemId, recoveryId: "r1" });
      const outcome = await client.waitFor(frame => frame.t === "failed-work-outcome", "recovery outcome", recoverFrom);
      assert.equal(outcome.kind, "recovered");
      assert.equal(outcome.destination, "draft");
      assert.equal(outcome.resolution, "direct");
      assert.equal(outcome.text, REFUSED_TEXT);
      assert.equal(outcome.itemId, itemId);

      const chips = await client.waitFor(
        frame => attachmentsFrame(chatId)(frame) && attachmentsOf(frame).length === 1,
        "recovered chip",
        recoverFrom,
      );
      assert.equal(attachmentsOf(chips)[0]!.id, id, "the same handle is the tab's usable chip");
      assert.deepEqual(bytes.ownerOf(id), { kind: "draft", tabId: token, chatId });
      assert.equal(bytes.size(), 1, "recovery moves the bytes, it never copies them");
      await client.waitFor(
        frame => frame.t === "failed-work" && frame.chatId === chatId && frame.live === true && failedRows(frame).length === 0,
        "row consumed",
        recoverFrom,
      );

      // A repeat of the same (tabId, recoveryId) is the same answer and moves nothing.
      const repeatFrom = client.frames.length;
      client.send({ command: "failed/recover", projectId, chatId, itemId, recoveryId: "r1" });
      const repeated = await client.waitFor(frame => frame.t === "failed-work-outcome", "repeated outcome", repeatFrom);
      assert.deepEqual(repeated, outcome, "a repeated recovery id replays its outcome");
      assert.equal(bytes.size(), 1);

      // A connection that never owned that recovery id gets no item.
      const other = await server.connect();
      try {
        await server.bindFresh(other);
        const otherFrom = other.frames.length;
        other.send({ command: "failed/recover", projectId, chatId, itemId, recoveryId: "r1" });
        const foreign = await other.waitFor(frame => frame.t === "failed-work-outcome", "foreign outcome", otherFrom);
        assert.equal(foreign.kind, "unknown");
        assert.equal(bytes.size(), 1, "a foreign tab's id moves nothing");
      } finally {
        other.ws.terminate();
      }

      // Resending the recovered draft delivers the same embedded block.
      const resendFrom = client.frames.length;
      client.send({ command: "chat/send", projectId, chatId, text: REFUSED_TEXT, attachmentIds: [id], actionId: "failed-bytes-2" });
      await client.waitFor(
        frame => frame.t === "receipt" && frame.actionId === "failed-bytes-2" && frame.outcome === "sent",
        "resent receipt",
        resendFrom,
      );
      assert.equal(bytes.size(), 0, "a sent submission releases the recovered bytes");
      assert.equal(bytes.ownerOf(id), undefined);
      const blocks = (await server.markerLines())
        .filter(line => line.startsWith("prompt-blocks "))
        .map(line => JSON.parse(line.slice("prompt-blocks ".length)) as Array<Record<string, unknown>>);
      const delivered = blocks[blocks.length - 1]!;
      assert.deepEqual(delivered.map(block => block.type), ["text", "resource"]);
      assert.equal(delivered[1]!.textLength, Buffer.byteLength(BODY), "the same embedded block is delivered");

      // No received frame ever carried the file text or its base64.
      const wire = JSON.stringify(client.frames);
      assert.equal(wire.includes(BASE64_BODY), false, "no base64 on the wire");
      assert.equal(wire.includes(BODY), false, "no byte text on the wire");
    } finally {
      client.ws.terminate();
      await server.dispose();
    }
  });
});


describe("55-06 release points for failed bytes (real server, real agent)", () => {
  it("Discard releases exactly the failed item's bytes", async function () {
    this.timeout(120_000);
    const server = await startUploadServer();
    const client = await server.connect();
    try {
      const token = await server.bindFresh(client);
      const { chatId } = await server.launch(client);
      const projectId = server.project.projectId;
      await client.waitFor(
        frame => attachmentsFrame(chatId)(frame) && frame.supported === true,
        "attachment support",
        0,
        30_000,
      );
      const { id, row } = await failOneAttachmentSend(server, client, chatId, projectId, "discard-1", "refuse a");
      const bytes = byteStore(server);
      assert.deepEqual(bytes.ownerOf(id), { kind: "failed", chatId, actionId: "discard-1" });
      assert.equal(bytes.size(), 1);

      const from = client.frames.length;
      client.send({ command: "failed/discard", projectId, chatId, itemId: String(row.itemId), recoveryId: "d1" });
      const outcome = await client.waitFor(frame => frame.t === "failed-work-outcome", "discard outcome", from);
      assert.equal(outcome.kind, "discarded");
      assert.equal(bytes.size(), 0, "the only release is the explicit discard");
      assert.equal(bytes.ownerOf(id), undefined);
      assert.deepEqual(runtimeOf(server).failedWorkRows(chatId), [], "the row is gone");
      assert.deepEqual(bytes.ownerOf(id), undefined);
      // Nothing was silently sent: the refused text never reached the agent twice.
      assert.equal(
        (await server.markerLines()).filter(line => line === "prompt-text refuse a").length,
        1,
      );
      void token;
    } finally {
      client.ws.terminate();
      await server.dispose();
    }
  });

  it("a non-empty destination conflicts, then Append keeps both chips and Replace releases the old ones", async function () {
    this.timeout(120_000);
    const server = await startUploadServer();
    const client = await server.connect();
    try {
      await server.bindFresh(client);
      const { chatId } = await server.launch(client);
      const projectId = server.project.projectId;
      await client.waitFor(
        frame => attachmentsFrame(chatId)(frame) && frame.supported === true,
        "attachment support",
        0,
        30_000,
      );
      const bytes = byteStore(server);

      const first = await failOneAttachmentSend(server, client, chatId, projectId, "matrix-1", "refuse a", "one.txt");
      // A typed destination without a resolution refuses and moves nothing.
      client.send({ command: "chat/draft", projectId, chatId, text: "mine" });
      const conflictFrom = client.frames.length;
      client.send({ command: "failed/recover", projectId, chatId, itemId: String(first.row.itemId), recoveryId: "m1" });
      const conflict = await client.waitFor(frame => frame.t === "failed-work-outcome", "destination conflict", conflictFrom);
      assert.equal(conflict.kind, "conflict");
      assert.equal(conflict.destination, "draft");
      assert.equal(bytes.size(), 1, "a conflict moves nothing");
      assert.equal(bytes.ownerOf(first.id)!.kind, "failed");

      // Empty the destination and recover directly: the chip becomes usable.
      client.send({ command: "chat/draft", projectId, chatId, text: "" });
      const directFrom = client.frames.length;
      client.send({ command: "failed/recover", projectId, chatId, itemId: String(first.row.itemId), recoveryId: "m2" });
      const direct = await client.waitFor(frame => frame.t === "failed-work-outcome", "direct recovery", directFrom);
      assert.equal(direct.kind, "recovered");
      assert.equal(bytes.ownerOf(first.id)!.kind, "draft");

      const second = await failOneAttachmentSend(server, client, chatId, projectId, "matrix-2", "refuse b", "two.txt", 2);
      assert.equal(bytes.size(), 2, "the draft and the new failed row each own one chip");
      const conflict2From = client.frames.length;
      client.send({ command: "failed/recover", projectId, chatId, itemId: String(second.row.itemId), recoveryId: "m3" });
      const conflict2 = await client.waitFor(frame => frame.t === "failed-work-outcome", "append conflict", conflict2From);
      assert.equal(conflict2.kind, "conflict");
      const appendFrom = client.frames.length;
      client.send({
        command: "failed/recover",
        projectId,
        chatId,
        itemId: String(second.row.itemId),
        recoveryId: "m4",
        resolution: "append",
        expectedRevision: conflict2.destinationRevision,
      });
      const appended = await client.waitFor(frame => frame.t === "failed-work-outcome", "append outcome", appendFrom);
      assert.equal(appended.kind, "recovered");
      assert.equal(appended.resolution, "append");
      assert.equal(bytes.size(), 2, "append keeps both chips");
      assert.equal(bytes.ownerOf(first.id)!.kind, "draft");
      assert.equal(bytes.ownerOf(second.id)!.kind, "draft");

      const third = await failOneAttachmentSend(server, client, chatId, projectId, "matrix-3", "refuse c", "three.txt", 3);
      assert.equal(bytes.size(), 3);
      const conflict3From = client.frames.length;
      client.send({ command: "failed/recover", projectId, chatId, itemId: String(third.row.itemId), recoveryId: "m5" });
      const conflict3 = await client.waitFor(frame => frame.t === "failed-work-outcome", "replace conflict", conflict3From);
      assert.equal(conflict3.kind, "conflict");
      const replaceFrom = client.frames.length;
      client.send({
        command: "failed/recover",
        projectId,
        chatId,
        itemId: String(third.row.itemId),
        recoveryId: "m6",
        resolution: "replace",
        expectedRevision: conflict3.destinationRevision,
      });
      const replaced = await client.waitFor(frame => frame.t === "failed-work-outcome", "replace outcome", replaceFrom);
      assert.equal(replaced.kind, "recovered");
      assert.equal(replaced.resolution, "replace");
      assert.equal(bytes.ownerOf(third.id)!.kind, "draft");
      assert.equal(bytes.ownerOf(first.id), undefined, "Replace releases the destination's previous chips");
      assert.equal(bytes.ownerOf(second.id), undefined);
      assert.equal(bytes.size(), 1, "only the replacement chip remains");
    } finally {
      client.ws.terminate();
      await server.dispose();
    }
  });

  it("a failed item survives the submitter disconnecting and a chat stop, refuses a byte recovery and releases on Discard", async function () {
    this.timeout(120_000);
    const server = await startUploadServer();
    const a = await server.connect();
    let b: UploadClient | undefined;
    try {
      const token = await server.bindFresh(a);
      const { chatId } = await server.launch(a);
      const projectId = server.project.projectId;
      await a.waitFor(
        frame => attachmentsFrame(chatId)(frame) && frame.supported === true,
        "attachment support",
        0,
        30_000,
      );
      const { id, row } = await failOneAttachmentSend(server, a, chatId, projectId, "survive-1", "refuse s");
      const bytes = byteStore(server);
      const itemId = String(row.itemId);

      a.ws.terminate();
      await new Promise(resolve => setTimeout(resolve, 250));
      assert.equal(bytes.size(), 1, "a disconnect releases no failed bytes");
      assert.deepEqual(bytes.ownerOf(id), { kind: "failed", chatId, actionId: "survive-1" });

      b = await server.connect();
      await server.resumeWith(b, token);
      await presentChat(b, projectId, chatId);
      const listed = await b.waitFor(
        frame => frame.t === "failed-work" && frame.chatId === chatId && failedRows(frame).length === 1,
        "row survives the resume",
        b.frames.length - 5,
      );
      assert.equal(failedRows(listed)[0]!.itemId, itemId);

      await stopChat(b, projectId, chatId);
      assert.equal(bytes.size(), 1, "a chat stop releases no failed bytes");
      assert.deepEqual(bytes.ownerOf(id), { kind: "failed", chatId, actionId: "survive-1" });
      assert.equal(runtimeOf(server).failedWorkRows(chatId).length, 1, "the row is still listed on the stopped surface");

      const recoverFrom = b.frames.length;
      b.send({ command: "failed/recover", projectId, chatId, itemId, recoveryId: "stopped-1" });
      const refused = await b.waitFor(frame => frame.t === "failed-work-outcome", "stopped recovery outcome", recoverFrom);
      assert.equal(refused.kind, "failed");
      assert.equal(refused.reason, "bytes-unavailable");
      assert.equal(bytes.size(), 1, "a refused recovery moves nothing");
      assert.deepEqual(bytes.ownerOf(id), { kind: "failed", chatId, actionId: "survive-1" });
      assert.equal(runtimeOf(server).failedWorkRows(chatId).length, 1, "the row stays in Failed to send");

      const discardFrom = b.frames.length;
      b.send({ command: "failed/discard", projectId, chatId, itemId, recoveryId: "stopped-2" });
      const discarded = await b.waitFor(frame => frame.t === "failed-work-outcome", "stopped discard", discardFrom);
      assert.equal(discarded.kind, "discarded");
      assert.equal(bytes.size(), 0, "the explicit discard is the release point");
      assert.equal(bytes.ownerOf(id), undefined);
      assert.deepEqual(runtimeOf(server).failedWorkRows(chatId), []);
    } finally {
      a.ws.terminate();
      b?.ws.terminate();
      await server.dispose();
    }
  });
});

describe("55-06 stop retention of draft bytes (real server, real agent)", () => {
  it("refuses a stopped recovery that would replace a retained record still holding bytes", async function () {
    this.timeout(120_000);
    const server = await startUploadServer();
    const client = await server.connect();
    try {
      const token = await server.bindFresh(client);
      const { chatId } = await server.launch(client);
      const projectId = server.project.projectId;
      await client.waitFor(
        frame => attachmentsFrame(chatId)(frame) && frame.supported === true,
        "attachment support",
        0,
        30_000,
      );
      const sendFrom = client.frames.length;
      client.send({ command: "chat/send", projectId, chatId, text: "refuse t", attachmentIds: [], actionId: "text-only-1" });
      const failed = await client.waitFor(
        frame => frame.t === "failed-work" && frame.chatId === chatId && failedRows(frame).length === 1,
        "one failed row",
        sendFrom,
      );
      const itemId = String(failedRows(failed)[0]!.itemId);
      const chip = await attachFile(client, chatId, projectId, "kept.txt");
      await stopChat(client, projectId, chatId);
      const bytes = byteStore(server);
      const record = stoppedRecordFor(server, token, chatId)!;

      const from = client.frames.length;
      client.send({ command: "failed/recover", projectId, chatId, itemId, recoveryId: "kept-1" });
      const outcome = await client.waitFor(frame => frame.t === "failed-work-outcome", "recovery outcome", from);
      assert.equal(outcome.kind, "failed");
      assert.equal(outcome.reason, "bytes-unavailable");
      assert.deepEqual(bytes.ownerOf(chip), { kind: "retained", tabId: token, recordId: record });
      assert.equal(stoppedRecordFor(server, token, chatId), record, "the record that owns the bytes survives");
      assert.equal(runtimeOf(server).failedWorkRows(chatId).length, 1, "the failed row stays");
    } finally {
      client.ws.terminate();
      await server.dispose();
    }
  });

  it("retains a disconnected tab's draft and bytes when another tab stops the chat", async function () {
    this.timeout(120_000);
    const server = await startUploadServer();
    const a = await server.connect();
    let b: UploadClient | undefined;
    let resumed: UploadClient | undefined;
    try {
      await server.bindFresh(a);
      const { chatId } = await server.launch(a);
      const projectId = server.project.projectId;
      b = await server.connect();
      const tokenB = await server.bindFresh(b);
      await presentChat(b, projectId, chatId);
      await b.waitFor(
        frame => attachmentsFrame(chatId)(frame) && frame.supported === true,
        "B attachment support",
        0,
        30_000,
      );
      b.send({ command: "chat/draft", projectId, chatId, text: "away draft" });
      const chip = await attachFile(b, chatId, projectId, "away.txt");
      b.ws.terminate();
      const contexts = runtimeOf(server).tabContexts();
      for (let attempt = 0; contexts.get(tokenB)?.owner !== undefined && attempt < 200; attempt++) {
        await new Promise(resolve => setTimeout(resolve, 25));
      }
      assert.equal(contexts.get(tokenB)?.owner, undefined, "B is disconnected");

      await stopChat(a, projectId, chatId);
      const bytes = byteStore(server);
      const record = stoppedRecordFor(server, tokenB, chatId);
      assert.ok(record !== undefined, "B's work was retained at stop time");
      assert.deepEqual(bytes.ownerOf(chip), { kind: "retained", tabId: tokenB, recordId: record });
      const retained = runtimeOf(server).stoppedChats.stoppedRecord(tokenB, record)!.draft;
      assert.equal(retained.kind === "present" ? retained.text : undefined, "away draft");

      resumed = await server.connect();
      await server.resumeWith(resumed, tokenB);
      const stopped = await resumed.waitFor(frame => frame.t === "stop/stopped" && frame.chatId === chatId, "resumed stop surface");
      assert.equal(stopped.recordId, record);
    } finally {
      a.ws.terminate();
      b?.ws.terminate();
      resumed?.ws.terminate();
      await server.dispose();
    }
  });

  it("retains each tab's own draft bytes, refuses a byte recovery and releases only its own record on Discard", async function () {
    this.timeout(120_000);
    const server = await startUploadServer();
    const a = await server.connect();
    let b: UploadClient | undefined;
    try {
      const tokenA = await server.bindFresh(a);
      const { chatId } = await server.launch(a);
      const projectId = server.project.projectId;
      await a.waitFor(
        frame => attachmentsFrame(chatId)(frame) && frame.supported === true,
        "attachment support",
        0,
        30_000,
      );
      const chipA = await attachFile(a, chatId, projectId, "a.txt");
      a.send({ command: "chat/draft", projectId, chatId, text: "keep me" });

      b = await server.connect();
      const tokenB = await server.bindFresh(b);
      await presentChat(b, projectId, chatId);
      await b.waitFor(
        frame => attachmentsFrame(chatId)(frame) && frame.supported === true,
        "B attachment support",
        0,
        30_000,
      );
      const chipB = await attachFile(b, chatId, projectId, "b.txt");
      const bytes = byteStore(server);
      assert.equal(bytes.size(), 2);

      await stopChat(a, projectId, chatId);
      await b.waitFor(frame => frame.t === "stop/ended" && frame.chatId === chatId, "B saw the stop");

      const recordA = stoppedRecordFor(server, tokenA, chatId);
      const recordB = stoppedRecordFor(server, tokenB, chatId);
      assert.ok(recordA !== undefined && recordB !== undefined, "each tab retained its own record");
      assert.notEqual(recordA, recordB);
      assert.deepEqual(bytes.ownerOf(chipA), { kind: "retained", tabId: tokenA, recordId: recordA });
      assert.deepEqual(bytes.ownerOf(chipB), { kind: "retained", tabId: tokenB, recordId: recordB });
      assert.equal(bytes.size(), 2, "a stop releases no draft bytes");
      assert.equal(runtimeOf(server).application()!.registry.get(chatId), undefined, "no surviving chat");

      // 55 CR-01: a record that still holds bytes is never recovered as
      // text-only — that would bind its attachments to an unreachable
      // `:stopped` owner with no projection, send or removal path.
      const recoverFrom = a.frames.length;
      a.send({ command: "stop/recover", projectId, recordId: recordA });
      const refused = await a.waitFor(frame => frame.t === "stop/bytes-unavailable", "stop recovery refused", recoverFrom);
      assert.equal(refused.recordId, recordA, "the refusal names the record the caller asked for");
      assert.deepEqual(bytes.ownerOf(chipA), { kind: "retained", tabId: tokenA, recordId: recordA });
      assert.equal(bytes.size(), 2, "a refused recovery moves and releases nothing");

      const discardAFrom = a.frames.length;
      a.send({ command: "stop/discard", projectId, recordId: recordA });
      await a.waitFor(frame => frame.t === "stop/discarded", "A discarded", discardAFrom);
      assert.equal(bytes.ownerOf(chipA), undefined, "discard releases exactly that record's bytes");
      assert.deepEqual(bytes.ownerOf(chipB), { kind: "retained", tabId: tokenB, recordId: recordB });
      assert.equal(bytes.size(), 1);

      const discardFrom = b.frames.length;
      b.send({ command: "stop/discard", projectId, recordId: recordB });
      await b.waitFor(frame => frame.t === "stop/discarded", "stop discarded", discardFrom);
      assert.equal(bytes.ownerOf(chipB), undefined, "discard releases that record's bytes");
      assert.equal(bytes.size(), 0);
    } finally {
      a.ws.terminate();
      b?.ws.terminate();
      await server.dispose();
    }
  });

  it("retains a chip-only draft and refuses its recovery instead of taking the no-work path", async function () {
    this.timeout(120_000);
    const server = await startUploadServer();
    const client = await server.connect();
    try {
      const token = await server.bindFresh(client);
      const { chatId } = await server.launch(client);
      const projectId = server.project.projectId;
      await client.waitFor(
        frame => attachmentsFrame(chatId)(frame) && frame.supported === true,
        "attachment support",
        0,
        30_000,
      );
      const chip = await attachFile(client, chatId, projectId, "only.txt");

      await stopChat(client, projectId, chatId);
      const bytes = byteStore(server);
      const record = stoppedRecordFor(server, token, chatId);
      assert.ok(record !== undefined);
      assert.deepEqual(bytes.ownerOf(chip), { kind: "retained", tabId: token, recordId: record });

      const from = client.frames.length;
      client.send({ command: "stop/recover", projectId, recordId: record });
      const outcome = await client.waitFor(frame => frame.t === "stop/bytes-unavailable", "stop recovery refused", from);
      assert.equal(outcome.recordId, record);
      assert.deepEqual(bytes.ownerOf(chip), { kind: "retained", tabId: token, recordId: record });
      assert.equal(bytes.size(), 1, "a refused recovery keeps the bytes retained");

      const discardFrom = client.frames.length;
      client.send({ command: "stop/discard", projectId, recordId: record });
      await client.waitFor(frame => frame.t === "stop/discarded", "stopped record discarded", discardFrom);
      assert.equal(bytes.ownerOf(chip), undefined);
      assert.equal(bytes.size(), 0, "the explicit discard is the release point");
    } finally {
      client.ws.terminate();
      await server.dispose();
    }
  });

  it("still recovers a text-only stopped record, so the refusal is scoped to byte holders", async function () {
    this.timeout(120_000);
    const server = await startUploadServer();
    const client = await server.connect();
    try {
      const token = await server.bindFresh(client);
      const { chatId } = await server.launch(client);
      const projectId = server.project.projectId;
      client.send({ command: "chat/draft", projectId, chatId, text: "text only" });

      await stopChat(client, projectId, chatId);
      const record = stoppedRecordFor(server, token, chatId);
      assert.ok(record !== undefined);
      assert.equal(byteStore(server).size(), 0, "this record holds no bytes");

      const from = client.frames.length;
      client.send({ command: "stop/recover", projectId, recordId: record });
      const recovered = await client.waitFor(frame => frame.t === "stop/recovered", "text-only recovery", from);
      assert.equal(recovered.text, "text only");
      assert.equal(recovered.recordId, record);
    } finally {
      client.ws.terminate();
      await server.dispose();
    }
  });
});
