// 52-05 (HEALTH-02): fresh context confirmation and the restoration window.
import assert from "node:assert/strict";
import { rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { connectClient, type Frame, type WsClient } from "./support/wsClient.js";
import { waitFor } from "./support/waitFor.js";
import { messageText } from "../src/messages/catalog.js";
import { tempDirs } from "./support/tempDir.js";

const dirs = tempDirs();
afterEach(() => dirs.cleanup());
import {
  baselineRows,
  chatRowIds,
  chatSnapshot,
  crashChat,
  foreignOpsBeforeSnapshot,
  launch,
  noticeFrames,
  pendingNewSessionFrame,
  promptStartCount,
  reachRestoreFailed,
  recoveryServer,
  seedRows,
  send,
  sessionNewCount,
} from "./support/recoveryHarness.js";

describe("new session (52-05, HEALTH-02)", function () {
  this.timeout(120000);
  it("arms the confirm variant without creating a chat and transfers the draft only after creation", async function () {
    const server = await recoveryServer({ SMOKE_RESTORE_SESSION: "resume", SMOKE_RESTORE_FAIL: "1" });
    let client: WsClient | undefined;
    try {
      client = await connectClient(server.origin, server.cookie, { timeoutMs: 30_000, awaitStatus: false });
      client.send({ command: "webview/ready", projectId: server.projectId });
      const { chatId } = await launch(client, server);
      await reachRestoreFailed(client, server, chatId);

      const draftText = "unsent fresh-session draft";
      client.send({ command: "chat/draft", projectId: server.projectId, chatId, text: draftText });
      const beforeSessions = await sessionNewCount(server);
      const beforePrompts = await promptStartCount(server);

      const armedFrom = client.frames.length;
      client.send({ command: "recovery/new-session", projectId: server.projectId, chatId });
      await client.waitFor(pendingNewSessionFrame(chatId, true), "confirm variant", armedFrom);
      await client.sync();
      assert.equal(await sessionNewCount(server), beforeSessions, "arming creates nothing");

      const confirmFrom = client.frames.length;
      client.send({ command: "recovery/new-session-confirm", projectId: server.projectId, chatId });
      const created = await client.waitFor(
        frame => frame.t === "view" && frame.view === "show-chat" && frame.chatId !== chatId,
        "the new chat is presented to this connection",
        confirmFrom,
      );
      const newChatId = String(created.chatId);
      const restored = await client.waitFor(
        frame => frame.t === "tab/restore" && frame.chatId === newChatId,
        "the draft transferred once to the new chat",
        confirmFrom,
      );
      assert.equal((restored as { draft?: string }).draft, draftText);
      // Starting the chat is host-level; the ACP session is minted at the
      // first explicit send, so a fresh session issues no session/new here.
      assert.equal(await sessionNewCount(server), beforeSessions, "nothing is auto-sent");
      assert.equal(await promptStartCount(server), beforePrompts, "nothing is auto-sent");

      const runtime = server.runtime.server.projects.get(server.projectId)!;
      const app = runtime.application()!;
      const oldEntry = app.registry.get(chatId)!;
      const newEntry = app.registry.get(newChatId)!;
      assert.equal(newEntry.agentName, oldEntry.agentName, "the new chat keeps the agent");
      assert.equal(newEntry.cwd, oldEntry.cwd, "the new chat keeps the directory");
      assert.notEqual(newChatId, chatId);
      assert.ok(app.registry.get(chatId) !== undefined, "the old chat remains live");

      // The draft moved: the old chat no longer retains it.
      const oldFrom = client.frames.length;
      client.send({ command: "overview/activate", projectId: server.projectId, chatId });
      const oldShow = await client.waitFor(
        frame => frame.t === "view" && frame.view === "show-chat" && frame.chatId === chatId,
        "old chat re-presented",
        oldFrom,
      );
      assert.equal("draft" in oldShow, false, "the transferred draft left the old chat");
    } finally {
      client?.ws.terminate();
      await server.dispose();
    }
  });

  it("cancel clears the pending confirmation and a late confirm yields one stale notice", async function () {
    const server = await recoveryServer({ SMOKE_RESTORE_SESSION: "resume", SMOKE_RESTORE_FAIL: "1" });
    let client: WsClient | undefined;
    try {
      client = await connectClient(server.origin, server.cookie, { timeoutMs: 30_000, awaitStatus: false });
      client.send({ command: "webview/ready", projectId: server.projectId });
      const { chatId } = await launch(client, server);
      await reachRestoreFailed(client, server, chatId);
      const beforeSessions = await sessionNewCount(server);

      const armedFrom = client.frames.length;
      client.send({ command: "recovery/new-session", projectId: server.projectId, chatId });
      await client.waitFor(pendingNewSessionFrame(chatId, true), "confirm variant", armedFrom);

      const cancelFrom = client.frames.length;
      client.send({ command: "recovery/new-session-cancel", projectId: server.projectId, chatId });
      await client.waitFor(pendingNewSessionFrame(chatId, false), "confirm variant dismissed", cancelFrom);
      await client.sync();
      assert.equal(await sessionNewCount(server), beforeSessions, "cancelling creates nothing");

      // The host-owned confirmation was consumed: a repeated choice is stale.
      const lateFrom = client.frames.length;
      client.send({ command: "recovery/new-session-confirm", projectId: server.projectId, chatId });
      const stale = await client.waitFor(frame => frame.t === "notice", "stale notice", lateFrom);
      assert.equal(stale.code, "recovery.new-session-stale");
      assert.equal(stale.tone, "warning");
      await client.sync();
      assert.equal(noticeFrames(client, lateFrom).length, 1, "exactly one stale notice");
      assert.equal(await sessionNewCount(server), beforeSessions, "a stale confirm creates nothing");
    } finally {
      client?.ws.terminate();
      await server.dispose();
    }
  });

  it("a refused creation posts one error notice and keeps the unsent draft in the old chat", async function () {
    const server = await recoveryServer({ SMOKE_RESTORE_SESSION: "resume", SMOKE_RESTORE_FAIL: "1" });
    let client: WsClient | undefined;
    try {
      client = await connectClient(server.origin, server.cookie, { timeoutMs: 30_000, awaitStatus: false });
      client.send({ command: "webview/ready", projectId: server.projectId });
      const { chatId } = await launch(client, server);
      await reachRestoreFailed(client, server, chatId);

      const draftText = "still mine after the refusal";
      client.send({ command: "chat/draft", projectId: server.projectId, chatId, text: draftText });
      const armedFrom = client.frames.length;
      client.send({ command: "recovery/new-session", projectId: server.projectId, chatId });
      await client.waitFor(pendingNewSessionFrame(chatId, true), "confirm variant", armedFrom);

      server.runtime.server.projects.get(server.projectId)!.consent.revoke("stall", server.agentDefinition);
      const beforeSessions = await sessionNewCount(server);
      const from = client.frames.length;
      client.send({ command: "recovery/new-session-confirm", projectId: server.projectId, chatId });
      const notice = await client.waitFor(frame => frame.t === "notice", "creation refusal notice", from);
      assert.equal(notice.code, "recovery.new-session-failed");
      assert.equal(notice.tone, "error");
      assert.equal(
        String(notice.text),
        messageText("recovery.new-session-failed", { reason: 'launch consent is required for "stall"' }),
      );
      await client.sync();
      assert.equal(noticeFrames(client, from).length, 1, "exactly one refusal notice");
      assert.equal(await sessionNewCount(server), beforeSessions, "a refused creation spawns nothing");
      const consent = client.frames.slice(from).find(
        frame => frame.t === "view" && frame.view === "consent" && frame.agentName === "stall",
      );
      assert.ok(consent, "the revoked definition's consent card opens");

      // Return to the old chat; it kept its draft: a resync re-installs it verbatim.
      const activateFrom = client.frames.length;
      client.send({ command: "overview/activate", projectId: server.projectId, chatId });
      await client.waitFor(
        frame => frame.t === "view" && frame.view === "show-chat" && frame.chatId === chatId,
        "old chat presented",
        activateFrom,
      );
      const resyncFrom = client.frames.length;
      client.send({ command: "chat/resync", projectId: server.projectId, chatId });
      const restore = await client.waitFor(
        frame => frame.t === "tab/restore" && frame.chatId === chatId,
        "old chat draft retained",
        resyncFrom,
      );
      assert.equal((restore as { draft?: string }).draft, draftText);
    } finally {
      client?.ws.terminate();
      await server.dispose();
    }
  });

  it("goes back to the old chat when the agent of the new one dies at start", async function () {
    const directory = await dirs.dir("schaltpult-recovery-");
    const exitFile = join(directory, "exit");
    const server = await recoveryServer({ SMOKE_RESTORE_SESSION: "resume", SMOKE_RESTORE_FAIL: "1", SMOKE_EXIT_AT_START_FILE: exitFile });
    let client: WsClient | undefined;
    try {
      client = await connectClient(server.origin, server.cookie, { timeoutMs: 30_000, awaitStatus: false });
      client.send({ command: "webview/ready", projectId: server.projectId });
      const { chatId } = await launch(client, server);
      await reachRestoreFailed(client, server, chatId);
      await writeFile(exitFile, "");
      const armedFrom = client.frames.length;
      client.send({ command: "recovery/new-session", projectId: server.projectId, chatId });
      await client.waitFor(pendingNewSessionFrame(chatId, true), "confirm variant", armedFrom);
      const from = client.frames.length;
      client.send({ command: "recovery/new-session-confirm", projectId: server.projectId, chatId });
      const created = await client.waitFor(
        frame => frame.t === "view" && frame.view === "show-chat" && frame.chatId !== chatId,
        "the new chat is presented",
        from,
      );
      await client.waitFor(
        frame => frame.t === "view" && frame.view === "show-chat" && frame.chatId === chatId,
        "the old chat is presented again",
        client.frames.indexOf(created) + 1,
      );
      await client.waitFor(frame => frame.t === "notice" && frame.tone === "error", "the failure notice", from);
      assert.equal(client.frames.slice(from).some(frame => frame.t === "stop/ended"), false, "a failed start is not a stop");
    } finally {
      client?.ws.terminate();
      await server.dispose();
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("tells the tab when another tab stops the new chat", async function () {
    const server = await recoveryServer({ SMOKE_RESTORE_SESSION: "resume", SMOKE_RESTORE_FAIL: "1" });
    let client: WsClient | undefined;
    let other: WsClient | undefined;
    try {
      client = await connectClient(server.origin, server.cookie, { timeoutMs: 30_000, awaitStatus: false });
      client.send({ command: "webview/ready", projectId: server.projectId });
      const { chatId } = await launch(client, server);
      await reachRestoreFailed(client, server, chatId);
      const armedFrom = client.frames.length;
      client.send({ command: "recovery/new-session", projectId: server.projectId, chatId });
      await client.waitFor(pendingNewSessionFrame(chatId, true), "confirm variant", armedFrom);
      const from = client.frames.length;
      client.send({ command: "recovery/new-session-confirm", projectId: server.projectId, chatId });
      const created = await client.waitFor(
        frame => frame.t === "view" && frame.view === "show-chat" && frame.chatId !== chatId,
        "the new chat is presented",
        from,
      );
      const newChatId = String(created.chatId);
      await server.waitForChatReady(newChatId);

      other = await connectClient(server.origin, server.cookie, { timeoutMs: 30_000, awaitStatus: false });
      other.send({ command: "webview/ready", projectId: server.projectId });
      const shown = other.frames.length;
      other.send({ command: "overview/activate", projectId: server.projectId, chatId: newChatId });
      await other.waitFor(frame => frame.t === "view" && frame.view === "show-chat" && frame.chatId === newChatId, "shown in the other tab", shown);
      const stopFrom = client.frames.length;
      other.send({ command: "chat/stop", projectId: server.projectId, chatId: newChatId });
      await client.waitFor(frame => frame.t === "stop/ended" && frame.chatId === newChatId, "the end of the chat", stopFrom);
    } finally {
      client?.ws.terminate();
      other?.ws.terminate();
      await server.dispose();
    }
  });
});

describe("restoration window (52-05, HEALTH-02)", function () {
  this.timeout(150000);
  it("suppresses ops and installs exactly one same-row snapshot on resume", async function () {
    const server = await recoveryServer({ SMOKE_RESTORE_SESSION: "resume", SMOKE_CRASH_ON_PROMPT: "1" });
    let client: WsClient | undefined;
    try {
      client = await connectClient(server.origin, server.cookie, { timeoutMs: 30_000, awaitStatus: false });
      client.send({ command: "webview/ready", projectId: server.projectId });
      const { chatId } = await launch(client, server);
      await seedRows(client, server, chatId);
      await crashChat(client, server, chatId);
      const baseline = await baselineRows(client, server, chatId);
      assert.ok(baseline.length > 0, "the retained transcript holds rows");

      const from = client.frames.length;
      client.send({ command: "chat/reconnect", projectId: server.projectId, chatId });
      await server.waitForMarker(lines => lines.some(line => line.startsWith("session-resume:")), "same-chat restore");
      const snapshot = await client.waitFor(chatSnapshot(chatId), "restoration snapshot", from);
      assert.deepEqual(chatRowIds(snapshot), baseline, "resume yields the same rows");
      await client.sync();

      const frames = client.frames.slice(from);
      assert.equal(frames.filter(chatSnapshot(chatId)).length, 1, "exactly one snapshot base");
      assert.equal(frames.filter(frame => frame.t === "tab/restore" && frame.chatId === chatId).length, 1, "exactly one tail");
      assert.deepEqual(foreignOpsBeforeSnapshot(client, from, chatId), [], "no ops reach the replacement");
      assert.deepEqual(frames.filter(frame => frame.t === "view" && frame.view === "show-chat"), [], "no remount or empty flash");
      assert.deepEqual(frames.filter(frame => frame.t === "notice"), [], "the re-present announces nothing");
    } finally {
      client?.ws.terminate();
      await server.dispose();
    }
  });

  it("replaces the retained rows exactly once on load", async function () {
    const server = await recoveryServer({ SMOKE_RESTORE_SESSION: "load", SMOKE_CRASH_ON_PROMPT: "1" });
    let client: WsClient | undefined;
    try {
      client = await connectClient(server.origin, server.cookie, { timeoutMs: 30_000, awaitStatus: false });
      client.send({ command: "webview/ready", projectId: server.projectId });
      const { chatId } = await launch(client, server);
      await seedRows(client, server, chatId);
      await crashChat(client, server, chatId);
      const baseline = await baselineRows(client, server, chatId);
      assert.ok(baseline.length > 0, "the retained transcript holds rows");

      const from = client.frames.length;
      client.send({ command: "chat/reconnect", projectId: server.projectId, chatId });
      await server.waitForMarker(lines => lines.some(line => line.startsWith("session-load:")), "same-chat load");
      const snapshot = await client.waitFor(chatSnapshot(chatId), "load restoration snapshot", from);
      // The fixture replays nothing, so the staged replacement commits empty —
      // proof the retained rows were replaced, not appended onto.
      assert.deepEqual(chatRowIds(snapshot), [], "load replaces the retained rows");
      await client.sync();

      const frames = client.frames.slice(from);
      assert.equal(frames.filter(chatSnapshot(chatId)).length, 1, "exactly one snapshot base");
      assert.equal(frames.filter(frame => frame.t === "tab/restore" && frame.chatId === chatId).length, 1, "exactly one tail");
      assert.deepEqual(foreignOpsBeforeSnapshot(client, from, chatId), [], "no ops reach the replacement");
    } finally {
      client?.ws.terminate();
      await server.dispose();
    }
  });

  it("rolls back to the pre-restore rows exactly once and keeps the crash row unique", async function () {
    const server = await recoveryServer({ SMOKE_RESTORE_SESSION: "resume", SMOKE_RESTORE_FAIL: "1", SMOKE_CRASH_ON_PROMPT: "1" });
    let client: WsClient | undefined;
    try {
      client = await connectClient(server.origin, server.cookie, { timeoutMs: 30_000, awaitStatus: false });
      client.send({ command: "webview/ready", projectId: server.projectId });
      const { chatId } = await launch(client, server);
      await seedRows(client, server, chatId);
      await crashChat(client, server, chatId);
      const baseline = await baselineRows(client, server, chatId);
      assert.ok(baseline.length > 0);

      const from = client.frames.length;
      client.send({ command: "chat/reconnect", projectId: server.projectId, chatId });
      await client.waitFor(
        frame => frame.t === "recovery" && frame.chatId === chatId && frame.kind === "restore-failed",
        "failed restoration fact",
        from,
      );
      const snapshot = await client.waitFor(chatSnapshot(chatId), "rollback snapshot", from);
      assert.deepEqual(chatRowIds(snapshot), baseline, "rollback yields the pre-restore rows exactly once");
      assert.equal(new Set(chatRowIds(snapshot)).size, chatRowIds(snapshot).length, "no duplicate row (the crash row stays unique)");
      await client.sync();

      const frames = client.frames.slice(from);
      assert.equal(frames.filter(chatSnapshot(chatId)).length, 1, "exactly one snapshot base");
      assert.equal(frames.filter(frame => frame.t === "tab/restore" && frame.chatId === chatId).length, 1, "exactly one tail");
      assert.deepEqual(foreignOpsBeforeSnapshot(client, from, chatId), [], "no replayed rows");
    } finally {
      client?.ws.terminate();
      await server.dispose();
    }
  });

  it("settles every presenting connection once when two sockets show the chat", async function () {
    const server = await recoveryServer({ SMOKE_RESTORE_SESSION: "resume", SMOKE_CRASH_ON_PROMPT: "1" });
    let owner: WsClient | undefined;
    let other: WsClient | undefined;
    try {
      owner = await connectClient(server.origin, server.cookie, { timeoutMs: 30_000, awaitStatus: false });
      owner.send({ command: "webview/ready", projectId: server.projectId });
      const { chatId } = await launch(owner, server);
      await seedRows(owner, server, chatId);
      await crashChat(owner, server, chatId);
      const baseline = await baselineRows(owner, server, chatId);

      other = await connectClient(server.origin, server.cookie, { timeoutMs: 30_000, awaitStatus: false });
      other.send({ command: "webview/ready", projectId: server.projectId });
      const joined = other.frames.length;
      other.send({ command: "overview/activate", projectId: server.projectId, chatId });
      await other.waitFor(
        frame => frame.t === "view" && frame.view === "show-chat" && frame.chatId === chatId,
        "second socket presents the chat",
        joined,
      );
      await other.sync();

      const ownerFrom = owner.frames.length;
      const otherFrom = other.frames.length;
      owner.send({ command: "chat/reconnect", projectId: server.projectId, chatId });
      await server.waitForMarker(lines => lines.some(line => line.startsWith("session-resume:")), "same-chat restore");
      const ownerSnapshot = await owner.waitFor(chatSnapshot(chatId), "owner snapshot", ownerFrom);
      const otherSnapshot = await other.waitFor(chatSnapshot(chatId), "second socket snapshot", otherFrom);
      assert.deepEqual(chatRowIds(ownerSnapshot), baseline);
      assert.deepEqual(chatRowIds(otherSnapshot), baseline);
      await owner.sync();
      await other.sync();

      for (const [label, client, from] of [["owner", owner, ownerFrom], ["second", other, otherFrom]] as const) {
        const frames = client.frames.slice(from).filter(frame => frame.chatId === chatId);
        assert.equal(frames.filter(chatSnapshot(chatId)).length, 1, `${label}: exactly one snapshot`);
        assert.equal(frames.filter(frame => frame.t === "tab/restore").length, 1, `${label}: exactly one tail`);
        assert.deepEqual(foreignOpsBeforeSnapshot(client, from, chatId), [], `${label}: no replayed op`);
      }
    } finally {
      owner?.ws.terminate();
      other?.ws.terminate();
      await server.dispose();
    }
  });
});
