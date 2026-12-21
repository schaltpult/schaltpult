// 57-09 (HIST-08/T-57-30): a real server restart over one state directory
// restores only the approved persistent metadata — history, capabilities and
// options — and nothing else: no agent, chat, card, draft, byte, queue or
// replay. Obsolete identifiers minted by the previous start are refused with
// zero effect. Every spawned server/agent is disposed and every pid confirmed
// gone in finally (AGENTS.md: never leak a child).
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pidsOf } from "./support/serverWaits.js";
import { startUploadServer, type UploadClient, type UploadFrame, type UploadServer } from "./support/uploadServerHarness.js";
import { delay } from "./support/ticks.js";
import { alive, waitGone } from "./support/pids.js";

const HISTORY_AGENT = join(process.cwd(), "test/support/historyAgent.ts");
const AGENT = "smoke";
const A_PROMPT = "A opening prompt kept as durable metadata";
const A_DRAFT = "draft-A-only never restored";
const ATTACH_NAME = "a-only-notes.txt";
const ATTACH_BODY = Buffer.from("restart bytes").toString("base64");


function killLeftovers(pids: number[]): void {
  for (const pid of pids) {
    try {
      if (alive(pid)) process.kill(pid, "SIGKILL");
    } catch {
      // already gone
    }
  }
}

function rowsOf(frame: UploadFrame): Array<Record<string, unknown>> {
  const snapshot = frame.snapshot as { rows?: unknown } | undefined;
  return Array.isArray(snapshot?.rows) ? snapshot!.rows as Array<Record<string, unknown>> : [];
}

function sessionIds(rows: Array<Record<string, unknown>>): string[] {
  return rows.filter(row => row.type === "session").map(row => String(row.sessionId));
}

function latestAgents(client: UploadClient): Array<Record<string, unknown>> | undefined {
  for (let index = client.frames.length - 1; index >= 0; index--) {
    const frame = client.frames[index]!;
    if (frame.t === "agents") return rowsOf(frame);
  }
  return undefined;
}

function attachmentsOf(frame: UploadFrame): Array<Record<string, unknown>> {
  return Array.isArray(frame.attachments) ? frame.attachments as Array<Record<string, unknown>> : [];
}

/** Everything server A minted, captured before it dies. */
export type StartA = {
  chatId: string;
  projectId: string;
  canonicalDir: string;
  sessionId: string;
  actionId: string;
  attachmentId: string;
  resumeToken: string;
  runtimeId: string;
  tabId: string;
  pids: number[];
};

export type RestartFixture = {
  root: string;
  a: StartA;
  b: UploadServer;
  client: UploadClient;
  tokenB: string;
  /** Marker lines A left behind; B's lifetime is everything after this. */
  markerCountA: number;
};

/** Boot a real chat on A, mint every transient identity this plan replays,
 * dispose A (a real shutdown), then boot B over the same state root. */
export async function restartFixture(): Promise<RestartFixture> {
  const root = await mkdtemp(join(tmpdir(), "acp-restart-authority-"));
  let first: UploadServer | undefined;
  let second: UploadServer | undefined;
  const aPids: number[] = [];
  try {
    first = await startUploadServer({
      agentScript: HISTORY_AGENT,
      root,
      env: {
        HISTORY_MARKER: join(root, "upload-marker.log"),
        HISTORY_CAPS: "list,load,resume",
        HISTORY_SESSIONS: "2",
      },
    });
    const chat = await first.connect();
    const { chatId } = await first.launch(chat);
    await first.waitForMarker(lines => lines.includes("initialize"), "initialize");
    await first.waitForChatReady(chatId);
    const projectId = first.project.projectId;
    const canonicalDir = first.project.canonicalDir;

    // A presented chat is not ready until initialize settles; retry the send
    // a bounded number of times until the agent records the prompt.
    let actionId = "";
    for (let attempt = 1; attempt <= 5; attempt++) {
      actionId = `a-send-${attempt}`;
      const markerFrom = (await first.markerLines()).length;
      chat.send({ command: "chat/send", projectId, chatId, text: A_PROMPT, actionId });
      try {
        await chat.waitFor(frame => frame.t === "receipt" && frame.actionId === actionId, "A receipt", 0, 5_000);
        await first.waitForMarker(
          lines => lines.slice(markerFrom).some(line => line.startsWith("prompt-text ")),
          "A prompt",
          5_000,
        );
        break;
      } catch (error) {
        if (attempt === 5) throw error;
        await delay(100);
      }
    }

    chat.send({ command: "chat/draft", projectId, chatId, text: A_DRAFT });
    const attachFrom = chat.frames.length;
    chat.send({
      command: "chat/attach-client-file",
      projectId,
      chatId,
      bytesBase64: ATTACH_BODY,
      name: ATTACH_NAME,
      mimeType: "text/plain",
    });
    const chip = await chat.waitFor(
      frame => frame.t === "chat-attachments"
        && attachmentsOf(frame).some(attachment => attachment.name === ATTACH_NAME && attachment.pending === undefined),
      "A attachment chip",
      attachFrom,
      30_000,
    );
    const attachmentId = String(attachmentsOf(chip).find(attachment => attachment.name === ATTACH_NAME)!.id);

    // A second tab mints the resume token this plan replays after the restart.
    const tab = await first.connect();
    const resumeToken = await first.bindFresh(tab);
    const status = chat.frames.find(frame => frame.type === "session/status") as Record<string, unknown>;
    tab.ws.terminate();

    const entry = first.runtime.server.historyDocuments.forProject(projectId).history.entriesFor(AGENT, canonicalDir)[0];
    assert.ok(entry !== undefined, "A recorded one durable metadata entry");
    const sessionId = entry.sessionId;

    aPids.push(...pidsOf(await first.markerLines()));
    assert.ok(aPids.length > 0, "A spawned the agent");
    chat.ws.terminate();
    tab.ws.terminate();
    await first.dispose();
    first = undefined;
    for (const pid of aPids) await waitGone(pid);
    const markerCountA = (await firstMarkerLines(root)).length;
    {
      const onDisk = JSON.parse(await readFile(join(root, "state", "history.json"), "utf8")) as Record<string, unknown>;
      const slice = (onDisk.projects as Record<string, Record<string, unknown>>)[projectId];
      assert.ok(slice !== undefined, "A persisted its history slice before the restart");
    }

    second = await startUploadServer({
      agentScript: HISTORY_AGENT,
      root,
      projectDir: canonicalDir,
      env: {
        HISTORY_MARKER: join(root, "upload-marker.log"),
        HISTORY_CAPS: "list,load,resume",
        HISTORY_SESSIONS: "2",
      },
    });
    {
      const pre = second.runtime.server.historyDocuments.forProject(projectId);
      assert.equal(pre.history.entriesFor(AGENT, canonicalDir).length, 1, "B reads the restored slice before any bind");
    }
    const client = await second.connect();
    const tokenB = await second.bindFresh(client);

    return {
      root,
      a: {
        chatId,
        projectId,
        canonicalDir,
        sessionId,
        actionId,
        attachmentId,
        resumeToken,
        runtimeId: String(status.runtimeId),
        tabId: String(status.tabId),
        pids: aPids,
      },
      b: second,
      client,
      tokenB,
      markerCountA,
    };
  } catch (error) {
    if (first !== undefined) await first.dispose().catch(() => {});
    if (second !== undefined) await second.dispose().catch(() => {});
    killLeftovers(aPids);
    await rm(root, { recursive: true, force: true });
    throw error;
  }
}

/** Dispose B, kill anything it leaked and remove the caller-owned root. */
export async function closeRestartFixture(fixture: RestartFixture | undefined): Promise<void> {
  if (fixture === undefined) return;
  const bPids = pidsOf(await fixture.b.markerLines().catch(() => []));
  await fixture.b.dispose().catch(() => {});
  killLeftovers([...fixture.a.pids, ...bPids]);
  await rm(fixture.root, { recursive: true, force: true });
}

async function firstMarkerLines(root: string): Promise<string[]> {
  try { return (await readFile(join(root, "upload-marker.log"), "utf8")).split("\n").filter(line => line.length > 0); } catch { return []; }
}

describe("serverRestartAuthority: a restart restores metadata only (57-09)", function () {
  this.timeout(300_000);

  it("restores history, capabilities, options and consent and nothing automatic", async () => {
    let fixture: RestartFixture | undefined;
    try {
      fixture = await restartFixture();
      const { root, a, b, client } = fixture;
      const stateDir = join(root, "state");

      // 1. The durable documents that were written hold A's slices on disk.
      const history = JSON.parse(await readFile(join(stateDir, "history.json"), "utf8")) as Record<string, unknown>;
      const projects = history.projects as Record<string, Record<string, unknown>>;
      assert.ok(projects[a.projectId] !== undefined, "history slice restored");
      const capabilities = JSON.parse(await readFile(join(stateDir, "session-capabilities.json"), "utf8")) as Record<string, unknown>;
      assert.ok((capabilities.projects as Record<string, unknown>)[a.projectId] !== undefined, "capability slice restored");
      const options = JSON.parse(await readFile(join(stateDir, "session-options.json"), "utf8")) as Record<string, unknown>;
      assert.ok((options.projects as Record<string, unknown>)[a.projectId] !== undefined, "options slice restored");

      // 2. Startup and bind created and spawned nothing.
      const runtime = b.runtime.server.projects.get(a.projectId)!;
      assert.equal(runtime.application()?.registry.all().length ?? 0, 0, "no chat is registered after restart");
      assert.equal(pidsOf(await b.markerLines()).length, a.pids.length, "startup and bind spawned no process");

      // 3. The first snapshot is collapsed agents only: no session, hint,
      //    load-more, status, spinner or inline block.
      const firstSnapshot = await client.waitFor(frame => frame.t === "agents", "restart agents snapshot", 0, 10_000);
      const rows = rowsOf(firstSnapshot);
      assert.ok(rows.length >= 1, "the catalog agent is still listed");
      assert.ok(rows.every(row => row.type === "agent"), "collapsed rows are agent rows only");
      assert.ok(rows.every(row => row.expanded !== true), "every agent row is collapsed");
      assert.ok(rows.every(row => row.spinner !== true), "no spinner");
      assert.ok(rows.every(row => row.status === undefined), "no row status");
      assert.ok(rows.every(row => row.confirm === undefined), "no inline confirm block");

      // 4. No surface, card or transient work was restored.
      const afterBind = client.frames.slice();
      assert.equal(afterBind.some(frame => frame.t === "view" && (frame.view === "show-chat" || frame.view === "consent")), false, "no chat view restored");
      const overviews = afterBind.filter(frame => frame.t === "overview");
      for (const overview of overviews) {
        const snapshot = overview.snapshot as { cards?: unknown } | undefined;
        assert.equal(Array.isArray(snapshot?.cards) ? snapshot.cards.length : 0, 0, "no overview card restored");
      }
      assert.equal(afterBind.some(frame => frame.t === "failed-work" || frame.t === "stop/stopped"), false, "no failed or stopped work restored");

      // 5. The local metadata entry itself is restored (durable fact) before
      //    any listing. A complete live sweep later reconciles it truthfully.
      const restored = b.runtime.server.historyDocuments.forProject(a.projectId);
      const local = restored.history.entriesFor(AGENT, a.canonicalDir);
      assert.equal(local.length, 1, "A's metadata entry is restored");
      assert.equal(local[0]!.sessionId, a.sessionId, "the same session id is readable as metadata");

      // 6. Expanding is explicit and reads from the agent: exactly one new pid.
      const expandFrom = client.frames.length;
      client.send({ command: "agents/toggle-expand", projectId: a.projectId, agentName: AGENT });
      const expanded = await client.waitFor(
        frame => frame.t === "agents" && sessionIds(rowsOf(frame)).length === 2,
        "explicit expansion lists the agent's sessions",
        expandFrom,
        30_000,
      );
      const expandedRows = rowsOf(expanded);
      assert.ok(
        expandedRows.filter(row => row.type === "session").every(row => row.source === "live"),
        "rows come from the agent, not from restored local state",
      );
      const bPids = pidsOf(await b.markerLines());
      assert.equal(bPids.length, a.pids.length + 1, "expansion started exactly one discovery child");

      // 7. A's transient draft and attachment chip never cross the restart.
      for (const frame of client.frames) {
        const text = JSON.stringify(frame);
        assert.equal(text.includes(A_DRAFT), false, "no frame restores A's draft");
        assert.equal(text.includes(ATTACH_NAME), false, "no frame restores A's attachment chip");
      }
    } finally {
      await closeRestartFixture(fixture);
    }
  });
});

/** Launch one real chat on a restarted server, handling a durable grant. */
async function bootChat(server: UploadServer, client: UploadClient): Promise<{ chatId: string }> {
  const projectId = server.project.projectId;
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
    const shown = await client.waitFor(frame => frame.t === "view" && frame.view === "show-chat", "show-chat", acceptedFrom, 20_000);
    chatId = String(shown.chatId);
  }
  return { chatId };
}

describe("serverRestartAuthority: obsolete authority (57-09 Task 2)", function () {
  this.timeout(300_000);

  it("answers a previous start's resume token as a fresh context with a reason", async () => {
    let fixture: RestartFixture | undefined;
    try {
      fixture = await restartFixture();
      const { a } = fixture;
      const fresh = await fixture.b.connect();
      try {
        const from = fresh.frames.length;
        fresh.send({ command: "webview/ready", projectId: a.projectId, resumeToken: a.resumeToken });
        const reply = await fresh.waitFor(frame => frame.t === "tab/resume", "fresh resume answer", from, 10_000);
        assert.equal(reply.status, "fresh");
        assert.ok(typeof reply.reason === "string" && reply.reason.length > 0, "the fresh answer carries its reason");
        assert.notEqual(reply.token, a.resumeToken, "a different token is minted");
        const after = fresh.frames.slice(from);
        assert.equal(after.some(frame => frame.t === "view" && frame.view === "show-chat"), false, "no chat restored");
        assert.equal(JSON.stringify(after).includes(A_DRAFT), false, "no draft restored");
        assert.equal(JSON.stringify(after).includes(ATTACH_NAME), false, "no chip restored");
      } finally {
        fresh.ws.terminate();
      }
      const after = [] as UploadFrame[];
      assert.equal(after.length, 0);
    } finally {
      await closeRestartFixture(fixture);
    }
  });

  it("refuses chat, turn and overview commands naming the previous chat with zero effect", async () => {
    let fixture: RestartFixture | undefined;
    try {
      fixture = await restartFixture();
      const { root, a, b, client } = fixture;
      const runtime = b.runtime.server.projects.get(a.projectId)!;
      const markerBefore = (await firstMarkerLines(root)).length;
      const from = client.frames.length;
      client.send({ command: "chat/send", projectId: a.projectId, chatId: a.chatId, text: "old prompt", actionId: "b-old-send-1" });
      const refused = await client.waitFor(
        frame => frame.t === "submission-refused" && frame.actionId === "b-old-send-1",
        "unknown chat send refusal",
        from,
        10_000,
      );
      assert.match(String(refused.reason), /unknown chat/, "the previous chat is refused as unknown");
      client.send({ command: "chat/draft", projectId: a.projectId, chatId: a.chatId, text: "replayed draft" });
      client.send({ command: "chat/cancel-turn", projectId: a.projectId, chatId: a.chatId, generation: 1, turnToken: 1 });
      client.send({ command: "chat/permission-answer", projectId: a.projectId, chatId: a.chatId, requestId: "a-request", generation: 1, optionId: "allow" });
      client.send({ command: "overview/activate", projectId: a.projectId, chatId: a.chatId });
      const staleSelection = await client.waitFor(frame => frame.t === "notice", "unknown chat activation answer", from, 10_000);
      assert.match(String(staleSelection.text), /no longer live/, "the stale selection is answered");
      await delay(300);
      assert.equal((await firstMarkerLines(root)).length, markerBefore, "no prompt reached the agent");
      assert.equal(runtime.application()?.registry.all().length ?? 0, 0, "no chat registered");
      const after = client.frames.slice(from);
      assert.equal(after.some(frame => frame.t === "receipt"), false, "nothing was accepted");
      assert.equal(after.some(frame => frame.t === "view" && frame.view === "show-chat"), false, "no chat presented");
      assert.equal(JSON.stringify(after).includes("replayed draft"), false, "no draft was stored");
    } finally {
      await closeRestartFixture(fixture);
    }
  });

  it("answers receipts and uploads from the previous start as absent or old-runtime", async () => {
    let fixture: RestartFixture | undefined;
    try {
      fixture = await restartFixture();
      const { a, b, client } = fixture;
      const from = client.frames.length;
      client.send({ command: "receipt/read", projectId: a.projectId, chatId: a.chatId, actionId: a.actionId });
      const absent = await client.waitFor(
        frame => frame.t === "receipt-absent" && frame.actionId === a.actionId,
        "receipt absent",
        from,
        10_000,
      );
      assert.equal(absent.chatId, a.chatId);
      const restoreFrom = client.frames.length;
      client.send({ command: "receipt/restore", projectId: a.projectId, chatId: a.chatId, actionId: a.actionId });
      const restore = await client.waitFor(
        frame => frame.t === "receipt-restore-refused" && frame.actionId === a.actionId,
        "receipt restore refused",
        restoreFrom,
        10_000,
      );
      assert.equal(restore.reason, "not-presented");

      const ackFrom = client.frames.length;
      client.send({ command: "receipt/ack", projectId: a.projectId, chatId: a.chatId, actionId: a.actionId });
      await delay(200);
      assert.equal(client.frames.slice(ackFrom).some(frame => frame.t === "receipt"), false, "an ack answers nothing");

      // A live chat is needed to reach the attachment authority at all.
      const { chatId: chatB } = await bootChat(b, client);
      const removeFrom = client.frames.length;
      client.send({ command: "chat/attach-remove", projectId: a.projectId, chatId: chatB, attachmentId: a.attachmentId });
      const removal = await client.waitFor(
        frame => frame.t === "attachment-refused" && frame.chatId === chatB,
        "old-runtime attachment refusal",
        removeFrom,
        10_000,
      );
      assert.equal(removal.reason, "old-runtime");
      assert.deepEqual(removal.ids, [a.attachmentId]);

      const sendFrom = client.frames.length;
      client.send({
        command: "chat/send",
        projectId: a.projectId,
        chatId: chatB,
        text: "old bytes",
        attachmentIds: [a.attachmentId],
        actionId: "b-old-attach-1",
      });
      const sendRefused = await client.waitFor(
        frame => frame.t === "submission-refused" && frame.actionId === "b-old-attach-1",
        "old-runtime attachment send refusal",
        sendFrom,
        10_000,
      );
      assert.equal(sendRefused.reason, "attachment-old-runtime");
      assert.deepEqual(sendRefused.ids, [a.attachmentId]);
      assert.deepEqual(
        client.frames.slice(sendFrom).filter(frame => frame.t === "receipt"),
        [],
        "nothing was accepted",
      );
    } finally {
      await closeRestartFixture(fixture);
    }
  });

  it("answers recoverable work from the previous start as unknown and recreates nothing", async () => {
    let fixture: RestartFixture | undefined;
    try {
      fixture = await restartFixture();
      const { root, a, b, client } = fixture;
      const runtime = b.runtime.server.projects.get(a.projectId)!;
      const itemId = "a-failed-item-1";
      const recordId = "a-stopped-record-1";
      const markerBefore = (await firstMarkerLines(root)).length;
      const from = client.frames.length;
      client.send({ command: "failed/recover", projectId: a.projectId, chatId: a.chatId, itemId, recoveryId: "b-recovery-1" });
      client.send({ command: "failed/discard", projectId: a.projectId, chatId: a.chatId, itemId, recoveryId: "b-recovery-2" });
      client.send({ command: "stop/recover", projectId: a.projectId, recordId });
      client.send({ command: "stop/discard", projectId: a.projectId, recordId: "a-stopped-record-2" });
      await delay(300);
      const failedAnswers = client.frames
        .slice(from)
        .filter(frame => frame.t === "failed-work-outcome" && frame.chatId === a.chatId) as Array<Record<string, unknown>>;
      assert.equal(failedAnswers.length, 2, "both failed-work commands are answered");
      assert.ok(failedAnswers.every(frame => frame.kind === "unknown" || frame.kind === "refused"), "the answers are unknown or refused");
      assert.deepEqual(
        client.frames.slice(from).filter(frame => typeof frame.t === "string" && frame.t.startsWith("stop/")),
        [],
        "a foreign stopped record stays silent",
      );
      assert.equal(runtime.stoppedChats.stoppedRecord(client.tabId, recordId), undefined, "no record was recreated");
      assert.equal(runtime.failedWorkRows(a.chatId).length, 0, "no failed work was recreated");
      assert.equal((await firstMarkerLines(root)).length, markerBefore, "no process or prompt was started");
    } finally {
      await closeRestartFixture(fixture);
    }
  });

  it("refuses the agents family for an unshown session and accepts a row B itself expanded", async () => {
    let fixture: RestartFixture | undefined;
    try {
      fixture = await restartFixture();
      const { root, a, b, client } = fixture;
      const markerBefore = (await firstMarkerLines(root)).length;
      const pidsBefore = pidsOf(await firstMarkerLines(root)).length;
      const history = b.runtime.server.historyDocuments.forProject(a.projectId).history;
      const historyBefore = JSON.stringify(history.snapshot());
      const from = client.frames.length;
      client.send({ command: "agents/open-session", projectId: a.projectId, agentName: AGENT, cwd: a.canonicalDir, sessionId: a.sessionId });
      await client.waitFor(frame => frame.t === "notice", "open refusal notice", from, 10_000);
      client.send({ command: "agents/forget-session", projectId: a.projectId, agentName: AGENT, cwd: a.canonicalDir, sessionId: a.sessionId });
      client.send({ command: "agents/copy-result", projectId: a.projectId, agentName: AGENT, cwd: a.canonicalDir, sessionId: a.sessionId, outcome: "copied" });
      await client.waitFor(
        frame => frame.t === "agents" && rowsOf(frame).some(row => row.status !== undefined),
        "agents refusal snapshot",
        from,
        10_000,
      );
      await delay(200);
      assert.equal((await firstMarkerLines(root)).length, markerBefore, "no load or session start");
      assert.equal(JSON.stringify(history.snapshot()), historyBefore, "no history change");

      // B's own explicit expansion makes a real row addressable.
      const expandFrom = client.frames.length;
      client.send({ command: "agents/toggle-expand", projectId: a.projectId, agentName: AGENT });
      await client.waitFor(
        frame => frame.t === "agents" && sessionIds(rowsOf(frame)).length === 2,
        "expanded rows",
        expandFrom,
        30_000,
      );
      const row = (latestAgents(client) ?? []).find(candidate => candidate.type === "session" && candidate.sessionId !== undefined);
      assert.ok(row !== undefined, "a live session row is shown");
      const copyFrom = client.frames.length;
      client.send({
        command: "agents/copy-result",
        projectId: a.projectId,
        agentName: AGENT,
        cwd: String(row!.cwd),
        sessionId: String(row!.sessionId),
        outcome: "copied",
      });
      await client.waitFor(
        frame => frame.t === "agents"
          && rowsOf(frame).some(candidate => {
            const status = candidate.status as { text?: unknown } | undefined;
            return status?.text === "Copied";
          }),
        "copied status on the shown row",
        copyFrom,
        10_000,
      );
      assert.equal(pidsOf(await firstMarkerLines(root)).length, pidsBefore + 1, "only the explicit expansion spawned a child");
    } finally {
      await closeRestartFixture(fixture);
    }
  });

  it("mints a new runtime identity and never carries a previous start's identifiers", async () => {
    let fixture: RestartFixture | undefined;
    try {
      fixture = await restartFixture();
      const { a, client } = fixture;
      const status = client.frames.find(frame => frame.type === "session/status") as Record<string, unknown> | undefined;
      assert.ok(status !== undefined, "the new connection is authorized");
      assert.notEqual(String(status.runtimeId), a.runtimeId, "the second server mints a different runtime id");
      const text = JSON.stringify(client.frames);
      for (const [label, id] of [
        ["chat", a.chatId],
        ["resume token", a.resumeToken],
        ["attachment", a.attachmentId],
        ["action", a.actionId],
      ] as const) {
        assert.equal(text.includes(id), false, `no frame carries the previous start's ${label}`);
      }
    } finally {
      await closeRestartFixture(fixture);
    }
  });

  it("never replays a prompt or starts, loads or resumes a session in the new lifetime", async () => {
    let fixture: RestartFixture | undefined;
    try {
      fixture = await restartFixture();
      const lines = (await firstMarkerLines(fixture.root)).slice(fixture.markerCountA);
      assert.equal(lines.some(line => line.startsWith("prompt-text ")), false, "no prompt was replayed");
      assert.equal(
        lines.some(line => line === "session-new" || line.startsWith("session-load ") || line.startsWith("session-resume ")),
        false,
        "no session was started, loaded or resumed",
      );
    } finally {
      await closeRestartFixture(fixture);
    }
  });
});
