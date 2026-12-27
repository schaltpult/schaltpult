// 57-08 (HIST-07): the copy and forget session-row actions over the real
// WebSocket channel. The page reports an observed clipboard outcome; the host
// echoes it as that row's status. Forget is local-only: it removes exactly one
// local metadata entry, stops no live work and never issues session/delete.
import assert from "node:assert/strict";
import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { forgetConfirmation } from "../src/sessionTree/model.js";
import {
  startUploadServer,
  type UploadClient,
  type UploadFrame,
  type UploadServer,
} from "./support/uploadServerHarness.js";
import { delay } from "./support/ticks.js";

const HISTORY_AGENT = join(process.cwd(), "test/support/historyAgent.ts");
const AGENT = "smoke";

function rowsOf(frame: UploadFrame): Array<Record<string, unknown>> {
  const snapshot = frame.snapshot as { rows?: unknown } | undefined;
  return Array.isArray(snapshot?.rows) ? snapshot!.rows as Array<Record<string, unknown>> : [];
}

function sessionIds(rows: Array<Record<string, unknown>>): string[] {
  return rows.filter(row => row.type === "session").map(row => String(row.sessionId));
}

function sessionRow(rows: Array<Record<string, unknown>>, sessionId: string): Record<string, unknown> | undefined {
  return rows.find(row => row.type === "session" && row.sessionId === sessionId);
}

type RowStatus = { tone?: unknown; text?: unknown };

function statusOf(rows: Array<Record<string, unknown>>, rowId: string): RowStatus | undefined {
  return rows.find(row => row.id === rowId)?.status as RowStatus | undefined;
}

function projectRuntime(server: UploadServer) {
  return server.runtime.server.projects.get(server.project.projectId)!;
}

function seedLocal(server: UploadServer, sessionId: string, title: string): void {
  projectRuntime(server).stores().history.upsert({
    agentName: AGENT,
    cwd: server.project.canonicalDir,
    sessionId,
    title,
  });
}

function seedPrompt(server: UploadServer, sessionId: string, text: string): void {
  projectRuntime(server).stores().prompts.record({ agentName: AGENT, cwd: server.project.canonicalDir, sessionId, text });
}

function savedPrompts(server: UploadServer): string[] {
  return projectRuntime(server).stores().prompts.list().map(prompt => prompt.text);
}

function storedSessionIds(server: UploadServer): string[] {
  return projectRuntime(server).stores().history
    .entriesFor(AGENT, server.project.canonicalDir)
    .map(entry => entry.sessionId);
}

function forgetCommand(server: UploadServer, sessionId: string, overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    command: "agents/forget-session",
    projectId: server.project.projectId,
    agentName: AGENT,
    cwd: server.project.canonicalDir,
    sessionId,
    ...overrides,
  };
}

/** Bind a tab, seed local metadata, expand and wait for `wanted` rows. */
async function expandLocal(
  server: UploadServer,
  client: UploadClient,
  seeds: Array<[string, string]>,
  wanted: string[],
): Promise<UploadFrame> {
  await server.bindFresh(client);
  for (const [sessionId, title] of seeds) seedLocal(server, sessionId, title);
  const from = client.frames.length;
  client.send({ command: "agents/toggle-expand", projectId: server.project.projectId, agentName: AGENT });
  return client.waitFor(
    frame => frame.t === "agents" && wanted.every(id => sessionIds(rowsOf(frame)).includes(id)),
    `local rows ${wanted.join(",")}`,
    from,
    30_000,
  );
}

async function trafficCommand(client: UploadClient, envelope: Record<string, unknown>, label: string): Promise<Record<string, unknown>> {
  const from = client.frames.length;
  client.send(envelope);
  const frame = await client.waitFor(candidate => candidate.t === "traffic", label, from, 30_000);
  return frame as Record<string, unknown>;
}


/** Retry a prompt until the agent records it: the aggregate is ready a beat
 * after the agent's initialize, and a too-early prompt is refused locally. */
async function promptUntilRecorded(
  server: UploadServer,
  client: UploadClient,
  chatId: string,
  text: string,
): Promise<void> {
  const deadline = Date.now() + 20_000;
  while (Date.now() < deadline) {
    client.send({ command: "chat/draft", projectId: server.project.projectId, chatId, text });
    client.send({ command: "chat/send", projectId: server.project.projectId, chatId, text });
    const settle = Date.now() + 500;
    while (Date.now() < settle) {
      if ((await server.markerLines()).some(line => line.includes(`prompt-text ${text}`))) return;
      await delay(50);
    }
  }
  throw new Error(`the agent never recorded the prompt ${text}`);
}

const STATIC_SCAN_ROOTS = ["src/server", "src/webapp"];
const STATIC_SCAN_FILES = ["src/chat/historyStore.ts", "src/host/historyCommands.ts"];

async function sourceFiles(dir: string, out: string[]): Promise<void> {
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) await sourceFiles(path, out);
    else if (entry.name.endsWith(".ts")) out.push(path);
  }
}

describe("serverAgentsRowActions: copy and forget over the real channel (57-08)", function () {
  this.timeout(240_000);

  it("a copy result becomes the session row's status and a stale one lands on the agent row", async () => {
    const root = await mkdtemp(join(tmpdir(), "acp-row-actions-"));
    let server: UploadServer | undefined;
    try {
      server = await startUploadServer({
        agentScript: HISTORY_AGENT,
        root,
        env: {
          HISTORY_MARKER: join(root, "upload-marker.log"),
          HISTORY_CAPS: "load,resume",
          HISTORY_SESSIONS: "0",
        },
      });
      const client = await server.connect();
      const listed = await expandLocal(server, client, [["local-1", "Saved one"]], ["local-1"]);
      const projectId = server.project.projectId;
      const cwd = server.project.canonicalDir;
      assert.equal(sessionRow(rowsOf(listed), "local-1")?.source, "local");

      const failFrom = client.frames.length;
      client.send({ command: "agents/copy-result", projectId, agentName: AGENT, cwd, sessionId: "local-1", outcome: "copy-failed" });
      const failed = await client.waitFor(
        frame => frame.t === "agents" && statusOf(rowsOf(frame), `session:${AGENT}:${cwd}:local-1`)?.text === "Copy failed.",
        "the copy-failed row status",
        failFrom,
        30_000,
      );
      assert.equal(statusOf(rowsOf(failed), `session:${AGENT}:${cwd}:local-1`)?.tone, "error");

      const copiedFrom = client.frames.length;
      client.send({ command: "agents/copy-result", projectId, agentName: AGENT, cwd, sessionId: "local-1", outcome: "copied" });
      const copied = await client.waitFor(
        frame => frame.t === "agents" && statusOf(rowsOf(frame), `session:${AGENT}:${cwd}:local-1`)?.text === "Copied",
        "the copied row status",
        copiedFrom,
        30_000,
      );
      assert.equal(statusOf(rowsOf(copied), `session:${AGENT}:${cwd}:local-1`)?.tone, "info");

      const staleFrom = client.frames.length;
      client.send({ command: "agents/copy-result", projectId, agentName: AGENT, cwd, sessionId: "gone", outcome: "copied" });
      const stale = await client.waitFor(
        frame => frame.t === "agents" && statusOf(rowsOf(frame), `agent:${AGENT}`)?.text === "That session is no longer shown here.",
        "the stale copy status on the agent row",
        staleFrom,
        30_000,
      );
      assert.equal(statusOf(rowsOf(stale), `agent:${AGENT}`)?.tone, "error");
    } finally {
      await server?.dispose();
      await rm(root, { recursive: true, force: true });
    }
  });

  it("offers the inline forget confirmation on local rows only, and refuses a forget for a live row", async () => {
    const root = await mkdtemp(join(tmpdir(), "acp-row-annotate-"));
    let server: UploadServer | undefined;
    const liveRoot = join(root, "live");
    let liveServer: UploadServer | undefined;
    try {
      // Local source: the confirm is host-projected on every local row.
      server = await startUploadServer({
        agentScript: HISTORY_AGENT,
        root,
        env: { HISTORY_MARKER: join(root, "local.log"), HISTORY_CAPS: "load,resume", HISTORY_SESSIONS: "0" },
      });
      const localClient = await server.connect();
      const local = await expandLocal(server, localClient, [["local-1", "Saved one"]], ["local-1"]);
      const localRow = sessionRow(rowsOf(local), "local-1")!;
      assert.deepEqual(localRow.confirm, {
        kind: "forget",
        prompt: forgetConfirmation("Saved one"),
        facts: [],
        notes: [],
        confirmLabel: "Forget session",
        cancelLabel: "Cancel forget",
      });

      // Live source: a launched chat records capabilities + consent, so the
      // branch lists the agent's own sessions. Those rows never offer Forget.
      liveServer = await startUploadServer({
        agentScript: HISTORY_AGENT,
        root: liveRoot,
        env: { HISTORY_MARKER: join(liveRoot, "upload-marker.log"), HISTORY_CAPS: "list,load,resume", HISTORY_SESSIONS: "1", HISTORY_PAGE: "2" },
      });
      const seed = await liveServer.connect();
      await liveServer.launch(seed);
      const liveClient = await liveServer.connect();
      await liveServer.bindFresh(liveClient);
      const liveFrom = liveClient.frames.length;
      liveClient.send({ command: "agents/toggle-expand", projectId: liveServer.project.projectId, agentName: AGENT });
      const live = await liveClient.waitFor(
        frame => frame.t === "agents" && sessionIds(rowsOf(frame)).includes("hist-session-01"),
        "live session row",
        liveFrom,
        30_000,
      );
      const liveRow = sessionRow(rowsOf(live), "hist-session-01")!;
      assert.equal(liveRow.source, "live");
      assert.equal(liveRow.confirm, undefined, "a live row never offers Forget");

      const storedBefore = storedSessionIds(liveServer);
      const refuseFrom = liveClient.frames.length;
      liveClient.send(forgetCommand(liveServer, "hist-session-01"));
      await liveClient.waitFor(
        frame => frame.t === "agents" && statusOf(rowsOf(frame), `agent:${AGENT}`)?.text === "That session is no longer in local history for the selected folder.",
        "live-row forget refusal",
        refuseFrom,
        30_000,
      );
      assert.deepEqual(storedSessionIds(liveServer), storedBefore, "a live-row forget mutates nothing");
    } finally {
      await server?.dispose();
      await liveServer?.dispose();
      await rm(root, { recursive: true, force: true });
    }
  });

  it("a confirmed forget removes exactly that local entry and starts no work", async () => {
    const root = await mkdtemp(join(tmpdir(), "acp-row-forget-"));
    let server: UploadServer | undefined;
    try {
      server = await startUploadServer({
        agentScript: HISTORY_AGENT,
        root,
        env: { HISTORY_MARKER: join(root, "upload-marker.log"), HISTORY_CAPS: "load,resume", HISTORY_SESSIONS: "0" },
      });
      const client = await server.connect();
      await expandLocal(server, client, [["local-1", "One"], ["local-2", "Two"]], ["local-1", "local-2"]);
      const before = (await server.markerLines()).length;
      seedPrompt(server, "local-1", "sent before");

      const from = client.frames.length;
      client.send(forgetCommand(server, "local-1"));
      await client.waitFor(
        frame => frame.t === "agents" && !sessionIds(rowsOf(frame)).includes("local-1") && sessionIds(rowsOf(frame)).includes("local-2"),
        "the forgotten row leaves the snapshot",
        from,
        30_000,
      );
      assert.deepEqual(storedSessionIds(server), ["local-2"], "only the target entry is removed");
      assert.deepEqual(savedPrompts(server), ["sent before"], "the sent messages stay");
      assert.equal(projectRuntime(server).application()?.registry.all().length ?? 0, 0, "no chat or process is started");
      const after = (await server.markerLines()).slice(before);
      assert.equal(after.filter(line => line.startsWith("session-load") || line.startsWith("session-resume") || line === "session-new" || line.startsWith("prompt-text")).length, 0);
    } finally {
      await server?.dispose();
      await rm(root, { recursive: true, force: true });
    }
  });

  it("refuses a stale, forged, incomplete or unknown-agent forget with an answer and no mutation", async () => {
    const root = await mkdtemp(join(tmpdir(), "acp-row-stale-"));
    let server: UploadServer | undefined;
    try {
      server = await startUploadServer({
        agentScript: HISTORY_AGENT,
        root,
        env: { HISTORY_MARKER: join(root, "upload-marker.log"), HISTORY_CAPS: "load,resume", HISTORY_SESSIONS: "0" },
      });
      const client = await server.connect();
      await expandLocal(server, client, [["local-1", "One"]], ["local-1"]);

      // The entry left the store between display and click: the authority still
      // sees the current row, so the host's own existence check answers.
      projectRuntime(server).stores().history.forget(AGENT, server.project.canonicalDir, "local-1");
      const goneFrom = client.frames.length;
      client.send(forgetCommand(server, "local-1"));
      await client.waitFor(
        frame => frame.t === "agents" && statusOf(rowsOf(frame), `agent:${AGENT}`)?.text === "That session is no longer in local history for the selected folder.",
        "the stale forget status",
        goneFrom,
        30_000,
      );
      assert.deepEqual(storedSessionIds(server), [], "a stale forget mutates nothing");

      const forgeFrom = client.frames.length;
      client.send(forgetCommand(server, "local-1", { cwd: "/not/this/project" }));
      await client.waitFor(
        frame => frame.t === "agents" && statusOf(rowsOf(frame), `agent:${AGENT}`)?.text === "That session is no longer in local history for the selected folder.",
        "the forged-triple refusal",
        forgeFrom,
        30_000,
      );

      const incompleteFrom = client.frames.length;
      client.send({ command: "agents/forget-session", projectId: server.project.projectId, sessionId: "local-1" });
      await client.waitFor(frame => frame.t === "agents", "the incomplete triples answer", incompleteFrom, 30_000);
      assert.deepEqual(storedSessionIds(server), [], "an incomplete triple mutates nothing");

      const ghostFrom = client.frames.length;
      client.send(forgetCommand(server, "local-1", { agentName: "ghost" }));
      await client.waitFor(frame => frame.t === "agents", "the unknown-agent answer", ghostFrom, 30_000);
      assert.deepEqual(storedSessionIds(server), [], "an unknown agent mutates nothing");
    } finally {
      await server?.dispose();
      await rm(root, { recursive: true, force: true });
    }
  });

  it("forgets a session that is open in a live chat without stopping the chat", async () => {
    const root = await mkdtemp(join(tmpdir(), "acp-row-live-chat-"));
    let server: UploadServer | undefined;
    try {
      server = await startUploadServer({
        agentScript: HISTORY_AGENT,
        root,
        env: { HISTORY_MARKER: join(root, "upload-marker.log"), HISTORY_CAPS: "load,resume", HISTORY_SESSIONS: "0" },
      });
      const seed = await server.connect();
      const { chatId } = await server.launch(seed);
      await server.waitForMarker(lines => lines.includes("initialize"), "the launched agent", 30_000);
      await server.waitForChatReady(chatId);
      const runtime = projectRuntime(server);
      // Establish the session so the recorder writes the local metadata entry.
      await promptUntilRecorded(server, seed, chatId, "hello");
      await server.waitForMarker(lines => lines.includes("session-new"), "the live session", 30_000);
      const sessionId = runtime.application()!.registry.get(chatId)!.chat.state().sessionId!;

      const client = await server.connect();
      const listed = await expandLocal(server, client, [], [sessionId]);
      assert.equal(sessionRow(rowsOf(listed), sessionId)?.source, "local");

      const from = client.frames.length;
      client.send(forgetCommand(server, sessionId));
      await client.waitFor(frame => frame.t === "agents" && !sessionIds(rowsOf(frame)).includes(sessionId), "the forgotten live row leaves local metadata", from, 30_000);
      assert.equal(runtime.application()?.registry.get(chatId)?.chat.state().sessionId, sessionId, "the live chat keeps its session");
      assert.equal(storedSessionIds(server).includes(sessionId), false);

      // The chat still accepts work: a prompt reaches the same session.
      await promptUntilRecorded(server, seed, chatId, "still running");
      assert.equal(runtime.application()?.registry.get(chatId)?.chat.state().sessionId, sessionId, "the chat still runs");
    } finally {
      await server?.dispose();
      await rm(root, { recursive: true, force: true });
    }
  });

  it("never issues session/delete for a forget", async () => {
    const root = await mkdtemp(join(tmpdir(), "acp-row-no-delete-"));
    let server: UploadServer | undefined;
    try {
      server = await startUploadServer({
        agentScript: HISTORY_AGENT,
        root,
        env: { HISTORY_MARKER: join(root, "upload-marker.log"), HISTORY_CAPS: "load,resume", HISTORY_SESSIONS: "0" },
      });
      const client = await server.connect();
      await expandLocal(server, client, [["local-1", "One"]], ["local-1"]);
      const projectId = server.project.projectId;

      const enabled = await trafficCommand(client, { command: "traffic/enable", projectId, acknowledge: true }, "traffic enabled");
      assert.equal(enabled.enabled, true);

      const from = client.frames.length;
      client.send(forgetCommand(server, "local-1"));
      await client.waitFor(frame => frame.t === "agents" && !sessionIds(rowsOf(frame)).includes("local-1"), "forget applied", from, 30_000);

      const read = await trafficCommand(client, { command: "traffic/read", projectId }, "traffic read");
      const lines = Array.isArray(read.lines) ? read.lines as Array<Record<string, unknown>> : [];
      const forbidden = lines.filter(line => String(line.text ?? "").includes("session/delete") || String(line.text ?? "").includes("session.delete"));
      assert.deepEqual(forbidden, [], "no captured frame names session/delete");
      assert.equal(JSON.stringify(client.frames).includes("session/delete"), false);

      const files: string[] = [];
      for (const dir of STATIC_SCAN_ROOTS) await sourceFiles(join(process.cwd(), dir), files);
      for (const file of STATIC_SCAN_FILES) files.push(join(process.cwd(), file));
      for (const file of files) {
        const text = await readFile(file, "utf8");
        assert.equal(
          text.includes("session/delete") || text.includes("session.delete"),
          false,
          `${relative(process.cwd(), file)} never names session/delete`,
        );
      }
    } finally {
      await server?.dispose();
      await rm(root, { recursive: true, force: true });
    }
  });

  it("deletes a session at the agent for every tab, and not while a chat has it open", async () => {
    const root = await mkdtemp(join(tmpdir(), "acp-row-delete-"));
    let server: UploadServer | undefined;
    try {
      server = await startUploadServer({
        agentScript: HISTORY_AGENT,
        root,
        env: { HISTORY_MARKER: join(root, "upload-marker.log"), HISTORY_CAPS: "list,load,delete", HISTORY_SESSIONS: "2", HISTORY_PAGE: "10" },
      });
      const seed = await server.connect();
      await server.launch(seed);
      await server.waitForCapabilities();
      const projectId = server.project.projectId;
      const cwd = server.project.canonicalDir;
      const both = ["hist-session-01", "hist-session-02"];
      const first = await server.connect();
      await expandLocal(server, first, [["hist-session-02", "Saved"]], both);
      const second = await server.connect();
      const listed = await expandLocal(server, second, [], both);
      assert.equal(Array.isArray(sessionRow(rowsOf(listed), "hist-session-02")?.deletion), true);

      seedPrompt(server, "hist-session-01", "kept");
      seedPrompt(server, "hist-session-02", "deleted");
      const remove = (sessionId: string) => first.send({ command: "agents/delete-session", projectId, agentName: AGENT, cwd, sessionId });
      const marks = [first.frames.length, second.frames.length];
      remove("hist-session-02");
      const gone = (frame: UploadFrame): boolean => frame.t === "agents" && sessionIds(rowsOf(frame)).join() === "hist-session-01";
      await first.waitFor(frame => gone(frame) && statusOf(rowsOf(frame), `agent:${AGENT}`)?.text === "The agent deleted the session.", "the deleted row to go", marks[0], 30_000);
      await second.waitFor(gone, "the row to go in the other tab", marks[1], 30_000);
      assert.equal(first.frames.slice(marks[0]).some(frame => frame.t === "agents"
        && statusOf(rowsOf(frame), `session:${AGENT}:${cwd}:hist-session-02`)?.text === "Deleting…"), true);
      assert.equal(storedSessionIds(server).includes("hist-session-02"), false);
      assert.deepEqual(savedPrompts(server), ["kept"], "the messages sent in the deleted session go too");

      const openFrom = second.frames.length;
      second.send({ command: "agents/open-session", projectId, agentName: AGENT, cwd, sessionId: "hist-session-01" });
      await second.waitFor(frame => frame.t === "agents" && String(sessionRow(rowsOf(frame), "hist-session-01")?.label).includes("open in Chat"), "the open row", openFrom, 30_000);
      const refusedFrom = first.frames.length;
      remove("hist-session-01");
      await first.waitFor(frame => frame.t === "agents"
        && statusOf(rowsOf(frame), `session:${AGENT}:${cwd}:hist-session-01`)?.text === "Close this chat before you delete its session.", "the refusal", refusedFrom, 30_000);
      const deletions = (await server.markerLines()).filter(line => line.includes("session-delete"));
      assert.equal(deletions.length, 1);
      assert.match(deletions[0]!, /hist-session-02/);
    } finally {
      await server?.dispose();
      await rm(root, { recursive: true, force: true });
    }
  });

  it("a copy status survives only until the agent's next open, collapse or forget", async () => {
    const root = await mkdtemp(join(tmpdir(), "acp-row-lifecycle-"));
    let server: UploadServer | undefined;
    try {
      server = await startUploadServer({
        agentScript: HISTORY_AGENT,
        root,
        env: { HISTORY_MARKER: join(root, "upload-marker.log"), HISTORY_CAPS: "load,resume", HISTORY_SESSIONS: "0" },
      });
      // A launched chat records the capability cache so the row can reopen.
      const seed = await server.connect();
      const { chatId } = await server.launch(seed);
      await server.waitForMarker(lines => lines.includes("initialize"), "the launched agent", 30_000);
      await server.waitForChatReady(chatId);
      const client = await server.connect();
      await expandLocal(server, client, [["local-1", "One"]], ["local-1"]);
      const projectId = server.project.projectId;
      const cwd = server.project.canonicalDir;
      const rowId = `session:${AGENT}:${cwd}:local-1`;

      async function showCopied(): Promise<void> {
        const from = client.frames.length;
        client.send({ command: "agents/copy-result", projectId, agentName: AGENT, cwd, sessionId: "local-1", outcome: "copied" });
        await client.waitFor(
          frame => frame.t === "agents" && statusOf(rowsOf(frame), rowId)?.text === "Copied",
          "the Copied status",
          from,
          30_000,
        );
      }

      await showCopied();
      const openFrom = client.frames.length;
      client.send({ command: "agents/open-session", projectId, agentName: AGENT, cwd, sessionId: "local-1" });
      const opened = await client.waitFor(
        frame => frame.t === "agents" && String(sessionRow(rowsOf(frame), "local-1")?.label ?? "").includes("(open in Chat)"),
        "the open suffix",
        openFrom,
        30_000,
      );
      assert.equal(
        rowsOf(opened).some(row => (row.status as RowStatus | undefined)?.text === "Copied"),
        false,
        "an explicit open clears the copy status",
      );

      await showCopied();
      const collapseFrom = client.frames.length;
      client.send({ command: "agents/toggle-expand", projectId, agentName: AGENT });
      await client.waitFor(frame => frame.t === "agents" && sessionIds(rowsOf(frame)).length === 0, "collapsed", collapseFrom, 30_000);
      const expandFrom = client.frames.length;
      client.send({ command: "agents/toggle-expand", projectId, agentName: AGENT });
      const reexpanded = await client.waitFor(
        frame => frame.t === "agents" && sessionIds(rowsOf(frame)).includes("local-1"),
        "expanded again",
        expandFrom,
        30_000,
      );
      assert.equal(
        rowsOf(reexpanded).some(row => (row.status as RowStatus | undefined)?.text === "Copied"),
        false,
        "a collapse and re-expand never show a stale Copied",
      );

      await showCopied();
      const forgetFrom = client.frames.length;
      client.send(forgetCommand(server, "local-1"));
      await client.waitFor(frame => frame.t === "agents" && !sessionIds(rowsOf(frame)).includes("local-1"), "forgotten", forgetFrom, 30_000);
    } finally {
      await server?.dispose();
      await rm(root, { recursive: true, force: true });
    }
  });

  it("keeps only the later of two rapid copy results and answers a vanished row on the agent row", async () => {
    const root = await mkdtemp(join(tmpdir(), "acp-row-rapid-"));
    let server: UploadServer | undefined;
    try {
      server = await startUploadServer({
        agentScript: HISTORY_AGENT,
        root,
        env: { HISTORY_MARKER: join(root, "upload-marker.log"), HISTORY_CAPS: "load,resume", HISTORY_SESSIONS: "0" },
      });
      const client = await server.connect();
      await expandLocal(server, client, [["local-1", "One"]], ["local-1"]);
      const projectId = server.project.projectId;
      const cwd = server.project.canonicalDir;
      const rowId = `session:${AGENT}:${cwd}:local-1`;

      const rapidFrom = client.frames.length;
      client.send({ command: "agents/copy-result", projectId, agentName: AGENT, cwd, sessionId: "local-1", outcome: "copied" });
      client.send({ command: "agents/copy-result", projectId, agentName: AGENT, cwd, sessionId: "local-1", outcome: "copy-failed" });
      const later = await client.waitFor(
        frame => frame.t === "agents" && statusOf(rowsOf(frame), rowId)?.text === "Copy failed.",
        "the later copy status",
        rapidFrom,
        30_000,
      );
      assert.equal(
        rowsOf(later).filter(row => (row.status as RowStatus | undefined) !== undefined).length,
        1,
        "one status row for the later result",
      );

      const forgetFrom = client.frames.length;
      client.send(forgetCommand(server, "local-1"));
      await client.waitFor(frame => frame.t === "agents" && !sessionIds(rowsOf(frame)).includes("local-1"), "forgotten", forgetFrom, 30_000);
      const staleFrom = client.frames.length;
      client.send({ command: "agents/copy-result", projectId, agentName: AGENT, cwd, sessionId: "local-1", outcome: "copied" });
      await client.waitFor(
        frame => frame.t === "agents" && statusOf(rowsOf(frame), `agent:${AGENT}`)?.text === "That session is no longer shown here.",
        "the vanished-row status on the agent row",
        staleFrom,
        30_000,
      );
    } finally {
      await server?.dispose();
      await rm(root, { recursive: true, force: true });
    }
  });

  it("keeps row statuses per connection", async () => {
    const root = await mkdtemp(join(tmpdir(), "acp-row-tabs-"));
    let server: UploadServer | undefined;
    try {
      server = await startUploadServer({
        agentScript: HISTORY_AGENT,
        root,
        env: { HISTORY_MARKER: join(root, "upload-marker.log"), HISTORY_CAPS: "load,resume", HISTORY_SESSIONS: "0" },
      });
      const clientA = await server.connect();
      await expandLocal(server, clientA, [["local-1", "One"]], ["local-1"]);
      const clientB = await server.connect();
      await server.bindFresh(clientB);
      const cwd = server.project.canonicalDir;

      const from = clientA.frames.length;
      clientA.send({ command: "agents/copy-result", projectId: server.project.projectId, agentName: AGENT, cwd, sessionId: "local-1", outcome: "copied" });
      await clientA.waitFor(
        frame => frame.t === "agents" && statusOf(rowsOf(frame), `session:${AGENT}:${cwd}:local-1`)?.text === "Copied",
        "the copy status in this tab",
        from,
        30_000,
      );
      const leaked = clientB.frames.some(frame => frame.t === "agents"
        && rowsOf(frame).some(row => (row.status as RowStatus | undefined) !== undefined));
      assert.equal(leaked, false, "a status never crosses the connection boundary");
    } finally {
      await server?.dispose();
      await rm(root, { recursive: true, force: true });
    }
  });
});
