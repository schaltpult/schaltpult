// 55-09 (UP-05): accepted drafts are navigation- and refresh-safe. A real
// server re-projects the same host-owned chips after a disconnect and resume,
// after a chat switch, and never leaks them to another tab or another chat.
// Every spawned server/agent is disposed in finally (AGENTS.md).
import assert from "node:assert/strict";
import { attachNotes, storeOf, attachmentsOf, attachmentsFrame, startUploadServer, type UploadClient } from "./support/uploadServerHarness.js";
import { delay } from "./support/ticks.js";

const BODY = "reconnect bytes";
const BASE64_BODY = Buffer.from(BODY).toString("base64");
const ID_SHAPE = /^up-[0-9a-f]{8}-\d+$/;


const attach = (client: UploadClient, projectId: string, chatId: string): Promise<string> =>
  attachNotes(client, projectId, chatId, BASE64_BODY);

/** Start a second chat through the real service (consent already granted). */
async function startSecondChat(server: Awaited<ReturnType<typeof startUploadServer>>): Promise<string> {
  const runtime = server.runtime.server.projects.get(server.project.projectId);
  assert.ok(runtime !== undefined, "the selected project runtime is live");
  const outcome = await runtime.application()!.service.startConversation(
    { name: "smoke", agentDefinition: { command: process.execPath, args: [], displayName: "Upload Agent" } },
    { cwdDir: runtime.canonicalDir },
  );
  assert.equal(outcome.status, "started");
  return outcome.status === "started" ? outcome.chatId : "";
}

/** Present a chat on this connection and resolve the tail's chip ids. */
async function activate(client: UploadClient, projectId: string, chatId: string): Promise<{ chipIds: string[]; from: number }> {
  const from = client.frames.length;
  client.send({ command: "overview/activate", projectId, chatId });
  await client.waitFor(
    frame => frame.t === "view" && frame.view === "show-chat" && frame.chatId === chatId,
    `show-chat ${chatId}`,
    from,
  );
  const tail = await client.waitFor(attachmentsFrame(chatId), `chips of ${chatId}`, from);
  return { chipIds: attachmentsOf(tail).map(chip => String(chip.id)), from };
}

describe("55-09 drafts are reconnect and navigation safe (real server, real agent)", () => {
  it("re-projects the same chip after a disconnect and resume, and the handle still sends", async function () {
    this.timeout(120_000);
    const server = await startUploadServer();
    const clients: UploadClient[] = [];
    try {
      const a = await server.connect();
      clients.push(a);
      const { chatId } = await server.launch(a);
      const projectId = server.project.projectId;
      await a.waitFor(frame => attachmentsFrame(chatId)(frame) && frame.supported === true, "attachment support", 0, 30_000);

      const id1 = await attach(a, projectId, chatId);
      assert.match(id1, ID_SHAPE);
      const token = String(a.frames.filter(frame => frame.t === "tab/resume").at(-1)!.token);
      const store = storeOf(server);
      assert.equal(store.size(), 1, "the draft owns its bytes while connected");

      // The socket dies: the tab context survives and so do its bytes.
      a.ws.terminate();
      await delay(300);
      assert.equal(store.size(), 1, "a disconnect releases nothing");

      const b = await server.connect();
      clients.push(b);
      await server.resumeWith(b, token);
      await b.waitFor(
        frame => frame.t === "view" && frame.view === "show-chat" && frame.chatId === chatId,
        "resumed show-chat",
      );
      const tail = await b.waitFor(attachmentsFrame(chatId), "resumed chips");
      const chips = attachmentsOf(tail);
      assert.equal(chips.length, 1, "the resumed tab sees exactly its own chip");
      assert.equal(String(chips[0]!.id), id1, "the chip id is identical before and after the resume");
      assert.equal(chips[0]!.name, "notes.txt");
      assert.equal(chips[0]!.size, Buffer.byteLength(BODY));
      assert.deepEqual(Object.keys(chips[0]!).sort(), ["id", "name", "size"], "a resumed chip is ready");
      assert.equal(store.size(), 1, "the resume releases nothing");

      const markerFrom = (await server.markerLines()).length;
      const sendFrom = b.frames.length;
      b.send({ command: "chat/send", projectId, chatId, text: "still here", attachmentIds: [id1], actionId: "resume-send-1" });
      const sent = await b.waitFor(
        frame => frame.t === "receipt" && frame.actionId === "resume-send-1" && frame.outcome === "sent",
        "sent receipt after resume",
        sendFrom,
      );
      assert.equal(sent.outcome, "sent");
      await server.waitForMarker(lines => lines.slice(markerFrom).includes("prompt-sent"), "prompt delivered");
      const blocks = (await server.markerLines())
        .slice(markerFrom)
        .find(line => line.startsWith("prompt-blocks "));
      assert.ok(blocks !== undefined, "the agent recorded its prompt blocks");
      assert.deepEqual(
        (JSON.parse(blocks.slice("prompt-blocks ".length)) as Array<Record<string, unknown>>).map(block => block.type),
        ["text", "resource"],
      );
      assert.equal(store.size(), 0, "the resolved handle is released once sent");
    } finally {
      for (const client of clients) client.ws.terminate();
      await server.dispose();
    }
  });

  it("navigation pushes only the presented chat's chip, every time", async function () {
    this.timeout(120_000);
    const server = await startUploadServer();
    const clients: UploadClient[] = [];
    try {
      const a = await server.connect();
      clients.push(a);
      const { chatId: x } = await server.launch(a);
      const projectId = server.project.projectId;
      await a.waitFor(frame => attachmentsFrame(x)(frame) && frame.supported === true, "attachment support", 0, 30_000);
      const idX = await attach(a, projectId, x);

      // A second chat of the same project, with its own draft.
      const y = await startSecondChat(server);
      assert.notEqual(y, x);
      await activate(a, projectId, y);
      const idY = await attach(a, projectId, y);
      assert.notEqual(idX, idY);

      const back = await activate(a, projectId, x);
      assert.deepEqual(back.chipIds, [idX], "X's tail lists only X's chip");
      const other = await activate(a, projectId, y);
      assert.deepEqual(other.chipIds, [idY], "Y's tail lists only Y's chip");
      const again = await activate(a, projectId, x);
      assert.deepEqual(again.chipIds, [idX], "returning to X lists the same chip again");

      // No push ever carried the other chat's chip.
      for (const frame of a.frames) {
        if (frame.t !== "chat-attachments") continue;
        const ids = attachmentsOf(frame).map(chip => String(chip.id));
        if (frame.chatId === x) assert.deepEqual(ids.filter(id => id === idY), [], "X's frames never carry Y's chip");
        if (frame.chatId === y) assert.deepEqual(ids.filter(id => id === idX), [], "Y's frames never carry X's chip");
      }
      assert.equal(storeOf(server).size(), 2, "both drafts keep their bytes");
    } finally {
      for (const client of clients) client.ws.terminate();
      await server.dispose();
    }
  });

  it("a second tab presents the same chat with zero chips and cannot touch the first tab's draft", async function () {
    this.timeout(120_000);
    const server = await startUploadServer();
    const clients: UploadClient[] = [];
    try {
      const a = await server.connect();
      clients.push(a);
      const { chatId } = await server.launch(a);
      const projectId = server.project.projectId;
      await a.waitFor(frame => attachmentsFrame(chatId)(frame) && frame.supported === true, "attachment support", 0, 30_000);
      const idA = await attach(a, projectId, chatId);
      const tokenB = await (async (): Promise<string> => {
        const b = await server.connect();
        clients.push(b);
        return server.bindFresh(b);
      })();
      assert.ok(tokenB.length > 0);
      const b = clients[1]!;

      const presented = await activate(b, projectId, chatId);
      assert.deepEqual(presented.chipIds, [], "another tab's bound chat has no draft chips");
      const received = JSON.stringify(b.frames);
      assert.equal(received.includes(idA), false, "no frame to tab B carries tab A's id");
      assert.equal(received.includes("notes.txt"), false, "no frame to tab B carries tab A's chip name");

      // B's remove naming A's id changes nothing anywhere.
      const aFramesBefore = a.frames.filter(frame => frame.t === "chat-attachments").length;
      b.send({ command: "chat/attach-remove", projectId, chatId, attachmentId: idA });
      await delay(300);
      assert.equal(storeOf(server).size(), 1, "A's bytes are untouched");
      assert.equal(
        a.frames.filter(frame => frame.t === "chat-attachments").length,
        aFramesBefore,
        "A receives no chip frame for B's remove",
      );
      const aChips = attachmentsOf(a.frames.filter(attachmentsFrame(chatId)).at(-1)!);
      assert.deepEqual(aChips.map(chip => String(chip.id)), [idA], "A's chip list is unchanged");
    } finally {
      for (const client of clients) client.ws.terminate();
      await server.dispose();
    }
  });
});
