import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { rowsOf, sessionIds, startUploadServer, type UploadServer } from "./support/uploadServerHarness.js";
import { waitFor } from "./support/waitFor.js";
import { HISTORY_AGENT } from "./support/smokeAgents.js";
import { pidsOf } from "./support/serverWaits.js";
import {
  AGENT,
  expandAll,
  loadMoreRow,
  openCommand,
  projectRuntime,
  seedLocal,
  sessionRow,
  showRows,
  startStored,
  statusTexts,
  storedSessionIds,
  stopChat,
} from "./support/historyReopenHarness.js";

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
      await waitFor(
        () => !server!.runtime.server.agentDefinitions.effective(server!.project.projectId).some(entry => entry.name === AGENT),
        "the removed agent definition to leave the effective catalog",
        5_000,
      );
      await client.sync();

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

  for (const mode of ["error"] as const) {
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
