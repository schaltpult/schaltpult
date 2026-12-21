// 57-07 (HIST-06): the explicit reopen of a saved session over the real
// WebSocket channel and a real stdio ACP agent. Task 1 is the tracer: one
// open loads one session through one process with the overlay up and down,
// the chat is presented to the opening tab, the row gains its open suffix,
// and a second tab joins the same chat with zero RPC.
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  startUploadServer,
  type UploadClient,
  type UploadFrame,
  type UploadProject,
  type UploadServer,
} from "./support/uploadServerHarness.js";
import { startChildServer } from "./support/childServerHarness.js";
import { pidsOf } from "./support/serverWaits.js";
import { delay } from "./support/ticks.js";

const HISTORY_AGENT = join(process.cwd(), "test/support/historyAgent.ts");
const AGENT = "smoke";


async function waitForPidExit(pid: number, timeoutMs = 10_000): Promise<void> {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    try {
      process.kill(pid, 0);
    } catch {
      return;
    }
    await delay(25);
  }
  throw new Error(`pid ${pid} is still alive`);
}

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

function loadMoreRow(rows: Array<Record<string, unknown>>): Record<string, unknown> | undefined {
  return rows.find(row => row.type === "load-more");
}

/** Stop one chat through the shipped stop transaction (request → confirm). */
async function stopChat(server: UploadServer, client: UploadClient, chatId: string): Promise<void> {
  const projectId = server.project.projectId;
  const from = client.frames.length;
  client.send({ command: "overview/close-request", projectId, chatId });
  const answer = await client.waitFor(
    frame => (frame.t === "stop/decision" || frame.t === "stop/stopped") && frame.chatId === chatId,
    "stop decision",
    from,
    30_000,
  );
  if (answer.t === "stop/decision") {
    const confirmed = client.frames.length;
    client.send({ command: "overview/close-confirm", projectId, chatId });
    await client.waitFor(frame => frame.t === "stop/stopped" && frame.chatId === chatId, "stop stopped", confirmed, 30_000);
  }
}

/** Bind a fresh tab and expand the agent to its full listed set. */
async function expandAll(server: UploadServer, client: UploadClient): Promise<UploadFrame> {
  await server.bindFresh(client);
  const projectId = server.project.projectId;
  const from = client.frames.length;
  client.send({ command: "agents/toggle-expand", projectId, agentName: AGENT });
  await client.waitFor(frame => frame.t === "agents" && sessionIds(rowsOf(frame)).length === 2, "first page", from, 30_000);
  const moreFrom = client.frames.length;
  client.send({ command: "agents/load-more", projectId, agentName: AGENT });
  return client.waitFor(
    frame => frame.t === "agents"
      && sessionIds(rowsOf(frame)).length === 3
      && loadMoreRow(rowsOf(frame)) === undefined,
    "all listed sessions",
    moreFrom,
    30_000,
  );
}

function openCommand(project: UploadProject, sessionId: string): Record<string, unknown> {
  return {
    command: "agents/open-session",
    projectId: project.projectId,
    agentName: AGENT,
    cwd: project.canonicalDir,
    sessionId,
  };
}


function noticeTexts(frames: UploadFrame[]): string[] {
  return frames.filter(frame => frame.t === "notice").map(frame => String(frame.text ?? ""));
}

function statusTexts(rows: Array<Record<string, unknown>>): string[] {
  return rows
    .map(row => row.status as { text?: unknown } | undefined)
    .filter((status): status is { text?: unknown } => status !== undefined)
    .map(status => String(status.text ?? ""));
}

function projectRuntime(server: UploadServer) {
  return server.runtime.server.projects.get(server.project.projectId)!;
}

function chatIdOf(server: UploadServer): string | undefined {
  return projectRuntime(server).application()?.registry.all()[0]?.chatId;
}

/** Bind the tab and expand to the local rows, returning the snapshot that carries `sessionId`. */
async function showRows(server: UploadServer, client: UploadClient, sessionId: string): Promise<string> {
  const token = await server.bindFresh(client);
  const from = client.frames.length;
  client.send({ command: "agents/toggle-expand", projectId: server.project.projectId, agentName: AGENT });
  await client.waitFor(
    frame => frame.t === "agents" && sessionIds(rowsOf(frame)).includes(sessionId),
    "the saved session row",
    from,
    30_000,
  );
  return token;
}

/** Seed one local metadata row (the browser's local tier reads this store). */
function seedLocal(server: UploadServer, sessionId: string, title: string): void {
  projectRuntime(server).stores().history.upsert({
    agentName: AGENT,
    cwd: server.project.canonicalDir,
    sessionId,
    title,
  });
}

function storedSessionIds(server: UploadServer): string[] {
  return projectRuntime(server).stores().history
    .entriesFor(AGENT, server.project.canonicalDir)
    .map(entry => entry.sessionId);
}

describe("serverHistoryReopen: explicit reopen over the real channel (57-07)", function () {
  this.timeout(240_000);

  it("one open loads the session with the overlay, presents the chat, and a second tab joins it", async () => {
    const root = await mkdtemp(join(tmpdir(), "acp-history-reopen-"));
    let server: UploadServer | undefined;
    try {
      server = await startUploadServer({
        agentScript: HISTORY_AGENT,
        root,
        env: {
          HISTORY_MARKER: join(root, "upload-marker.log"),
          HISTORY_CAPS: "list,load,resume",
          HISTORY_SESSIONS: "3",
          HISTORY_PAGE: "2",
        },
      });
      // A real chat records the capability cache and the exact agent definition grant.
      const seed = await server.connect();
      const launched = await server.launch(seed);
      await server.waitForMarker(lines => lines.includes("initialize"), "seed initialize");
      await server.waitForChatReady(launched.chatId);
      await server.waitForCapabilities(AGENT);
      await stopChat(server, seed, launched.chatId);

      const clientA = await server.connect();
      const listed = await expandAll(server, clientA);
      assert.deepEqual(sessionIds(rowsOf(listed)).sort(), ["hist-session-01", "hist-session-02", "hist-session-03"]);
      assert.equal(String(sessionRow(rowsOf(listed), "hist-session-01")?.label ?? "").includes("(open in Chat)"), false);

      const from = clientA.frames.length;
      clientA.send(openCommand(server.project, "hist-session-01"));

      // The opening tab gets the chat view with the overlay up, then the live
      // overlay transition pair, then the overlay down.
      const view = await clientA.waitFor(
        frame => frame.t === "view" && frame.view === "show-chat",
        "the opening tab's chat",
        from,
        30_000,
      );
      assert.equal(view.loadInProgress, true, "the view frame carries the load overlay");
      assert.equal(typeof view.loadLabel, "string");
      assert.ok(String(view.loadLabel).length > 0, "the overlay carries a host label");
      const chatId = String(view.chatId);
      await clientA.waitFor(
        frame => frame.t === "load/overlay" && frame.chatId === chatId && frame.up === true,
        "overlay up",
        from,
        30_000,
      );
      const down = await clientA.waitFor(
        frame => frame.t === "load/overlay" && frame.chatId === chatId && frame.up === false,
        "overlay down",
        from,
        30_000,
      );
      assert.equal(down.label, null, "the lifted overlay carries no label");

      const suffix = await clientA.waitFor(
        frame => frame.t === "agents"
          && String(sessionRow(rowsOf(frame), "hist-session-01")?.label ?? "").includes("(open in Chat)"),
        "the open suffix",
        from,
        30_000,
      );
      assert.ok(suffix.t === "agents");

      const lines = await server.markerLines();
      assert.deepEqual(
        lines.filter(line => line === "session-load hist-session-01"),
        ["session-load hist-session-01"],
        "exactly one load for the reopen",
      );
      assert.equal(lines.filter(line => line === "session-new").length, 0, "a reopen never creates a session");
      const runtime = server.runtime.server.projects.get(server.project.projectId)!;
      assert.equal(runtime.application()?.registry.all().length, 1, "one chat for the session");

      // A second tab opening the same session joins the same chat: no RPC, no
      // process, same chatId.
      const clientB = await server.connect();
      await expandAll(server, clientB);
      const pidsBefore = pidsOf(await server.markerLines()).length;
      const loadsBefore = (await server.markerLines()).filter(line => line.startsWith("session-load")).length;
      const joinFrom = clientB.frames.length;
      clientB.send(openCommand(server.project, "hist-session-01"));
      // A fresh tab of the bound project already presents the live chat (the
      // shipped re-ready rule); the open is a zero-RPC join of that same chat.
      const presented = clientB.frames
        .filter(frame => frame.t === "view" && frame.view === "show-chat")
        .at(-1);
      assert.ok(presented !== undefined, "the second tab presents a chat");
      assert.equal(String(presented!.chatId), chatId, "both tabs present the one chat");
      await delay(500);
      assert.equal(
        clientB.frames.slice(joinFrom).some(frame => frame.t === "view"),
        false,
        "a join switches no surface",
      );
      assert.equal(pidsOf(await server.markerLines()).length, pidsBefore, "no second process");
      assert.equal(
        (await server.markerLines()).filter(line => line.startsWith("session-load")).length,
        loadsBefore,
        "no second load request",
      );
    } finally {
      await server?.dispose().catch(() => {});
      await rm(root, { recursive: true, force: true });
    }
  });
});

/** Seed one real chat (capabilities + consent), stop it, then seed a local row. */
async function startStored(
  root: string,
  env: Record<string, string>,
  options: { sessions?: string; seed?: string } = {},
): Promise<{ server: UploadServer; client: UploadClient }> {
  const server = await startUploadServer({
    agentScript: HISTORY_AGENT,
    root,
    env: {
      HISTORY_MARKER: join(root, "upload-marker.log"),
      HISTORY_CAPS: "list,load,resume",
      ...(options.sessions === undefined ? {} : { HISTORY_SESSIONS: options.sessions }),
      ...env,
    },
  });
  const seed = await server.connect();
  const launched = await server.launch(seed);
  await server.waitForMarker(lines => lines.includes("initialize"), "seed initialize");
  await server.waitForChatReady(launched.chatId);
  // The marker only proves the request arrived; stopping before the host has
  // recorded the capabilities leaves the saved row "not known yet" and the
  // reopen refused as unsupported.
  await server.waitForCapabilities(AGENT);
  await stopChat(server, seed, launched.chatId);
  seed.ws.close();
  if (options.seed !== undefined) seedLocal(server, options.seed, "Saved session");
  const client = await server.connect();
  return { server, client };
}

describe("serverHistoryReopen: outcome matrix (57-07 Task 2)", function () {
  this.timeout(240_000);


  it("HIST-06: a forged open for an unsupported row answers the unsupported status with no RPC", async () => {
    const root = await mkdtemp(join(tmpdir(), "acp-reopen-unsupported-"));
    let server: UploadServer | undefined;
    try {
      server = await startUploadServer({
        agentScript: HISTORY_AGENT,
        root,
        env: {
          HISTORY_MARKER: join(root, "upload-marker.log"),
          HISTORY_CAPS: "list",
          HISTORY_SESSIONS: "3",
        },
      });
      const seed = await server.connect();
      const launched = await server.launch(seed);
      await server.waitForMarker(lines => lines.includes("initialize"), "seed initialize");
      await server.waitForChatReady(launched.chatId);
      await server.waitForCapabilities(AGENT);
      await stopChat(server, seed, launched.chatId);
      const client = await server.connect();
      await expandAll(server, client);
      const rows = rowsOf(client.frames.filter(frame => frame.t === "agents").at(-1)!);
      assert.equal(sessionRow(rows, "hist-session-01")?.openable, false, "a list-only row is visibly inert");

      const pidsBefore = pidsOf(await server.markerLines()).length;
      const from = client.frames.length;
      client.send(openCommand(server.project, "hist-session-01"));
      const answered = await client.waitFor(
        frame => frame.t === "agents" && statusTexts(rowsOf(frame)).includes("This agent cannot reopen that session."),
        "the unsupported status",
        from,
        10_000,
      );
      assert.equal(answered.t, "agents");
      // 4G: the web app gains the same catalog sentence the VS Code tree shows.
      const raised = await client.waitFor(
        frame => frame.t === "message/set"
          && (frame as { message?: { code?: unknown } }).message?.code === "session.list-only",
        "the list-only message",
        from,
        10_000,
      );
      const message = (raised as { message: { text: string; scope: { kind: string; projectId?: string } } }).message;
      assert.equal(message.scope.kind, "project");
      assert.equal(message.scope.projectId, server.project.projectId);
      assert.equal(message.text, "This agent can list sessions but cannot reopen them.");
      assert.equal((await server.markerLines()).filter(line => line.startsWith("session-load")).length, 0);
      assert.equal(pidsOf(await server.markerLines()).length, pidsBefore, "an unsupported open spawns nothing");
      assert.equal(projectRuntime(server).application()?.registry.all().length ?? 0, 0, "no chat for an unsupported open");
    } finally {
      await server?.dispose().catch(() => {});
      await rm(root, { recursive: true, force: true });
    }
  });

  it("HIST-06: a revoked consent and a removed agent refuse visibly with no spawn", async () => {
    const root = await mkdtemp(join(tmpdir(), "acp-reopen-refusals-"));
    let server: UploadServer | undefined;
    try {
      // The session is also saved locally: revoking discovery consent replaces
      // the agent-listed tier with the consent row, but the locally saved row
      // stays a current row. The open therefore always reaches the host's
      // consent gate; with a listed-only row the outcome would depend on
      // whether the tab's snapshot dropped the row before the open arrived
      // (a stale-row refusal instead of the consent status).
      const started = await startStored(root, {}, { sessions: "3", seed: "hist-session-01" });
      server = started.server;
      const client = started.client;
      await expandAll(server, client);
      const runtime = projectRuntime(server);
      const entry = runtime.catalog().find(candidate => candidate.name === AGENT)!;
      runtime.consent.revoke(AGENT, entry.agentDefinition);
      const pidsBefore = pidsOf(await server.markerLines()).length;

      const consentFrom = client.frames.length;
      client.send(openCommand(server.project, "hist-session-01"));
      await client.waitFor(
        frame => frame.t === "agents" && statusTexts(rowsOf(frame)).includes("Discovery access for this agent is no longer granted."),
        "the consent status",
        consentFrom,
        10_000,
      );
      assert.equal(pidsOf(await server.markerLines()).length, pidsBefore, "a consent refusal spawns nothing");

      // The removed-agent half needs the row gone from the tab, as it is for a
      // session known only to the agent: forget the locally saved entry first.
      const forgetFrom = client.frames.length;
      projectRuntime(server).stores().recorder.forget(AGENT, server.project.canonicalDir, "hist-session-01");
      await client.waitFor(
        frame => frame.t === "agents" && sessionIds(rowsOf(frame)).length === 0,
        "the snapshot without the saved row",
        forgetFrom,
        30_000,
      );

      // Remove the agent's agent definition from the config file, then open again. The
      // channel's own remove command is project-override only by design.
      const readFrom = client.frames.length;
      client.send({ command: "configuration/read", projectId: server.project.projectId });
      const management = await client.waitFor(frame => frame.t === "configuration/management", "management snapshot", readFrom, 10_000);
      const entries = management.entries as Array<{ name: string; entryRevision: string }>;
      const revision = entries.find(candidate => candidate.name === AGENT)!.entryRevision;
      const removedAgentDefinition = await server.runtime.server.agentDefinitions.remove({
        projectId: server.project.projectId,
        scope: "global",
        name: AGENT,
        expectedRevision: revision,
      });
      assert.equal(removedAgentDefinition.ok, true, "the agentDefinition was removed");
      await delay(200);

      const unknownFrom = client.frames.length;
      client.send(openCommand(server.project, "hist-session-01"));
      await client.waitFor(
        frame => frame.t === "notice" && frame.text === "That agent is no longer configured.",
        "the unknown-agent notice",
        unknownFrom,
        10_000,
      );
      assert.equal(pidsOf(await server.markerLines()).length, pidsBefore, "a removed agent starts nothing");
    } finally {
      await server?.dispose().catch(() => {});
      await rm(root, { recursive: true, force: true });
    }
  });

  it("HIST-06: a gone session is pruned, leaves no chat, and says so", async () => {
    const root = await mkdtemp(join(tmpdir(), "acp-reopen-gone-"));
    let server: UploadServer | undefined;
    try {
      const started = await startStored(root, { HISTORY_CAPS: "load", HISTORY_LOAD: "gone" }, { seed: "hist-session-01" });
      server = started.server;
      const client = started.client;
      await showRows(server, client, "hist-session-01");
      const from = client.frames.length;
      client.send(openCommand(server.project, "hist-session-01"));
      const gone = "This session no longer exists on the agent side. It was removed from local history.";
      const view = await client.waitFor(
        frame => frame.t === "view" && frame.view === "show-chat",
        "the retained failed-open chat",
        from,
        30_000,
      );
      const chatId = String(view.chatId);
      await client.waitFor(
        frame => frame.t === "op" && String(frame.chatId) === chatId && JSON.stringify(frame).includes(gone),
        "the gone notice in the chat",
        from,
        30_000,
      );
      await client.waitFor(
        frame => frame.t === "load/overlay" && frame.chatId === chatId && frame.up === false,
        "the lifted overlay",
        from,
        10_000,
      );
      assert.deepEqual(storedSessionIds(server), [], "the local entry is pruned");
      // The aggregate keeps the rolled-back chat inspectable; it must not
      // claim the gone session any more.
      const retained = projectRuntime(server).application()?.registry.get(chatId);
      assert.ok(retained !== undefined, "the rolled-back chat stays inspectable");
      assert.equal(retained!.chat.state().sessionId, undefined, "no chat claims the gone session");
      const lastRows = client.frames.filter(frame => frame.t === "agents").at(-1)!;
      assert.equal(sessionRow(rowsOf(lastRows), "hist-session-01"), undefined, "the row left the snapshot");
    } finally {
      await server?.dispose().catch(() => {});
      await rm(root, { recursive: true, force: true });
    }
  });

  for (const mode of ["error", "unsupported"] as const) {
    it(`HIST-06: a load that answers ${mode} leaves no chat and keeps the entry`, async () => {
      const root = await mkdtemp(join(tmpdir(), `acp-reopen-${mode}-`));
      let server: UploadServer | undefined;
      try {
        const started = await startStored(root, { HISTORY_CAPS: "load", HISTORY_LOAD: mode }, { seed: "hist-session-01" });
        server = started.server;
        const client = started.client;
        await showRows(server, client, "hist-session-01");
        const from = client.frames.length;
        client.send(openCommand(server.project, "hist-session-01"));
        const view = await client.waitFor(
          frame => frame.t === "view" && frame.view === "show-chat",
          "the retained failed-open chat",
          from,
          30_000,
        );
        const chatId = String(view.chatId);
        await client.waitFor(
          frame => frame.t === "op" && String(frame.chatId) === chatId && JSON.stringify(frame).includes("Couldn't load this session"),
          "the failed-open notice",
          from,
          30_000,
        );
        await client.waitFor(
          frame => frame.t === "load/overlay" && frame.chatId === chatId && frame.up === false,
          "the lifted overlay",
          from,
          10_000,
        );
        assert.equal(projectRuntime(server).application()?.registry.get(chatId) !== undefined, true, "the chat is retained");
        assert.deepEqual(storedSessionIds(server), ["hist-session-01"], "the local entry is kept");
      } finally {
        await server?.dispose().catch(() => {});
        await rm(root, { recursive: true, force: true });
      }
    });
  }

  it("HIST-06: an authentication-required load keeps the chat and presents the sign-in card", async () => {
    const root = await mkdtemp(join(tmpdir(), "acp-reopen-auth-"));
    let server: UploadServer | undefined;
    try {
      const started = await startStored(
        root,
        { HISTORY_CAPS: "load", HISTORY_AUTH: "required" },
        { seed: "hist-session-01" },
      );
      server = started.server;
      const client = started.client;
      await showRows(server, client, "hist-session-01");
      const from = client.frames.length;
      client.send(openCommand(server.project, "hist-session-01"));
      const view = await client.waitFor(
        frame => frame.t === "view" && frame.view === "show-chat",
        "the kept chat",
        from,
        30_000,
      );
      const chatId = String(view.chatId);
      await client.waitFor(frame => frame.t === "load/overlay" && frame.chatId === chatId && frame.up === false, "the lifted overlay", from, 30_000);
      const card = await client.waitFor(frame => frame.t === "auth" && frame.chatId === chatId, "the sign-in card", from, 30_000);
      assert.ok(card.card !== undefined || card.auth !== undefined || card.methods !== undefined);
      assert.equal(projectRuntime(server).application()?.registry.get(chatId) !== undefined, true, "the chat is retained");
    } finally {
      await server?.dispose().catch(() => {});
      await rm(root, { recursive: true, force: true });
    }
  });

  it("HIST-06: a resume-only agent resumes the session and shows the unavailable-transcript notice", async () => {
    const root = await mkdtemp(join(tmpdir(), "acp-reopen-resume-"));
    let server: UploadServer | undefined;
    try {
      const started = await startStored(root, { HISTORY_CAPS: "list,resume", HISTORY_SESSIONS: "3" }, { sessions: "3" });
      server = started.server;
      const client = started.client;
      const listed = await expandAll(server, client);
      assert.ok(String(sessionRow(rowsOf(listed), "hist-session-01")?.description ?? "").includes("Earlier messages unavailable"));

      const from = client.frames.length;
      client.send(openCommand(server.project, "hist-session-01"));
      const view = await client.waitFor(frame => frame.t === "view" && frame.view === "show-chat", "the resumed chat", from, 30_000);
      const chatId = String(view.chatId);
      await client.waitFor(
        frame => frame.t === "op" && String(frame.chatId) === chatId && JSON.stringify(frame).includes("Earlier messages unavailable"),
        "the transcript notice",
        from,
        30_000,
      );
      const lines = await server.markerLines();
      assert.deepEqual(lines.filter(line => line === "session-resume hist-session-01"), ["session-resume hist-session-01"]);
      assert.equal(lines.filter(line => line.startsWith("session-load")).length, 0, "a resume-only agent never loads");
    } finally {
      await server?.dispose().catch(() => {});
      await rm(root, { recursive: true, force: true });
    }
  });

  it("HIST-06: Cancel Load aborts only the opening tab's own in-flight open", async () => {
    const root = await mkdtemp(join(tmpdir(), "acp-reopen-cancel-"));
    let server: UploadServer | undefined;
    try {
      const started = await startStored(
        root,
        { HISTORY_CAPS: "load", HISTORY_LOAD_DELAY_MS: "4000" },
        { seed: "hist-session-01" },
      );
      server = started.server;
      const client = started.client;
      await showRows(server, client, "hist-session-01");
      const pidsBeforeOpen = pidsOf(await server.markerLines()).length;
      const from = client.frames.length;
      client.send(openCommand(server.project, "hist-session-01"));
      const view = await client.waitFor(frame => frame.t === "view" && frame.view === "show-chat", "the opening chat", from, 30_000);
      const chatId = String(view.chatId);
      await client.waitFor(frame => frame.t === "load/overlay" && frame.chatId === chatId && frame.up === true, "overlay up", from, 30_000);
      assert.equal(projectRuntime(server).application()?.registry.get(chatId) !== undefined, true);

      // A tab that did not open this chat cannot cancel it.
      const outsider = await server.connect();
      await server.bindFresh(outsider);
      const outsiderFrom = outsider.frames.length;
      outsider.send({ command: "chat/cancel-load", projectId: server.project.projectId, chatId });
      await outsider.waitFor(frame => frame.t === "agents", "the refused cancel answer", outsiderFrom, 10_000);
      assert.equal(
        outsider.frames.slice(outsiderFrom).some(frame => frame.t === "load/overlay"),
        false,
        "a foreign cancel lifts no overlay",
      );
      assert.equal(projectRuntime(server).application()?.registry.get(chatId) !== undefined, true, "the open continues");

      // The opening tab cancels its own load once the request is in flight.
      await server.waitForMarker(lines => lines.includes("session-load hist-session-01"), "the load request", 30_000);
      const cancelFrom = client.frames.length;
      client.send({ command: "chat/cancel-load", projectId: server.project.projectId, chatId });
      await client.waitFor(frame => frame.t === "load/overlay" && frame.chatId === chatId && frame.up === false, "overlay down", cancelFrom, 30_000);
      await client.waitFor(
        frame => frame.t === "op" && String(frame.chatId) === chatId && JSON.stringify(frame).includes("Load cancelled"),
        "the cancelled rollback",
        cancelFrom,
        30_000,
      );

      // A late cancel after the open settled is refused and mutates nothing.
      const lateFrom = client.frames.length;
      client.send({ command: "chat/cancel-load", projectId: server.project.projectId, chatId });
      await client.waitFor(frame => frame.t === "agents", "the late cancel answer", lateFrom, 10_000);
      assert.equal(
        client.frames.slice(lateFrom).some(frame => frame.t === "load/overlay"),
        false,
        "a settled cancel lifts nothing",
      );
      assert.equal(pidsOf(await server.markerLines()).length, pidsBeforeOpen + 1, "one process for the one retained chat");
      outsider.ws.close();
    } finally {
      await server?.dispose().catch(() => {});
      await rm(root, { recursive: true, force: true });
    }
  });

  it("HIST-06: two tabs opening one session in flight share one request and one process", async () => {
    const root = await mkdtemp(join(tmpdir(), "acp-reopen-inflight-"));
    let server: UploadServer | undefined;
    try {
      const started = await startStored(root, { HISTORY_LOAD_DELAY_MS: "3000" }, { sessions: "3" });
      server = started.server;
      const clientA = started.client;
      await expandAll(server, clientA);
      const clientB = await server.connect();
      await expandAll(server, clientB);

      const fromA = clientA.frames.length;
      const fromB = clientB.frames.length;
      clientA.send(openCommand(server.project, "hist-session-01"));
      clientB.send(openCommand(server.project, "hist-session-01"));
      const viewA = await clientA.waitFor(frame => frame.t === "view" && frame.view === "show-chat", "A's chat", fromA, 30_000);
      const viewB = await clientB.waitFor(frame => frame.t === "view" && frame.view === "show-chat", "B's chat", fromB, 30_000);
      assert.equal(String(viewA.chatId), String(viewB.chatId), "both tabs end on one chat");
      assert.deepEqual(
        (await server.markerLines()).filter(line => line === "session-load hist-session-01"),
        ["session-load hist-session-01"],
        "one load request",
      );
      assert.equal(projectRuntime(server).application()?.registry.all().length, 1, "one chat");
    } finally {
      await server?.dispose().catch(() => {});
      await rm(root, { recursive: true, force: true });
    }
  });

  it("HIST-06: a reload during the load reconstructs the overlay from host facts and settles it", async () => {
    const root = await mkdtemp(join(tmpdir(), "acp-reopen-reload-"));
    let server: UploadServer | undefined;
    try {
      const started = await startStored(root, { HISTORY_CAPS: "load", HISTORY_LOAD_DELAY_MS: "4000" }, { seed: "hist-session-01" });
      server = started.server;
      const client = started.client;
      const token = await showRows(server, client, "hist-session-01");
      const from = client.frames.length;
      client.send(openCommand(server.project, "hist-session-01"));
      await client.waitFor(frame => frame.t === "view" && frame.view === "show-chat", "the opening chat", from, 30_000);
      await client.waitFor(frame => frame.t === "load/overlay" && frame.up === true, "overlay up", from, 30_000);
      await server.waitForMarker(lines => lines.includes("session-load hist-session-01"), "the load request", 30_000);

      // Reload: the token resumes on a new socket while the load is in flight.
      client.ws.close();
      const reloaded = await server.connect();
      const resumeFrom = reloaded.frames.length;
      await server.resumeWith(reloaded, token);
      const view = await reloaded.waitFor(
        frame => frame.t === "view" && frame.view === "show-chat",
        "the reloaded chat",
        resumeFrom,
        30_000,
      );
      assert.equal(view.loadInProgress, true, "the host-derived overlay rides the view frame");
      assert.equal(typeof view.loadLabel, "string");
      const chatId = String(view.chatId);
      await reloaded.waitFor(
        frame => frame.t === "load/overlay" && frame.chatId === chatId && frame.up === false,
        "the reloaded overlay lifts when the load settles",
        resumeFrom,
        30_000,
      );
    } finally {
      await server?.dispose().catch(() => {});
      await rm(root, { recursive: true, force: true });
    }
  });
});

describe("serverHistoryReopen: Phase 56 parent recovery through an explicit open (57-07 Task 2)", function () {
  this.timeout(240_000);

  it("HIST-06: a reopen delivers the shipped recovery frames and restores no child", async () => {
    const root = await mkdtemp(join(tmpdir(), "acp-reopen-parent-"));
    let server: Awaited<ReturnType<typeof startChildServer>> | undefined;
    try {
      server = await startChildServer({ root, env: { SUB_LOAD: "1", SUB_RESTORE: "ok" } });
      const client = await server.connect();
      const launched = await server.launch(client, "subagent");
      const chatId = launched.chatId;
      await client.waitFor(frame => frame.t === "turn" && frame.ready === true, "chat ready", 0, 30_000);
      client.send({ command: "chat/send", projectId: server.project.projectId, chatId, text: "child:recovery" });
      await server.waitForChildMarker(lines => lines.includes("child-announced:Researcher"), "the announced children", 30_000);
      const promptsBefore = (await server.childMarkerLines()).filter(line => line.startsWith("prompt-start")).length;
      await stopChat(server, client, chatId);

      const from = client.frames.length;
      client.send({ command: "agents/toggle-expand", projectId: server.project.projectId, agentName: "subagent" });
      const listed = await client.waitFor(
        frame => frame.t === "agents" && sessionIds(rowsOf(frame)).includes("smoke-root"),
        "the local root row",
        from,
        30_000,
      );
      const localRow = sessionRow(rowsOf(listed), "smoke-root")!;
      assert.equal(String(localRow.description ?? "").includes("Cannot reopen"), false, "a load-capable row is openable");

      const openFrom = client.frames.length;
      client.send({
        command: "agents/open-session",
        projectId: server.project.projectId,
        agentName: "subagent",
        cwd: server.project.canonicalDir,
        sessionId: "smoke-root",
      });
      const view = await client.waitFor(
        frame => frame.t === "view" && frame.view === "show-chat",
        "the reopened root",
        openFrom,
        30_000,
      );
      const reopened = String(view.chatId);
      // The replayed announcement lands in the shared roots snapshot; the
      // opening tab never navigates into a child.
      const overview = await client.waitFor(
        frame => frame.t === "overview"
          && JSON.stringify(frame).includes("Researcher")
          && JSON.stringify(frame).includes(reopened),
        "the recovered child row",
        openFrom,
        30_000,
      );
      assert.ok(overview.t === "overview");
      assert.equal(
        client.frames.slice(openFrom).some(frame => frame.t === "view" && frame.view === "show-child"),
        false,
        "no automatic navigation into a child",
      );
      const lines = await server.childMarkerLines();
      assert.deepEqual(lines.filter(line => line === "session-load:smoke-root"), ["session-load:smoke-root"]);
      assert.equal(
        lines.filter(line => line.includes("smoke-child-researcher") && (line.startsWith("session-load") || line.startsWith("session-resume"))).length,
        0,
        "no child session is ever restored",
      );
      assert.equal(
        lines.filter(line => line.startsWith("prompt-start")).length,
        promptsBefore,
        "a reopen replays no prompt",
      );
      assert.equal(lines.filter(line => line === "session-new").length, 1, "no second session is created");
    } finally {
      await server?.dispose().catch(() => {});
      await rm(root, { recursive: true, force: true });
    }
  });
});

describe("serverHistoryReopen: open-in-chat consistency (57-07 Task 3)", function () {
  this.timeout(240_000);

  it("HIST-06: the open suffix follows the registry in every tab, and the stop clears it", async () => {
    const root = await mkdtemp(join(tmpdir(), "acp-reopen-suffix-"));
    let server: UploadServer | undefined;
    try {
      const started = await startStored(root, { HISTORY_SESSIONS: "3" }, { sessions: "3" });
      server = started.server;
      const clientA = started.client;
      await expandAll(server, clientA);
      const clientB = await server.connect();
      await expandAll(server, clientB);

      const openFrom = clientA.frames.length;
      clientA.send(openCommand(server.project, "hist-session-01"));
      const view = await clientA.waitFor(frame => frame.t === "view" && frame.view === "show-chat", "the chat", openFrom, 30_000);
      const chatId = String(view.chatId);

      // No agents command: the registry change alone re-projects both tabs.
      for (const [label, client] of [["A", clientA], ["B", clientB]] as const) {
        await client.waitFor(
          frame => frame.t === "agents"
            && String(sessionRow(rowsOf(frame), "hist-session-01")?.label ?? "").includes("(open in Chat)"),
          `the suffix in ${label}`,
          0,
          15_000,
        );
      }

      const clearedFrom = { A: clientA.frames.length, B: clientB.frames.length };
      await stopChat(server, clientA, chatId);
      for (const [label, client] of [["A", clientA], ["B", clientB]] as const) {
        const from = clearedFrom[label];
        await client.waitFor(
          frame => frame.t === "agents"
            && sessionIds(rowsOf(frame)).length > 0
            && !String(sessionRow(rowsOf(frame), "hist-session-01")?.label ?? "").includes("(open in Chat)"),
          `the cleared suffix in ${label}`,
          from,
          15_000,
        );
      }
    } finally {
      await server?.dispose().catch(() => {});
      await rm(root, { recursive: true, force: true });
    }
  });

  it("HIST-06: open, stop and open again is two loads at two times, never two live chats", async () => {
    const root = await mkdtemp(join(tmpdir(), "acp-reopen-cycle-"));
    let server: UploadServer | undefined;
    try {
      const started = await startStored(root, { HISTORY_CAPS: "load" }, { seed: "hist-session-01" });
      server = started.server;
      const client = started.client;
      await showRows(server, client, "hist-session-01");
      const before = projectRuntime(server).stores().history.entriesFor(AGENT, server.project.canonicalDir)[0]!;

      const firstFrom = client.frames.length;
      client.send(openCommand(server.project, "hist-session-01"));
      const first = await client.waitFor(frame => frame.t === "view" && frame.view === "show-chat", "the first open", firstFrom, 30_000);
      await server.waitForMarker(lines => lines.includes("session-load hist-session-01"), "the first load", 30_000);
      const firstPid = pidsOf(await server.markerLines()).at(-1)!;
      await stopChat(server, client, String(first.chatId));
      await waitForPidExit(firstPid);

      const secondFrom = client.frames.length;
      client.send(openCommand(server.project, "hist-session-01"));
      await client.waitFor(frame => frame.t === "view" && frame.view === "show-chat", "the second open", secondFrom, 30_000);
      await server.waitForMarker(
        lines => lines.filter(line => line === "session-load hist-session-01").length === 2,
        "the second load",
        30_000,
      );
      assert.equal(projectRuntime(server).application()?.registry.all().length, 1, "never two live chats");
      const after = projectRuntime(server).stores().history.entriesFor(AGENT, server.project.canonicalDir)[0]!;
      assert.equal(after.createdAt, before.createdAt, "a reopen never rewrites createdAt");
      assert.ok(after.lastActiveAt >= before.lastActiveAt, "activity never goes backwards");
    } finally {
      await server?.dispose().catch(() => {});
      await rm(root, { recursive: true, force: true });
    }
  });

  it("HIST-06: a listing refresh keeps the live suffix and never duplicates the row", async () => {
    const root = await mkdtemp(join(tmpdir(), "acp-reopen-refresh-"));
    let server: UploadServer | undefined;
    try {
      const started = await startStored(root, { HISTORY_SESSIONS: "3" }, { sessions: "3" });
      server = started.server;
      const client = started.client;
      await expandAll(server, client);
      const openFrom = client.frames.length;
      client.send(openCommand(server.project, "hist-session-02"));
      await client.waitFor(frame => frame.t === "view" && frame.view === "show-chat", "the chat", openFrom, 30_000);

      const refreshFrom = client.frames.length;
      client.send({ command: "agents/refresh", projectId: server.project.projectId, agentName: AGENT });
      const refreshed = await client.waitFor(
        frame => frame.t === "agents"
          && sessionIds(rowsOf(frame)).length === 2
          && String(sessionRow(rowsOf(frame), "hist-session-02")?.label ?? "").includes("(open in Chat)"),
        "the refreshed listing",
        refreshFrom,
        30_000,
      );
      const rows = rowsOf(refreshed).filter(row => row.sessionId === "hist-session-02");
      assert.equal(rows.length, 1, "the open session is listed once");
      assert.ok(String(rows[0]!.label).includes("(open in Chat)"), "the suffix survives the refresh");
    } finally {
      await server?.dispose().catch(() => {});
      await rm(root, { recursive: true, force: true });
    }
  });

  it("HIST-06: focusing an already-open session from another root sends zero ACP requests", async () => {
    const root = await mkdtemp(join(tmpdir(), "acp-reopen-focus-"));
    let server: UploadServer | undefined;
    try {
      const started = await startStored(root, { HISTORY_SESSIONS: "3" }, { sessions: "3" });
      server = started.server;
      const clientA = started.client;
      await expandAll(server, clientA);
      const openFrom = clientA.frames.length;
      clientA.send(openCommand(server.project, "hist-session-01"));
      const opened = await clientA.waitFor(frame => frame.t === "view" && frame.view === "show-chat", "the chat", openFrom, 30_000);
      const chatId = String(opened.chatId);
      // The chat view is presented the moment the chat registers, before the
      // child is spawned and before its `session/load` reaches the agent. The
      // opening load is the one legitimate ACP request of this test, so wait
      // until it is complete (overlay lifted, marker written) before taking the
      // baseline; sampling earlier counts that load as a focus request.
      await clientA.waitFor(
        frame => frame.t === "load/overlay" && frame.chatId === chatId && frame.up === false,
        "the opening load to finish",
        openFrom,
        120_000,
      );
      await server.waitForMarker(
        lines => lines.filter(line => line.startsWith("session-load")).length >= 1,
        "the opening session-load marker",
        120_000,
      );

      // This tab now presents another root: the seeded agent definition launched anew.
      const clientB = await server.connect();
      await expandAll(server, clientB);
      const launchFrom = clientB.frames.length;
      clientB.send({ command: "welcome/click", projectId: server.project.projectId, name: AGENT, chatId });
      const second = await clientB.waitFor(
        frame => frame.t === "view" && frame.view === "show-chat" && frame.chatId !== chatId,
        "the second root",
        launchFrom,
        30_000,
      );
      assert.notEqual(String(second.chatId), chatId, "the second root is a different chat");

      const loadsBefore = (await server.markerLines()).filter(line => line.startsWith("session-load")).length;
      const focusFrom = clientB.frames.length;
      clientB.send(openCommand(server.project, "hist-session-01"));
      const focused = await clientB.waitFor(
        frame => frame.t === "view" && frame.view === "show-chat" && frame.chatId === chatId,
        "the focused chat",
        focusFrom,
        30_000,
      );
      assert.equal(String(focused.chatId), chatId);
      assert.equal(
        (await server.markerLines()).filter(line => line.startsWith("session-load")).length,
        loadsBefore,
        "focusing sends no ACP request",
      );
      assert.equal(projectRuntime(server).application()?.registry.all().length, 2, "no third chat");
    } finally {
      await server?.dispose().catch(() => {});
      await rm(root, { recursive: true, force: true });
    }
  });

  it("HIST-06: nothing opens automatically — only an explicit open starts a process", async () => {
    const root = await mkdtemp(join(tmpdir(), "acp-reopen-auto-"));
    let server: UploadServer | undefined;
    try {
      const started = await startStored(root, { HISTORY_CAPS: "load" }, { seed: "hist-session-01" });
      server = started.server;
      const client = started.client;
      await showRows(server, client, "hist-session-01");
      const pidsAfterSetup = pidsOf(await server.markerLines()).length;

      const bystander = await server.connect();
      await server.bindFresh(bystander);
      const bystanderFrom = bystander.frames.length;
      await delay(500);
      assert.equal(
        bystander.frames.slice(bystanderFrom).some(frame => frame.t === "view"),
        false,
        "another tab's bind presents no chat when none exists",
      );
      assert.equal(projectRuntime(server).application()?.registry.all().length ?? 0, 0, "no chat was created");
      assert.equal(pidsOf(await server.markerLines()).length, pidsAfterSetup, "no process was started");
      bystander.ws.close();
    } finally {
      await server?.dispose().catch(() => {});
      await rm(root, { recursive: true, force: true });
    }
  });
});
