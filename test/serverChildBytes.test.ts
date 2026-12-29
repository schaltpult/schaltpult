// 56-11 (SUB-05, AM-14, T-56-33): byte ownership is root-owned and isolated
// from child navigation, parent recovery and child retirement on a REAL
// server + REAL agent. A child-named byte intent is refused whole with the
// host sentence and zero effect; a root chip survives display, restore success
// and restore failure, and is released only through its own Phase 55 point.
// Every spawned server/agent is disposed in finally (AGENTS.md).
import assert from "node:assert/strict";
import { messageText } from "../src/messages/catalog.js";
import {
  navigationMarkerLines,
  selectChildIn,
  startChildServer,
  selectRootIn,
  useChildSession,
  waitForLatestRow,
  type ChildClient,
  type ChildFrame,
} from "./support/childServerHarness.js";
import {
  attachText,
  attachmentsFrame,
  attachmentsOf,
  promptBlocks,
  storeOf,
  type UploadClient,
} from "./support/uploadServerHarness.js";
import { waitFor } from "./support/waitFor.js";

const BODY = "child-isolation bytes";
const BASE64_BODY = Buffer.from(BODY).toString("base64");

function lastAttachments(client: ChildClient, chatId: string): ChildFrame | undefined {
  for (let index = client.frames.length - 1; index >= 0; index -= 1) {
    const frame = client.frames[index]!;
    if (attachmentsFrame(chatId)(frame)) return frame;
  }
  return undefined;
}

type Row = { childId: string; title: string };

describe("phase 56 child byte isolation (real server, real agent)", () => {
  const session = useChildSession();

  const projectId = (): string => session.server.project.projectId;

  function send(command: string, fields: Record<string, unknown> = {}): void {
    session.client.send({ command, projectId: projectId(), chatId: session.chatId, ...fields });
  }

  async function attachFile(name = "notes.txt"): Promise<string> {
    const chip = await attachText(session.client, {
      projectId: projectId(), chatId: session.chatId, bytesBase64: BASE64_BODY, name, mimeType: "text/plain",
    });
    return String(chip.id);
  }

  async function displayChild(title = "Researcher"): Promise<string> {
    const row = await waitForLatestRow<Row>(session.client, session.chatId, title, 160);
    await selectChildIn(session.client, projectId(), session.chatId, row.childId);
    return row.childId;
  }

  async function returnToRoot(): Promise<void> {
    await selectRootIn(session.client, projectId(), session.chatId);
  }

  async function promptRoot(text: string, marker: string): Promise<void> {
    assert.ok(session.client.ws.readyState === session.client.ws.OPEN && typeof session.server.project.projectId === "string", "the fixture connection and server are live");
    const from = session.client.frames.length;
    send("chat/send", { text, actionId: `send-${marker.replace(/[^A-Za-z0-9_-]/g, "-")}` });
    await session.server.waitForChildMarker(lines => lines.includes(marker), marker);
    await session.client.waitFor(frame => frame.t === "turn" && frame.ready === true, "settled turn", from);
  }

  function noticesFrom(from: number): ChildFrame[] {
    assert.equal(session.client.ws.readyState, session.client.ws.OPEN, "the client socket is open");
    return session.client.frames.filter((frame, index) =>
      index >= from && frame.t === "notice" && frame.text === messageText("child.target-refused"));
  }

  it("refuses every child-named byte intent with one sentence, zero effect and an intact root chip", async function () {
    this.timeout(120_000);
    assert.ok(session.client.ws.readyState === session.client.ws.OPEN && typeof session.server.project.projectId === "string", "the fixture connection and server are live");
    const store = storeOf(session.server);
    const chipId = await attachFile();
    assert.equal(store.size(), 1);
    const draftOwner = store.ownerOf(chipId);
    assert.equal(draftOwner?.kind, "draft");
    assert.equal(draftOwner?.chatId, session.chatId);
    assert.equal(typeof draftOwner?.tabId, "string", "the draft handle is owned by this tab's context token");

    await promptRoot("child:announce", "child-announced:Researcher");
    const childId = await displayChild();
    assert.equal(store.size(), 1, "displaying a child releases nothing");

    const from = session.client.frames.length;
    const markerFrom = (await session.server.markerLines()).length;
    const chipFrameBefore = JSON.stringify(lastAttachments(session.client, session.chatId)?.attachments);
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
    await waitFor(() => noticesFrom(from).length >= 8, "8 child-target refusal notices", 20_000);
    assert.equal(noticesFrom(from).length, 8, "one child-target sentence per refused byte intent");
    const submission = session.client.frames.slice(from).find(frame => frame.t === "submission-refused");
    assert.equal(submission?.reason, "attachment-unrepresentable", "the Phase 55 reason is unchanged");
    assert.equal(store.size(), 1, "no refused child byte intent creates or releases bytes");
    assert.deepEqual(store.ownerOf(chipId), draftOwner, "the draft owner tuple is unchanged");
    assert.equal(JSON.stringify(lastAttachments(session.client, session.chatId)?.attachments), chipFrameBefore, "the chip set is unchanged");
    assert.equal(navigationMarkerLines((await session.server.markerLines()).slice(markerFrom)).length, 0, "no prompt reached the agent");

    // The root chip is still the same handle after the child navigation.
    await returnToRoot();
    const listed = attachmentsOf(lastAttachments(session.client, session.chatId));
    assert.equal(listed.length, 1);
    assert.equal(listed[0]!.id, chipId);

    // A root send embeds the resource exactly once, then releases it on sent.
    const sendFrom = session.client.frames.length;
    send("chat/send", { text: "root byte send", attachmentIds: [chipId], actionId: "root-byte-send" });
    await session.client.waitFor(
      frame => frame.t === "receipt" && frame.actionId === "root-byte-send" && frame.outcome === "sent",
      "the sent receipt",
      sendFrom,
    );
    await session.client.sync();
    assert.equal(store.size(), 0, "the sent settlement releases the draft bytes");
    const blocks = promptBlocks(await session.server.markerLines());
    const last = blocks.at(-1) ?? [];
    assert.deepEqual(last.map(block => block.type), ["text", "resource"], "text then one embedded resource");
    assert.equal(
      blocks.filter(entry => entry.some(block => block.type === "resource")).length >= 1,
      true,
    );
  });

  it("keeps a queued submission's bytes under their owner until its own release point", async function () {
    this.timeout(120_000);
    assert.ok(session.client.ws.readyState === session.client.ws.OPEN && typeof session.server.project.projectId === "string", "the fixture connection and server are live");
    const store = storeOf(session.server);
    assert.ok(session.server.releasePath.length > 0);

    // A held root turn keeps the agent busy, so the next send queues.
    send("chat/send", { text: "hold a turn", actionId: "hold-send" });
    await session.server.waitForChildMarker(lines => lines.includes("prompt-hold"), "the held turn");
    const chipId = await attachFile();
    assert.equal(store.size(), 1);

    // The queued send transfers the draft handle to its submission owner.
    send("chat/send", { text: "queued with bytes", attachmentIds: [chipId], actionId: "queued-send" });
    await session.client.sync();
    const owners = [store.ownerOf(chipId)];
    assert.deepEqual(owners[0], { kind: "submission", chatId: session.chatId, actionId: "queued-send" }, "the queued send owns the bytes");

    // Closing the root drops the queued item at its own release point.
    const from = session.client.frames.length;
    send("chat/stop");
    const decision = await session.client.waitFor(
      frame => frame.t === "stop/decision" || frame.t === "stop/stopped",
      "the stop request",
      from,
    );
    if (decision.t === "stop/decision") send("chat/close-stop");
    const stopped = await session.client.waitFor(frame => frame.t === "stop/stopped", "stopped", from);
    void stopped;
    await session.client.sync();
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
    const activeServer = session.server;
    const activeClient = session.client;
    activeClient?.ws.close();
    await activeServer?.dispose();
    session.server = await startChildServer({
      env: restore === "ok"
        ? { SUB_RESUME: "1", SUB_RESTORE: "ok" }
        : { SUB_LOAD: "1", SUB_RESTORE: "fail" },
    });
    session.client = await session.server.connect();
    const launched = await session.server.launch(session.client, "subagent");
    session.chatId = launched.chatId;
    await session.client.waitFor(frame => frame.t === "turn" && frame.ready === true, "chat ready");
    const store = storeOf(session.server);
    const chipId = await attachFile();
    assert.equal(store.size(), 1);
    const draftOwner = store.ownerOf(chipId);
    assert.equal(draftOwner?.kind, "draft");

    await promptRoot("child:announce", "child-announced:Researcher");
    const childId = await displayChild();
    const observer = await session.server.connect();
    try {
      const observed = observer.frames.length;
      observer.send({ command: "overview/activate", projectId: projectId(), chatId: session.chatId });
      await observer.waitFor(
        frame => frame.t === "view" && frame.view === "show-chat" && frame.chatId === session.chatId,
        "the root tab",
        observed,
      );
      // Crash the agent while the child is displayed, then wait for the
      // retired-generation facts before the explicit root reconnect.
      send("child/select");
      await session.client.waitFor(frame => frame.t === "view" && frame.view === "show-chat", "back to the root");
      observer.send({ command: "chat/send", projectId: projectId(), chatId: session.chatId, text: "child:crash", actionId: "crash-send" });
      await session.server.waitForChildMarker(lines => lines.includes("child-crash"), "the crash", 20_000);
      const childFrom = session.client.frames.length;
      send("child/select", { childId });
      await session.client.waitFor(
        frame => frame.t === "view" && frame.view === "show-child" && frame.childId === childId,
        "the child view before the restore",
        childFrom,
      );
      // The retired generation's historical facts prove the crash settled
      // before the explicit reconnect (the same precondition 56-09 uses).
      await waitFor(
        () => session.client.frames.some((frame, index) =>
          index >= childFrom && frame.childId === childId &&
          (frame.t === "child-facts" || (frame.t === "view" && frame.view === "show-child")) &&
          frame.historical === true),
        "the retired generation's historical child facts",
        20_000,
      );
      await session.client.sync();

      const reconnectFrom = session.client.frames.length;
      observer.send({ command: "chat/reconnect", projectId: projectId(), chatId: session.chatId });
      // Terminal either way: a failed load posts the recovery sentence; a
      // successful one re-presents the child from fresh facts.
      const terminal = await session.client.waitFor(
        frame => frame.t === "child-recovery" ||
          (frame.t === "snapshot" && frame.childId === childId) ||
          (frame.t === "turn" && frame.ready === true),
        `the restore terminal state (${restore})`,
        reconnectFrom,
        40_000,
      );
      void terminal;
      await session.client.sync();

      assert.equal(store.size(), 1, "no restore outcome releases the root draft bytes");
      assert.deepEqual(store.ownerOf(chipId), draftOwner);
      const listed = attachmentsOf(lastAttachments(session.client, session.chatId));
      assert.equal(listed.length, 1, "the chip is still listed after the restore");
      assert.equal(listed[0]!.id, chipId);
    } finally {
      observer.ws.close();
    }

    // Root close is the Phase 55 release point for the retained draft.
    assert.ok(session.client.ws.readyState === session.client.ws.OPEN && typeof session.server.project.projectId === "string", "the fixture connection and server are live");
    await returnToRoot();
    const from = session.client.frames.length;
    send("chat/stop");
    const decision = await session.client.waitFor(
      frame => frame.t === "stop/decision" || frame.t === "stop/stopped",
      "the stop request",
      from,
    );
    if (decision.t === "stop/decision") send("chat/close-stop");
    await session.client.waitFor(frame => frame.t === "stop/stopped", "stopped", from);
    await session.client.sync();
    // Phase 55 release points: stop moves the draft bytes to the tab's
    // retained stopped record; only the explicit discard frees them.
    const retained = storeOf(session.server).ownerOf(chipId);
    assert.equal(retained?.kind, "retained", "no child retirement released the root draft");
    const recordId = String((retained as { recordId?: unknown }).recordId);
    assert.ok(recordId.length > 0);
    const discardFrom = session.client.frames.length;
    session.client.send({ command: "stop/discard", projectId: projectId(), recordId });
    await session.client.waitFor(frame => frame.t === "stop/discarded", "the explicit discard", discardFrom);
    assert.equal(storeOf(session.server).size(), 0, "the explicit discard is the retained bytes' release point");
  }
});
