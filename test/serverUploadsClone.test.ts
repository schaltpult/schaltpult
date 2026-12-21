// 55-07 (UP-05): real-server evidence that Duplicate never shares a
// consumable attachment handle. A clone gets its own host-minted id, its own
// draft owner and only the immutable host bytes; remove and send in one tab
// never consume the other. Every spawned server/agent is disposed in finally
// (AGENTS.md: never leak a child).
import assert from "node:assert/strict";
import {
  startUploadServer,
  type UploadClient,
  type UploadFrame,
} from "./support/uploadServerHarness.js";

const BODY = "clone bytes";
const BASE64_BODY = Buffer.from(BODY).toString("base64");
const SECOND_BODY = "second bytes";
const SECOND_BASE64 = Buffer.from(SECOND_BODY).toString("base64");
const ID_SHAPE = /^up-[0-9a-f]{8}-\d+$/;

type ByteStore = {
  ownerOf(id: string): { kind: string; tabId?: string; chatId?: string } | undefined;
  size(): number;
};

const attachmentFrame = (chatId: string) => (frame: UploadFrame): boolean =>
  frame.t === "chat-attachments" && frame.chatId === chatId;

const chipsOf = (frame: UploadFrame): Array<Record<string, unknown>> =>
  (frame.attachments as Array<Record<string, unknown>> | undefined) ?? [];

/** The connection's tab context token, as minted by the host's tab/resume. */
const tokenOf = (client: UploadClient): string => {
  const resumes = client.frames.filter(frame => frame.t === "tab/resume");
  const last = resumes.at(-1);
  assert.ok(last, "the connection was bound");
  return String(last.token);
};

const sendFramesOf = (client: UploadClient): UploadFrame[] =>
  client.frames.filter(frame => frame.t === "chat-attachments");

const blocksLines = (lines: string[]): Array<Array<Record<string, unknown>>> =>
  lines
    .filter(line => line.startsWith("prompt-blocks "))
    .map(line => JSON.parse(line.slice("prompt-blocks ".length)) as Array<Record<string, unknown>>);

const storeOf = (server: Awaited<ReturnType<typeof startUploadServer>>, projectId: string): ByteStore =>
  (server.runtime.server.projects.get(projectId) as unknown as { bytes(): ByteStore }).bytes();

const attachText = async (
  client: UploadClient,
  projectId: string,
  chatId: string,
  name = "notes.txt",
  body = BASE64_BODY,
): Promise<Record<string, unknown>> => {
  const from = client.frames.length;
  client.send({ command: "chat/attach-client-file", projectId, chatId, bytesBase64: body, name });
  const frame = await client.waitFor(
    frame => attachmentFrame(chatId)(frame) && chipsOf(frame).some(chip => chip.name === name),
    `one chip for ${name}`,
    from,
  );
  return chipsOf(frame).find(chip => chip.name === name)!;
};

const mintTicket = async (client: UploadClient, projectId: string): Promise<string> => {
  const from = client.frames.length;
  client.send({ command: "tab/duplicate", projectId });
  const minted = await client.waitFor(frame => frame.t === "tab/clone-ticket", "clone ticket", from);
  return String(minted.ticket);
};

/** The clone's presented chat plus its chip frame (the presentation tail). */
const cloneChat = async (client: UploadClient, ticket: string, chatId: string): Promise<Record<string, unknown>[]> => {
  const from = client.frames.length;
  client.send({ command: "tab/clone", ticket });
  await client.waitFor(frame => frame.t === "tab/cloned", "tab/cloned", from);
  await client.waitFor(frame => frame.t === "view" && frame.view === "show-chat" && frame.chatId === chatId, "clone show-chat", from);
  const attachments = await client.waitFor(attachmentFrame(chatId), "clone attachments", from);
  return chipsOf(attachments);
};

describe("55-07 duplicate clone (real server, real agent)", () => {
  it("gives the clone its own usable chip and keeps remove and send per tab", async function () {
    this.timeout(120_000);
    const server = await startUploadServer();
    const clients: UploadClient[] = [];
    try {
      const a = await server.connect();
      clients.push(a);
      const { chatId } = await server.launch(a);
      const projectId = server.project.projectId;
      const store = storeOf(server, projectId);

      await a.waitFor(frame => attachmentFrame(chatId)(frame) && frame.supported === true, "attachment support", 0, 30_000);
      const chipA = await attachText(a, projectId, chatId, "notes.txt", BASE64_BODY);
      const chipA2 = await attachText(a, projectId, chatId, "other.txt", SECOND_BASE64);
      assert.match(String(chipA.id), ID_SHAPE);
      const tokenA = tokenOf(a);

      const ticketFrameFrom = a.frames.length;
      const ticket = await mintTicket(a, projectId);
      const ticketFrame = a.frames.slice(ticketFrameFrom).find(frame => frame.t === "tab/clone-ticket")!;
      assert.equal(JSON.stringify(ticketFrame).includes(BASE64_BODY), false, "the ticket frame carries no base64");
      assert.equal(JSON.stringify(ticketFrame).includes(BODY), false, "the ticket frame carries no file text");

      const c = await server.connect();
      clients.push(c);
      const chipsC = await cloneChat(c, ticket, chatId);
      assert.deepEqual(chipsC.map(chip => chip.name), ["notes.txt", "other.txt"], "the clone presents one chip per accepted draft");
      const [chipC, chipC2] = chipsC as [Record<string, unknown>, Record<string, unknown>];
      for (const chip of chipsC) {
        assert.deepEqual(Object.keys(chip).sort(), ["id", "name", "size"], "each clone chip is ready: no state or pending key");
        assert.match(String(chip.id), ID_SHAPE);
        assert.equal(chip.size, chip.name === "notes.txt" ? Buffer.byteLength(BODY) : Buffer.byteLength(SECOND_BODY));
      }
      assert.notEqual(chipC.id, chipA.id, "the clone gets its own host-minted id");
      assert.notEqual(chipC2.id, chipA2.id, "every copied chip gets a distinct id");
      assert.notEqual(chipC.id, chipC2.id);

      const tokenC = tokenOf(c);
      assert.notEqual(tokenC, tokenA, "the clone holds its own tab context token");
      assert.deepEqual(store.ownerOf(String(chipA.id)), { kind: "draft", tabId: tokenA, chatId });
      assert.deepEqual(store.ownerOf(String(chipC.id)), { kind: "draft", tabId: tokenC, chatId });
      assert.equal(store.size(), 4, "each tab owns its own entries, sharing only the host bytes");

      // No byte, base64 text or foreign id reaches either tab's frames.
      for (const client of [a, c]) {
        const received = JSON.stringify(client.frames);
        assert.equal(received.includes(BASE64_BODY), false, "no frame carries the base64 body");
        assert.equal(received.includes(BODY), false, "no frame carries the file text");
      }
      assert.equal(JSON.stringify(c.frames).includes(String(chipA.id)), false, "the clone never learns the source's id");

      // C removes one of its chips: A's chips, entries and frames are untouched.
      const removeFrom = c.frames.length;
      c.send({ command: "chat/attach-remove", projectId, chatId, attachmentId: chipC2.id });
      const afterRemove = await c.waitFor(
        frame => attachmentFrame(chatId)(frame) && chipsOf(frame).length === 1,
        "clone chip removed",
        removeFrom,
      );
      assert.deepEqual(chipsOf(afterRemove).map(chip => chip.id), [chipC.id]);
      const aBefore = sendFramesOf(a).length;
      assert.equal(store.size(), 3, "removing the copy releases only the copy");
      assert.deepEqual(store.ownerOf(String(chipA2.id)), { kind: "draft", tabId: tokenA, chatId }, "the source keeps its entry");

      // A later positive sync frame proves A received nothing from that remove.
      await mintTicket(a, projectId);
      assert.equal(sendFramesOf(a).length, aBefore, "A receives no attachment frame for the clone's remove");

      // A sends its first chip; the clone's chip survives independently.
      const markerFrom = (await server.markerLines()).length;
      const sendAFrom = a.frames.length;
      a.send({ command: "chat/send", projectId, chatId, text: "from a", attachmentIds: [chipA.id], actionId: "clone-send-a" });
      await a.waitFor(
        frame => frame.t === "receipt" && frame.actionId === "clone-send-a" && frame.outcome === "sent",
        "A's sent receipt",
        sendAFrom,
      );
      await a.waitFor(
        frame => attachmentFrame(chatId)(frame) && chipsOf(frame).length === 1,
        "A's chip cleared",
        sendAFrom,
      );
      assert.equal(store.size(), 2, "A's send releases only A's sent chip");
      assert.deepEqual(store.ownerOf(String(chipC.id)), { kind: "draft", tabId: tokenC, chatId }, "A's send never consumes C's copy");

      // C sends its own id; the agent receives a second, separate block.
      const sendCFrom = c.frames.length;
      c.send({ command: "chat/send", projectId, chatId, text: "from c", attachmentIds: [chipC.id], actionId: "clone-send-c" });
      await c.waitFor(
        frame => frame.t === "receipt" && frame.actionId === "clone-send-c" && frame.outcome === "sent",
        "C's sent receipt",
        sendCFrom,
      );
      assert.equal(store.size(), 1, "only A's unsent chip remains");
      assert.deepEqual(store.ownerOf(String(chipA2.id)), { kind: "draft", tabId: tokenA, chatId });

      // A's last chip still sends on its own.
      const sendA2From = a.frames.length;
      a.send({ command: "chat/send", projectId, chatId, text: "from a again", attachmentIds: [chipA2.id], actionId: "clone-send-a2" });
      await a.waitFor(
        frame => frame.t === "receipt" && frame.actionId === "clone-send-a2" && frame.outcome === "sent",
        "A's second sent receipt",
        sendA2From,
      );
      await server.waitForMarker(
        lines => lines.slice(markerFrom).filter(line => line.startsWith("prompt-blocks ")).length >= 3,
        "every prompt delivered",
      );
      const lines = await server.markerLines();
      const delivered = blocksLines(lines.slice(markerFrom));
      assert.equal(delivered.length, 3, "three separate prompts reached the agent");
      const lengths = delivered.map(blocks => {
        assert.deepEqual(blocks.map(block => block.type), ["text", "resource"], "each send embeds its own resource block");
        return blocks[1]!.textLength;
      });
      assert.deepEqual(lengths, [Buffer.byteLength(BODY), Buffer.byteLength(BODY), Buffer.byteLength(SECOND_BODY)]);
      assert.equal(store.size(), 0, "the byte store is empty after every chip is sent");
    } finally {
      for (const client of clients) client.ws.terminate();
      await server.dispose();
    }
  });
});

type Gate = { readonly release: () => void; readonly wait: () => Promise<void> };

/** 55-07: one host read held open until the test releases it. */
const makeGate = (): Gate => {
  let open!: () => void;
  const held = new Promise<void>(resolve => { open = resolve; });
  return { release: () => open(), wait: () => held };
};

const pendingChipOf = async (
  client: UploadClient,
  chatId: string,
  from: number,
  label = "pending chip",
): Promise<{ frame: UploadFrame; chip: Record<string, unknown> }> => {
  const frame = await client.waitFor(
    frame => attachmentFrame(chatId)(frame) && chipsOf(frame).some(chip => chip.pending === true),
    label,
    from,
  );
  return { frame, chip: chipsOf(frame).find(chip => chip.pending === true)! };
};

const chipFrameWhere = (
  client: UploadClient,
  chatId: string,
  predicate: (chip: Record<string, unknown>) => boolean,
  label: string,
  from: number,
): Promise<UploadFrame> => client.waitFor(
  frame => attachmentFrame(chatId)(frame) && chipsOf(frame).some(predicate),
  label,
  from,
);

describe("55-07 pending-copy matrix (real server, real agent)", () => {
  it("holds a copy pending, refuses its send whole, readies every linked copy by host push and links a copy of a copy", async function () {
    this.timeout(120_000);
    const gate = makeGate();
    const server = await startUploadServer({ uploadYield: gate.wait });
    const clients: UploadClient[] = [];
    try {
      const a = await server.connect();
      clients.push(a);
      const { chatId } = await server.launch(a);
      const projectId = server.project.projectId;
      const store = storeOf(server, projectId);
      await a.waitFor(frame => attachmentFrame(chatId)(frame) && frame.supported === true, "attachment support", 0, 30_000);

      // A's upload is still being read: the chip is pending, never usable.
      const attachFrom = a.frames.length;
      a.send({ command: "chat/attach-client-file", projectId, chatId, bytesBase64: BASE64_BODY, name: "notes.txt" });
      const { chip: chipPending } = await pendingChipOf(a, chatId, attachFrom, "A's pending chip");
      assert.deepEqual(Object.keys(chipPending).sort(), ["id", "name", "pending", "size"]);
      assert.equal(chipPending.name, "notes.txt");
      assert.equal(chipPending.size, Buffer.byteLength(BODY));
      const tokenA = tokenOf(a);
      assert.deepEqual(store.ownerOf(String(chipPending.id)), { kind: "draft", tabId: tokenA, chatId });

      // A duplicate taken while reading: C's copy is pending on that copy.
      const ticket = await mintTicket(a, projectId);
      const c = await server.connect();
      clients.push(c);
      const chipsC = await cloneChat(c, ticket, chatId);
      assert.equal(chipsC.length, 1);
      const chipC = chipsC[0]!;
      assert.deepEqual(Object.keys(chipC).sort(), ["id", "name", "reason", "size", "state"]);
      assert.equal(chipC.state, "pending");
      assert.equal(chipC.reason, "copy");
      assert.notEqual(chipC.id, chipPending.id);
      assert.equal(chipC.name, "notes.txt");
      assert.equal(chipC.size, Buffer.byteLength(BODY));
      const tokenC = tokenOf(c);
      assert.deepEqual(store.ownerOf(String(chipC.id)), { kind: "draft", tabId: tokenC, chatId });

      // A second Duplicate of the pending copy links to the same root.
      const ticket2 = await mintTicket(c, projectId);
      const d = await server.connect();
      clients.push(d);
      const chipsD = await cloneChat(d, ticket2, chatId);
      assert.equal(chipsD.length, 1);
      const chipD = chipsD[0]!;
      assert.deepEqual([chipD.state, chipD.reason], ["pending", "copy"]);
      assert.equal(new Set([chipPending.id, chipC.id, chipD.id]).size, 3, "every copy holds its own id");
      assert.equal(store.size(), 3, "the root and both copies are distinct entries");

      // A used ticket on a foreign connection clones nothing.
      const e = await server.connect();
      clients.push(e);
      const foreignFrom = e.frames.length;
      e.send({ command: "tab/clone", ticket: ticket2 });
      const refused = await e.waitFor(frame => frame.t === "tab/clone-refused", "used ticket refusal", foreignFrom);
      assert.equal(refused.reason, "used");
      assert.equal(store.size(), 3, "a refused clone creates no entry");
      assert.deepEqual(e.frames.filter(frame => attachmentFrame(chatId)(frame)), [], "the foreign connection sees no chip frame");

      // A send naming the pending copy is refused whole: no receipt, no prompt,
      // the text and the chip stay exactly as they were.
      const markerBefore = (await server.markerLines()).filter(line => line.startsWith("prompt-blocks ")).length;
      const sendFrom = d.frames.length;
      d.send({ command: "chat/send", projectId, chatId, text: "too early", attachmentIds: [chipD.id], actionId: "pending-send-1" });
      const refusedSend = await d.waitFor(
        frame => frame.t === "submission-refused" && frame.actionId === "pending-send-1",
        "pending send refusal",
        sendFrom,
      );
      assert.equal(refusedSend.reason, "attachment-unavailable");
      const afterRefusal = await chipFrameWhere(d, chatId, chip => chip.id === chipD.id, "chip after refusal", sendFrom);
      assert.deepEqual([chipsOf(afterRefusal)[0]!.state, chipsOf(afterRefusal)[0]!.reason], ["pending", "copy"], "the chip is intact");
      assert.deepEqual(d.frames.slice(sendFrom).filter(frame => frame.t === "receipt" && frame.actionId === "pending-send-1"), []);
      assert.deepEqual(d.frames.slice(sendFrom).filter(frame => frame.t === "prompt-error"), [], "the text was never dropped");
      assert.deepEqual(store.ownerOf(String(chipD.id)), { kind: "draft", tabId: tokenOf(d), chatId }, "the refused send consumed nothing");

      // The host completes the read: every linked copy becomes ready with no
      // command of its own.
      const readyFrom = { a: a.frames.length, c: c.frames.length, d: d.frames.length };
      gate.release();
      const readyA = await chipFrameWhere(a, chatId, chip => chip.id === chipPending.id && chip.pending === undefined, "A ready", readyFrom.a);
      assert.equal(chipsOf(readyA)[0]!.name, "notes.txt");
      const readyC = await chipFrameWhere(c, chatId, chip => chip.id === chipC.id && chip.state === undefined, "C ready", readyFrom.c);
      assert.deepEqual(Object.keys(chipsOf(readyC)[0]!).sort(), ["id", "name", "size"], "a ready copy carries no state keys");
      await chipFrameWhere(d, chatId, chip => chip.id === chipD.id && chip.state === undefined, "D ready", readyFrom.d);
      assert.equal(store.size(), 3, "completion keeps every distinct entry");

      assert.equal((await server.markerLines()).filter(line => line.startsWith("prompt-blocks ")).length, markerBefore, "no prompt was sent while pending");

      // Both tabs can now send their own copy.
      const sendCountFrom = (await server.markerLines()).length;
      for (const [client, chip, actionId] of [[c, chipC, "pending-send-c"], [d, chipD, "pending-send-d"]] as const) {
        const from = client.frames.length;
        client.send({ command: "chat/send", projectId, chatId, text: String(actionId), attachmentIds: [chip.id], actionId });
        await client.waitFor(
          frame => frame.t === "receipt" && frame.actionId === actionId && frame.outcome === "sent",
          `${actionId} sent`,
          from,
        );
      }
      await server.waitForMarker(
        lines => lines.slice(sendCountFrom).filter(line => line.startsWith("prompt-blocks ")).length >= 2,
        "both ready copies delivered",
      );
      const delivered = blocksLines((await server.markerLines()).slice(sendCountFrom));
      assert.deepEqual(delivered.map(blocks => blocks.map(block => block.type)), [["text", "resource"], ["text", "resource"]]);
      assert.equal(store.size(), 1, "only A's untouched root remains");
      assert.deepEqual(store.ownerOf(String(chipPending.id)), { kind: "draft", tabId: tokenA, chatId });
    } finally {
      for (const client of clients) client.ws.terminate();
      await server.dispose();
    }
  });

  it("makes every linked copy unavailable when the source's bytes are rejected", async function () {
    this.timeout(120_000);
    const gate = makeGate();
    const server = await startUploadServer({ uploadYield: gate.wait });
    const clients: UploadClient[] = [];
    try {
      const a = await server.connect();
      clients.push(a);
      const { chatId } = await server.launch(a);
      const projectId = server.project.projectId;
      const store = storeOf(server, projectId);
      await a.waitFor(frame => attachmentFrame(chatId)(frame) && frame.supported === true, "attachment support", 0, 30_000);

      const attachFrom = a.frames.length;
      const songBytes = Buffer.from("not audio at all").toString("base64");
      a.send({ command: "chat/attach-client-file", projectId, chatId, bytesBase64: songBytes, name: "song.mp3" });
      const { chip: chipPending } = await pendingChipOf(a, chatId, attachFrom);
      const ticket = await mintTicket(a, projectId);
      const c = await server.connect();
      clients.push(c);
      const chipC = (await cloneChat(c, ticket, chatId))[0]!;
      assert.equal(chipC.state, "pending");

      const aReadyFrom = a.frames.length;
      const cReadyFrom = c.frames.length;
      gate.release();

      const rejected = await a.waitFor(
        frame => frame.t === "message/set"
          && (frame.message as { code?: unknown } | undefined)?.code === "attachment.not-added",
        "A's rejection message",
        aReadyFrom,
      );
      assert.deepEqual(
        [(rejected.message as { text?: string }).text],
        ["File not attached: The file contents do not match an audio file."],
      );
      assert.equal(
        ((a.frames.filter(attachmentFrame(chatId)).at(-1)?.notices) as unknown[] | undefined)?.length ?? 0,
        0,
        "the chip frame carries no display notices",
      );

      const unavailableFrame = await chipFrameWhere(c, chatId, chip => chip.id === chipC.id, "C unavailable", cReadyFrom);
      const unavailable = chipsOf(unavailableFrame)[0]!;
      assert.deepEqual([unavailable.state, unavailable.reason, unavailable.name, unavailable.size], ["unavailable", "snapshot", "song.mp3", chipPending.size]);
      assert.equal(store.size(), 1, "only the unavailable copy remains");
      const cToken = tokenOf(c);
      assert.deepEqual(store.ownerOf(String(chipC.id)), { kind: "draft", tabId: cToken, chatId });

      // The unavailable copy can be removed.
      const removeFrom = c.frames.length;
      c.send({ command: "chat/attach-remove", projectId, chatId, attachmentId: chipC.id });
      await c.waitFor(frame => attachmentFrame(chatId)(frame) && chipsOf(frame).length === 0, "unavailable copy removed", removeFrom);
      assert.equal(store.size(), 0);
    } finally {
      for (const client of clients) client.ws.terminate();
      await server.dispose();
    }
  });

  it("makes every linked copy unavailable when the source removes its reading chip", async function () {
    this.timeout(120_000);
    const gate = makeGate();
    const server = await startUploadServer({ uploadYield: gate.wait });
    const clients: UploadClient[] = [];
    try {
      const a = await server.connect();
      clients.push(a);
      const { chatId } = await server.launch(a);
      const projectId = server.project.projectId;
      const store = storeOf(server, projectId);
      await a.waitFor(frame => attachmentFrame(chatId)(frame) && frame.supported === true, "attachment support", 0, 30_000);

      const attachFrom = a.frames.length;
      a.send({ command: "chat/attach-client-file", projectId, chatId, bytesBase64: BASE64_BODY, name: "notes.txt" });
      const { chip: chipPending } = await pendingChipOf(a, chatId, attachFrom);
      const ticket = await mintTicket(a, projectId);
      const c = await server.connect();
      clients.push(c);
      const chipC = (await cloneChat(c, ticket, chatId))[0]!;

      const cFrom = c.frames.length;
      a.send({ command: "chat/attach-remove", projectId, chatId, attachmentId: chipPending.id });
      await a.waitFor(frame => attachmentFrame(chatId)(frame) && chipsOf(frame).length === 0, "A removed the reading chip", attachFrom);
      const unavailableFrame = await chipFrameWhere(c, chatId, chip => chip.id === chipC.id, "C unavailable after removal", cFrom);
      assert.deepEqual([chipsOf(unavailableFrame)[0]!.state, chipsOf(unavailableFrame)[0]!.reason], ["unavailable", "snapshot"]);
      assert.equal(store.size(), 1);

      // Releasing the held read must not resurrect the removed root: a later
      // positive sync frame proves no new chip frame followed.
      gate.release();
      const cBefore = c.frames.length;
      await mintTicket(c, projectId);
      assert.equal(store.size(), 1);
      assert.deepEqual(c.frames.slice(cBefore).filter(frame => attachmentFrame(chatId)(frame)), []);
      assert.equal(chipsOf(c.frames.filter(frame => attachmentFrame(chatId)(frame)).at(-1)!)[0]!.state, "unavailable");
    } finally {
      for (const client of clients) client.ws.terminate();
      await server.dispose();
    }
  });

  it("clones a display-only placeholder when the source lost the attachment before the consume", async function () {
    this.timeout(120_000);
    const gate = makeGate();
    const server = await startUploadServer({ uploadYield: gate.wait });
    const clients: UploadClient[] = [];
    try {
      const a = await server.connect();
      clients.push(a);
      const { chatId } = await server.launch(a);
      const projectId = server.project.projectId;
      const store = storeOf(server, projectId);
      await a.waitFor(frame => attachmentFrame(chatId)(frame) && frame.supported === true, "attachment support", 0, 30_000);

      const attachFrom = a.frames.length;
      a.send({ command: "chat/attach-client-file", projectId, chatId, bytesBase64: BASE64_BODY, name: "notes.txt" });
      const { chip: chipPending } = await pendingChipOf(a, chatId, attachFrom);
      const ticket = await mintTicket(a, projectId);
      a.send({ command: "chat/attach-remove", projectId, chatId, attachmentId: chipPending.id });
      await a.waitFor(frame => attachmentFrame(chatId)(frame) && chipsOf(frame).length === 0, "source lost its chip", attachFrom);

      const c = await server.connect();
      clients.push(c);
      const chipsC = await cloneChat(c, ticket, chatId);
      assert.equal(chipsC.length, 1, "the payload facts still describe the lost attachment");
      const placeholder = chipsC[0]!;
      assert.deepEqual(Object.keys(placeholder).sort(), ["id", "name", "reason", "size", "state"]);
      assert.deepEqual([placeholder.state, placeholder.reason, placeholder.name, placeholder.size], ["unavailable", "snapshot", "notes.txt", Buffer.byteLength(BODY)]);
      const cToken = tokenOf(c);
      assert.deepEqual(store.ownerOf(String(placeholder.id)), { kind: "draft", tabId: cToken, chatId }, "the placeholder belongs to the clone's own draft");
      assert.equal(store.size(), 1, "the placeholder holds no bytes and no link");

      const sendFrom = c.frames.length;
      c.send({ command: "chat/send", projectId, chatId, text: "gone", attachmentIds: [placeholder.id], actionId: "placeholder-send" });
      const refused = await c.waitFor(frame => frame.t === "submission-refused" && frame.actionId === "placeholder-send", "placeholder refusal", sendFrom);
      assert.equal(refused.reason, "attachment-unavailable");

      gate.release();
      assert.equal((await server.markerLines()).filter(line => line.startsWith("prompt-blocks ")).length, 0, "the agent never received anything for it");
      assert.equal(store.size(), 1);
    } finally {
      for (const client of clients) client.ws.terminate();
      await server.dispose();
    }
  });

  it("clones nothing when the chat retired between mint and consume", async function () {
    this.timeout(120_000);
    const server = await startUploadServer();
    const clients: UploadClient[] = [];
    try {
      const a = await server.connect();
      clients.push(a);
      const { chatId } = await server.launch(a);
      const projectId = server.project.projectId;
      const store = storeOf(server, projectId);
      await a.waitFor(frame => attachmentFrame(chatId)(frame) && frame.supported === true, "attachment support", 0, 30_000);
      const chip = await attachText(a, projectId, chatId);
      const ticket = await mintTicket(a, projectId);

      // Nothing is at risk here, so the stop needs no decision card: stop then
      // confirm-retire, and wait for the retirement frame.
      a.send({ command: "chat/stop", projectId, chatId });
      a.send({ command: "chat/close-stop", projectId, chatId });
      await a.waitFor(frame => frame.t === "stop/stopped", "chat stopped");
      const sizeAfterRetire = store.size();

      const c = await server.connect();
      clients.push(c);
      const from = c.frames.length;
      c.send({ command: "tab/clone", ticket });
      await c.waitFor(frame => frame.t === "tab/cloned", "clone bound", from);
      const welcome = await c.waitFor(frame => frame.t === "view" && frame.view === "welcome", "launcher", from);
      assert.equal(welcome.view, "welcome");
      assert.deepEqual(c.frames.slice(from).filter(frame => attachmentFrame(chatId)(frame)), [], "no attachment frame for a retired chat");
      assert.equal(store.size(), sizeAfterRetire, "the clone created no entry");
      assert.notEqual(store.ownerOf(String(chip.id)), undefined, "the source's own entry still exists under its retirement owner");
    } finally {
      for (const client of clients) client.ws.terminate();
      await server.dispose();
    }
  });
});
