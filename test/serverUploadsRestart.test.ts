// 55-09 (UP-07, T-55-26/T-55-27/T-55-28): a real server restart ends every
// upload authority. A previous runtime's handle is refused truthfully by the
// tag embedded in the host-minted id — never looked up, never a path, never a
// silent drop — while path-shaped claims are refused with zero filesystem
// calls (armed spies, positive control) and a same-runtime foreign id stays
// unavailable. Every spawned server/agent is disposed in finally (AGENTS.md).
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { attachNotes, storeOf, attachmentsOf, attachmentsFrame, startUploadServer, type UploadClient } from "./support/uploadServerHarness.js";
import { installFsSpy } from "./support/fsSpy.js";
import { delay } from "./support/ticks.js";

const BODY = "restart bytes";
const BASE64_BODY = Buffer.from(BODY).toString("base64");


const tagOf = (id: string): string => {
  const parts = id.split("-");
  assert.equal(parts.length, 3, `minted id shape: ${id}`);
  return parts[1]!;
};

const attach = (client: UploadClient, projectId: string, chatId: string): Promise<string> =>
  attachNotes(client, projectId, chatId, BASE64_BODY);

const promptBlockCount = async (server: Awaited<ReturnType<typeof startUploadServer>>): Promise<number> =>
  (await server.markerLines()).filter(line => line.startsWith("prompt-blocks ")).length;

/** Boot one project + chat on a server and return the ids the case needs. A
 * durable consent grant (a restarted server) goes straight to the chat. */
async function boot(server: Awaited<ReturnType<typeof startUploadServer>>): Promise<{
  client: UploadClient;
  chatId: string;
  projectId: string;
}> {
  const client = await server.connect();
  const selected = (server.project as { projectId: string } | undefined) ?? await server.selectProject();
  const projectId = selected.projectId;
  const from = client.frames.length;
  client.send({ command: "welcome/click", projectId, name: "smoke" });
  const first = await client.waitFor(
    frame => frame.t === "view" && (frame.view === "consent" || frame.view === "show-chat"),
    "launch surface",
    from,
    20_000,
  );
  let chatId = String(first.chatId);
  if (first.view === "consent") {
    const acceptedFrom = client.frames.length;
    client.send({ command: "consent/accept", projectId, chatId });
    const shown = await client.waitFor(
      frame => frame.t === "view" && frame.view === "show-chat",
      "show-chat",
      acceptedFrom,
      20_000,
    );
    chatId = String(shown.chatId);
  }
  await client.waitFor(frame => attachmentsFrame(chatId)(frame) && frame.supported === true, "attachment support", 0, 30_000);
  return { client, chatId, projectId };
}

describe("55-09 restart and claim authority (real server, real agent)", () => {
  it("refuses a previous runtime's handle and accepts only the new runtime's own", async function () {
    this.timeout(180_000);
    const root = await mkdtemp(join(tmpdir(), "acp-upload-restart-"));
    const clients: UploadClient[] = [];
    let first: Awaited<ReturnType<typeof startUploadServer>> | undefined;
    let second: Awaited<ReturnType<typeof startUploadServer>> | undefined;
    try {
      // Server A accepts one attachment.
      first = await startUploadServer({ root });
      const a = await boot(first);
      clients.push(a.client);
      const idA = await attach(a.client, a.projectId, a.chatId);
      const tagA = tagOf(idA);
      assert.equal(storeOf(first).size(), 1);
      a.client.ws.terminate();
      const projectDir = first.project.canonicalDir;
      await first.dispose();
      first = undefined;

      // Server B starts on the same state directory with a new runtime id.
      second = await startUploadServer({ root, projectDir });
      const b = await boot(second);
      clients.push(b.client);
      const idB = await attach(b.client, b.projectId, b.chatId);
      assert.notEqual(tagOf(idB), tagA, "a restarted server mints a different runtime tag");
      assert.equal(storeOf(second).size(), 1, "only the new runtime's own entry is held");

      // The old handle is refused from the tag alone: no receipt, no prompt.
      const promptsBefore = await promptBlockCount(second);
      const sendFrom = b.client.frames.length;
      b.client.send({ command: "chat/send", projectId: b.projectId, chatId: b.chatId, text: "old bytes", attachmentIds: [idA], actionId: "restart-send-1" });
      const refused = await b.client.waitFor(
        frame => frame.t === "submission-refused" && frame.actionId === "restart-send-1",
        "old-runtime refusal",
        sendFrom,
      );
      assert.equal(refused.reason, "attachment-old-runtime");
      assert.deepEqual(refused.ids, [idA], "the refusal echoes exactly the id this connection sent");
      assert.deepEqual(
        b.client.frames.slice(sendFrom).filter(frame => frame.t === "receipt"),
        [],
        "nothing was accepted",
      );
      await delay(250);
      assert.equal(await promptBlockCount(second), promptsBefore, "the agent received nothing for the old handle");
      assert.equal(storeOf(second).size(), 1, "the refusal consumed and released nothing");

      // Removing the old handle is refused truthfully; the live chip is untouched.
      const removeFrom = b.client.frames.length;
      b.client.send({ command: "chat/attach-remove", projectId: b.projectId, chatId: b.chatId, attachmentId: idA });
      const removeRefused = await b.client.waitFor(
        frame => frame.t === "attachment-refused" && frame.chatId === b.chatId,
        "old-runtime remove refusal",
        removeFrom,
      );
      assert.equal(removeRefused.reason, "old-runtime");
      assert.deepEqual(removeRefused.ids, [idA]);
      assert.deepEqual(Object.keys(removeRefused).sort(), ["chatId", "ids", "reason", "t"]);
      assert.equal(storeOf(second).size(), 1, "the live entry is untouched");

      // The new runtime's own handle still sends normally.
      const markerFrom = (await second.markerLines()).length;
      const liveFrom = b.client.frames.length;
      b.client.send({ command: "chat/send", projectId: b.projectId, chatId: b.chatId, text: "new bytes", attachmentIds: [idB], actionId: "restart-send-2" });
      const sent = await b.client.waitFor(
        frame => frame.t === "receipt" && frame.actionId === "restart-send-2" && frame.outcome === "sent",
        "accepted new handle",
        liveFrom,
      );
      assert.equal(sent.outcome, "sent");
      await second.waitForMarker(lines => lines.slice(markerFrom).includes("prompt-sent"), "prompt delivered");
      assert.equal(storeOf(second).size(), 0, "the sent handle is released");

      // The old id rides only its own bounded refusals and the field message
      // that names it — never another frame.
      for (const frame of b.client.frames) {
        if (!JSON.stringify(frame).includes(idA)) continue;
        if (frame.t === "message/set") {
          const message = frame.message as { code?: unknown; scope?: unknown };
          assert.equal(message.code, "attachment.restart-unavailable");
          assert.deepEqual(message.scope, { kind: "field", chatId: b.chatId, field: `attachment:${idA}` });
          continue;
        }
        // The sticky field message is withdrawn by key when the user sends again.
        if (frame.t === "message/clear") continue;
        assert.ok(frame.t === "submission-refused" || frame.t === "attachment-refused", `unexpected frame carrying the old id: ${String(frame.t)}`);
        assert.deepEqual(frame.ids, [idA]);
      }
    } finally {
      for (const client of clients) client.ws.terminate();
      if (first !== undefined) await first.dispose();
      if (second !== undefined) await second.dispose();
      await rm(root, { recursive: true, force: true });
    }
  });

  it("refuses path-shaped claims with zero filesystem calls", async function () {
    this.timeout(180_000);
    const token = `claim-shape-${Date.now()}-${Math.random().toString(16).slice(2)}`;
    const sentinel = `/srv/${token}/secret.txt`;
    const spy = installFsSpy(token);
    spy.install();
    const server = await startUploadServer();
    const clients: UploadClient[] = [];
    try {
      const b = await boot(server);
      clients.push(b.client);
      const promptsBefore = await promptBlockCount(server);
      const shapes = ["/etc/passwd", sentinel, "up-aaaaaaaa-1/../../etc/passwd", "../../secret.txt", `${"x".repeat(200)}`];
      for (const [index, shape] of shapes.entries()) {
        const from = b.client.frames.length;
        b.client.send({
          command: "chat/send",
          projectId: b.projectId,
          chatId: b.chatId,
          text: "read this",
          attachmentIds: [shape],
          actionId: `shape-send-${index}`,
        });
        const refused = await b.client.waitFor(
          frame => frame.t === "submission-refused" && frame.actionId === `shape-send-${index}`,
          `refusal for shape ${index}`,
          from,
        );
        // The strict intent validator may refuse an oversized string before the
        // store sees it; both are the same truthful refusal class.
        assert.ok(
          refused.reason === "attachment-unavailable" || refused.reason === "intent rejected: invalid attachment id",
          `shape ${index} is refused (${String(refused.reason)})`,
        );
        if (refused.reason === "attachment-unavailable") assert.deepEqual(refused.ids, [shape]);
        assert.deepEqual(
          b.client.frames.slice(from).filter(frame => frame.t === "receipt"),
          [],
          "nothing was accepted",
        );
        // Only the bounded id echo may carry the string this connection sent.
        assert.equal(
          JSON.stringify({ ...refused, ids: undefined }).includes(token),
          false,
          "no other field echoes the sentinel",
        );
      }
      assert.equal(storeOf(server).size(), 0, "no claim created or consumed an entry");
      await delay(250);
      assert.equal(await promptBlockCount(server), promptsBefore, "the agent received nothing");
      assert.deepEqual(spy.calls, [], "no filesystem call received a claimed shape");

      // Positive control: the spies are live and record a real call.
      const fs = require("node:fs") as { statSync(path: string): unknown };
      try { fs.statSync(sentinel); } catch { /* nonexistent path is fine */ }
      assert.equal(spy.calls.length, 1, "the spies observed the positive control");
    } finally {
      for (const client of clients) client.ws.terminate();
      await server.dispose();
      spy.restore();
    }
  });

  it("refuses another tab's same-runtime handle without touching its bytes or name", async function () {
    this.timeout(120_000);
    const server = await startUploadServer();
    const clients: UploadClient[] = [];
    try {
      const c = await boot(server);
      clients.push(c.client);
      const idC = await attach(c.client, c.projectId, c.chatId);

      const d = await server.connect();
      clients.push(d);
      await server.bindFresh(d);
      const presented = d.frames.length;
      d.send({ command: "overview/activate", projectId: c.projectId, chatId: c.chatId });
      await d.waitFor(
        frame => frame.t === "view" && frame.view === "show-chat" && frame.chatId === c.chatId,
        "second tab show-chat",
        presented,
      );

      const from = d.frames.length;
      d.send({ command: "chat/send", projectId: c.projectId, chatId: c.chatId, text: "stolen", attachmentIds: [idC], actionId: "foreign-tab-1" });
      const refused = await d.waitFor(
        frame => frame.t === "submission-refused" && frame.actionId === "foreign-tab-1",
        "foreign handle refusal",
        from,
      );
      assert.equal(refused.reason, "attachment-unavailable", "the same runtime tag is still another tab's handle");
      assert.deepEqual(refused.ids, [idC]);
      assert.deepEqual(d.frames.slice(from).filter(frame => frame.t === "receipt"), [], "nothing was accepted");
      assert.equal(JSON.stringify(d.frames).includes("notes.txt"), false, "the second tab never learns the chip name");

      // C's chip and bytes are untouched.
      assert.equal(storeOf(server).size(), 1);
      const cChips = attachmentsOf(c.client.frames.filter(attachmentsFrame(c.chatId)).at(-1)!);
      assert.deepEqual(cChips.map(chip => String(chip.id)), [idC], "C's chip list is unchanged");
      assert.equal(cChips[0]!.name, "notes.txt");
    } finally {
      for (const client of clients) client.ws.terminate();
      await server.dispose();
    }
  });
});
