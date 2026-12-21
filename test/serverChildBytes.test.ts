// 56-11 (SUB-05, AM-14, T-56-33): byte ownership is root-owned and isolated
// from child navigation, parent recovery and child retirement on a REAL
// server + REAL agent. A child-named byte intent is refused whole with the
// host sentence and zero effect; a root chip survives display, restore success
// and restore failure, and is released only through its own Phase 55 point.
// Every spawned server/agent is disposed in finally (AGENTS.md).
import assert from "node:assert/strict";
import { messageText } from "../src/messages/catalog.js";
import {
  startChildServer,
  startReadyChild,
  type ChildClient,
  type ChildFrame,
  type ChildServer,
  latestRows as sharedLatestRows,
  waitForLatestRow,
} from "./support/childServerHarness.js";
import { attachmentsFrame, attachmentsOf } from "./support/uploadServerHarness.js";
import { delay } from "./support/ticks.js";

const BODY = "child-isolation bytes";
const BASE64_BODY = Buffer.from(BODY).toString("base64");

type ByteOwner = { kind: string; tabId?: string; chatId?: string; actionId?: string };
type ByteStore = { size(): number; ownerOf(id: string): ByteOwner | undefined };


function byteStore(server: ChildServer): ByteStore {
  return (server.runtime.server.projects.get(server.project.projectId) as unknown as { bytes(): ByteStore }).bytes();
}

function lastAttachments(client: ChildClient, chatId: string): ChildFrame | undefined {
  for (let index = client.frames.length - 1; index >= 0; index -= 1) {
    const frame = client.frames[index]!;
    if (attachmentsFrame(chatId)(frame)) return frame;
  }
  return undefined;
}

type Row = { childId: string; title: string };

const latestRows = (client: ChildClient, chatId: string): Row[] => sharedLatestRows<Row>(client, chatId);

const waitForRow = (client: ChildClient, chatId: string, title: string): Promise<Row> =>
  waitForLatestRow<Row>(client, chatId, title, 160);

const navigationLines = (lines: readonly string[]): string[] =>
  lines.filter(line =>
    line.startsWith("session-new") || line.startsWith("session-load")
    || line.startsWith("session-resume") || line.startsWith("prompt-start"));

const blocksOf = (lines: readonly string[]): Array<Record<string, unknown>>[] =>
  lines
    .filter(line => line.startsWith("prompt-blocks "))
    .map(line => JSON.parse(line.slice("prompt-blocks ".length)) as Array<Record<string, unknown>>);

describe("phase 56 child byte isolation (real server, real agent)", () => {
  let server: ChildServer | undefined;
  let client: ChildClient | undefined;
  let chatId = "";

  const projectId = (): string => {
    assert.ok(server !== undefined);
    return server.project.projectId;
  };

  function send(command: string, fields: Record<string, unknown> = {}): void {
    assert.ok(client !== undefined);
    client.send({ command, projectId: projectId(), chatId, ...fields });
  }

  async function attachFile(name = "notes.txt"): Promise<string> {
    assert.ok(client !== undefined);
    const from = client.frames.length;
    send("chat/attach-client-file", { bytesBase64: BASE64_BODY, name, mimeType: "text/plain" });
    const frame = await client.waitFor(
      candidate => attachmentsFrame(chatId)(candidate) &&
        attachmentsOf(candidate).length === 1 &&
        attachmentsOf(candidate)[0]!.pending === undefined,
      "one accepted chip",
      from,
    );
    return String(attachmentsOf(frame)[0]!.id);
  }

  async function displayChild(title = "Researcher"): Promise<string> {
    assert.ok(client !== undefined);
    const row = await waitForRow(client, chatId, title);
    const from = client.frames.length;
    send("child/select", { childId: row.childId });
    await client.waitFor(
      frame => frame.t === "view" && frame.view === "show-child" && frame.childId === row.childId,
      "the child view",
      from,
    );
    return row.childId;
  }

  async function returnToRoot(): Promise<void> {
    assert.ok(client !== undefined);
    const from = client.frames.length;
    send("child/select");
    await client.waitFor(frame => frame.t === "view" && frame.view === "show-chat", "the root view", from);
  }

  async function promptRoot(text: string, marker: string): Promise<void> {
    assert.ok(client !== undefined && server !== undefined);
    const from = client.frames.length;
    send("chat/send", { text, actionId: `send-${marker}` });
    await server.waitForChildMarker(lines => lines.includes(marker), marker);
    await client.waitFor(frame => frame.t === "turn" && frame.ready === true, "settled turn", from).catch(() => undefined);
  }

  function noticesFrom(from: number): ChildFrame[] {
    assert.ok(client !== undefined);
    return client.frames.filter((frame, index) =>
      index >= from && frame.t === "notice" && frame.text === messageText("child.target-refused"));
  }

  beforeEach(async function () {
    this.timeout(120_000);
    ({ server, client, chatId } = await startReadyChild());
  });

  afterEach(async () => {
    const activeClient = client;
    const activeServer = server;
    client = undefined;
    server = undefined;
    activeClient?.ws.close();
    await activeServer?.dispose();
  });

  it("refuses every child-named byte intent with one sentence, zero effect and an intact root chip", async function () {
    this.timeout(120_000);
    assert.ok(client !== undefined && server !== undefined);
    const store = byteStore(server);
    const chipId = await attachFile();
    assert.equal(store.size(), 1);
    const draftOwner = store.ownerOf(chipId);
    assert.equal(draftOwner?.kind, "draft");
    assert.equal(draftOwner?.chatId, chatId);
    assert.equal(typeof draftOwner?.tabId, "string", "the draft handle is owned by this tab's context token");

    await promptRoot("child:announce", "child-announced:Researcher");
    const childId = await displayChild();
    assert.equal(store.size(), 1, "displaying a child releases nothing");

    const from = client.frames.length;
    const markerFrom = (await server.markerLines()).length;
    const chipFrameBefore = JSON.stringify(lastAttachments(client, chatId)?.attachments);
    send("chat/attach-client-file", { childId, bytesBase64: BASE64_BODY, name: "child.txt" });
    send("chat/attach-remove", { childId, attachmentId: chipId });
    send("chat/attach-paste-image", { childId, bytesBase64: BASE64_BODY, mime: "image/png" });
    send("chat/send", { childId, text: "child byte send", attachmentIds: [chipId], actionId: "child-byte-send" });
    // The child shell has no composer: the same commands forged without a
    // child claim from the child view are refused the same way.
    send("chat/attach-client-file", { bytesBase64: BASE64_BODY, name: "childless.txt" });
    send("chat/attach-remove", { attachmentId: chipId });
    send("chat/attach-paste-uri", { uri: "file:///tmp/note.txt" });
    send("chat/send", { text: "childless byte send", attachmentIds: [chipId], actionId: "childless-byte-send" });

    // One host sentence per refused intent; the refusal never reaches an agent.
    const started = Date.now();
    while (noticesFrom(from).length < 8 && Date.now() - started < 20_000) await delay(50);
    assert.equal(noticesFrom(from).length, 8, "one child-target sentence per refused byte intent");
    const submission = client.frames.slice(from).find(frame => frame.t === "submission-refused");
    assert.equal(submission?.reason, "attachment-unrepresentable", "the Phase 55 reason is unchanged");
    assert.equal(store.size(), 1, "no refused child byte intent creates or releases bytes");
    assert.deepEqual(store.ownerOf(chipId), draftOwner, "the draft owner tuple is unchanged");
    assert.equal(JSON.stringify(lastAttachments(client, chatId)?.attachments), chipFrameBefore, "the chip set is unchanged");
    assert.equal(navigationLines((await server.markerLines()).slice(markerFrom)).length, 0, "no prompt reached the agent");

    // The root chip is still the same handle after the child navigation.
    await returnToRoot();
    const listed = attachmentsOf(lastAttachments(client, chatId));
    assert.equal(listed.length, 1);
    assert.equal(listed[0]!.id, chipId);

    // A root send embeds the resource exactly once, then releases it on sent.
    const sendFrom = client.frames.length;
    send("chat/send", { text: "root byte send", attachmentIds: [chipId], actionId: "root-byte-send" });
    await client.waitFor(
      frame => frame.t === "receipt" && frame.actionId === "root-byte-send" && frame.outcome === "sent",
      "the sent receipt",
      sendFrom,
    );
    await delay(250);
    assert.equal(store.size(), 0, "the sent settlement releases the draft bytes");
    const blocks = blocksOf(await server.markerLines());
    const last = blocks.at(-1) ?? [];
    assert.deepEqual(last.map(block => block.type), ["text", "resource"], "text then one embedded resource");
    assert.equal(
      blocks.filter(entry => entry.some(block => block.type === "resource")).length >= 1,
      true,
    );
  });

  it("keeps a queued submission's bytes under their owner until its own release point", async function () {
    this.timeout(120_000);
    assert.ok(client !== undefined && server !== undefined);
    const store = byteStore(server);
    assert.ok(server.releasePath.length > 0);

    // A held root turn keeps the agent busy, so the next send queues.
    send("chat/send", { text: "hold a turn", actionId: "hold-send" });
    await server.waitForChildMarker(lines => lines.includes("prompt-hold"), "the held turn");
    const chipId = await attachFile();
    assert.equal(store.size(), 1);

    // The queued send transfers the draft handle to its submission owner.
    send("chat/send", { text: "queued with bytes", attachmentIds: [chipId], actionId: "queued-send" });
    await delay(400);
    const owners = [store.ownerOf(chipId)];
    assert.deepEqual(owners[0], { kind: "submission", chatId, actionId: "queued-send" }, "the queued send owns the bytes");

    // Closing the root drops the queued item at its own release point.
    const from = client.frames.length;
    send("chat/stop");
    const decision = await client.waitFor(
      frame => frame.t === "stop/decision" || frame.t === "stop/stopped",
      "the stop request",
      from,
    );
    if (decision.t === "stop/decision") send("chat/close-stop");
    const stopped = await client.waitFor(frame => frame.t === "stop/stopped", "stopped", from);
    void stopped;
    await delay(400);
    assert.equal(store.size(), 0, "the queued submission releases exactly once at retirement");
  });

  it("keeps the root draft chip across a successful parent restore and releases it at root close", async function () {
    await restoreScenario("ok");
  });

  it("keeps the root draft chip across a failed parent restore and releases it at root close", async function () {
    await restoreScenario("fail");
  });

  async function restoreScenario(restore: "ok" | "fail"): Promise<void> {
    // A fresh server for each restore mode: the capability profile is fixed at
    // agent start.
    const activeServer = server;
    const activeClient = client;
    activeClient?.ws.close();
    await activeServer?.dispose();
    server = await startChildServer({
      env: restore === "ok"
        ? { SUB_RESUME: "1", SUB_RESTORE: "ok" }
        : { SUB_LOAD: "1", SUB_RESTORE: "fail" },
    });
    client = await server.connect();
    const launched = await server.launch(client, "subagent");
    chatId = launched.chatId;
    await client.waitFor(frame => frame.t === "turn" && frame.ready === true, "chat ready");
    const store = byteStore(server);
    const chipId = await attachFile();
    assert.equal(store.size(), 1);
    const draftOwner = store.ownerOf(chipId);
    assert.equal(draftOwner?.kind, "draft");

    await promptRoot("child:announce", "child-announced:Researcher");
    const childId = await displayChild();
    const observer = await server.connect();
    try {
      const observed = observer.frames.length;
      observer.send({ command: "overview/activate", projectId: projectId(), chatId });
      await observer.waitFor(
        frame => frame.t === "view" && frame.view === "show-chat" && frame.chatId === chatId,
        "the root tab",
        observed,
      );
      // Crash the agent while the child is displayed, then wait for the
      // retired-generation facts before the explicit root reconnect.
      send("child/select");
      await client.waitFor(frame => frame.t === "view" && frame.view === "show-chat", "back to the root");
      observer.send({ command: "chat/send", projectId: projectId(), chatId, text: "child:crash", actionId: "crash-send" });
      await server.waitForChildMarker(lines => lines.includes("child-crash"), "the crash", 20_000);
      const childFrom = client.frames.length;
      send("child/select", { childId });
      await client.waitFor(
        frame => frame.t === "view" && frame.view === "show-child" && frame.childId === childId,
        "the child view before the restore",
        childFrom,
      );
      // The retired generation's historical facts prove the crash settled
      // before the explicit reconnect (the same precondition 56-09 uses).
      const factsStarted = Date.now();
      while (Date.now() - factsStarted < 20_000) {
        const facts = client.frames.filter((frame, index) =>
          index >= childFrom && frame.childId === childId &&
          (frame.t === "child-facts" || (frame.t === "view" && frame.view === "show-child")));
        if (facts.some(frame => frame.historical === true)) break;
        await delay(25);
      }
      await delay(300);

      const reconnectFrom = client.frames.length;
      observer.send({ command: "chat/reconnect", projectId: projectId(), chatId });
      // Terminal either way: a failed load posts the recovery sentence; a
      // successful one re-presents the child from fresh facts.
      const terminal = await client.waitFor(
        frame => frame.t === "child-recovery" ||
          (frame.t === "snapshot" && frame.childId === childId) ||
          (frame.t === "turn" && frame.ready === true),
        `the restore terminal state (${restore})`,
        reconnectFrom,
        40_000,
      );
      void terminal;
      await delay(400);

      assert.equal(store.size(), 1, "no restore outcome releases the root draft bytes");
      assert.deepEqual(store.ownerOf(chipId), draftOwner);
      const listed = attachmentsOf(lastAttachments(client, chatId));
      assert.equal(listed.length, 1, "the chip is still listed after the restore");
      assert.equal(listed[0]!.id, chipId);
    } finally {
      observer.ws.close();
    }

    // Root close is the Phase 55 release point for the retained draft.
    assert.ok(client !== undefined && server !== undefined);
    await returnToRoot();
    const from = client.frames.length;
    send("chat/stop");
    const decision = await client.waitFor(
      frame => frame.t === "stop/decision" || frame.t === "stop/stopped",
      "the stop request",
      from,
    );
    if (decision.t === "stop/decision") send("chat/close-stop");
    await client.waitFor(frame => frame.t === "stop/stopped", "stopped", from);
    await delay(400);
    // Phase 55 release points: stop moves the draft bytes to the tab's
    // retained stopped record; only the explicit discard frees them.
    const retained = byteStore(server).ownerOf(chipId);
    assert.equal(retained?.kind, "retained", "no child retirement released the root draft");
    const recordId = String((retained as { recordId?: unknown }).recordId);
    assert.ok(recordId.length > 0);
    const discardFrom = client.frames.length;
    client.send({ command: "stop/discard", projectId: projectId(), recordId });
    await client.waitFor(frame => frame.t === "stop/discarded", "the explicit discard", discardFrom);
    assert.equal(byteStore(server).size(), 0, "the explicit discard is the retained bytes' release point");
  }
});
