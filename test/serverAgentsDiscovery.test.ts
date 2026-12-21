// 57-05 (HIST-02/03/04/05): the browser Agents discovery seam over the real
// WebSocket channel and a real stdio ACP agent. Task 1 is the tracer: expand
// lists the first page, load-more continues the same child and cursor,
// collapse releases only that child, a live chat is untouched, and discovery
// produces no chat/consent surface. Later tasks extend this file.
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pidsOf } from "./support/serverWaits.js";
import { startUploadServer, type UploadFrame, type UploadServer } from "./support/uploadServerHarness.js";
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

function loadMoreRow(rows: Array<Record<string, unknown>>): Record<string, unknown> | undefined {
  return rows.find(row => row.type === "load-more");
}

function lastPid(lines: string[]): number {
  const pids = pidsOf(lines);
  assert.ok(pids.length > 0, "the fixture marked at least one pid");
  return pids[pids.length - 1]!;
}

const STALE_STATUS = "That listing is no longer available.";

function statusOf(rows: Array<Record<string, unknown>>): string | undefined {
  for (const row of rows) {
    const status = row.status as { text?: unknown } | undefined;
    if (status !== undefined && typeof status.text === "string") return status.text;
  }
  return undefined;
}

function hintLabels(rows: Array<Record<string, unknown>>): string[] {
  return rows.filter(row => row.type === "hint").map(row => String(row.label));
}

async function launched(root: string, env: Record<string, string> = {}): Promise<{ server: UploadServer; client: Awaited<ReturnType<UploadServer["connect"]>>; chatPid: number }> {
  const server = await startUploadServer({
    agentScript: HISTORY_AGENT,
    root,
    env: {
      HISTORY_MARKER: join(root, "upload-marker.log"),
      HISTORY_CAPS: "list,load,resume",
      ...env,
    },
  });
  const chatClient = await server.connect();
  const { chatId } = await server.launch(chatClient);
  await server.waitForMarker(lines => lines.includes("initialize"), "initialize");
  await server.waitForChatReady(chatId);
  const client = await server.connect();
  await server.bindFresh(client);
  return { server, client, chatPid: lastPid(await server.markerLines()) };
}

describe("serverAgentsDiscovery: browser discovery over the real channel (57-05)", function () {
  this.timeout(180_000);

  it("expand lists page one, load-more continues the same child, collapse releases it", async () => {
    const root = await mkdtemp(join(tmpdir(), "acp-agents-discovery-"));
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
      // A real chat establishes the capability record and the exact agent definition grant.
      const chatClient = await server.connect();
      const { chatId } = await server.launch(chatClient);
      await server.waitForMarker(lines => lines.includes("initialize"), "chat initialize");
      await server.waitForChatReady(chatId);
      const chatPid = lastPid(await server.markerLines());

      const client = await server.connect();
      await server.bindFresh(client);

      const projectId = server.project.projectId;
      const expandFrom = client.frames.length;
      client.send({ command: "agents/toggle-expand", projectId, agentName: AGENT });
      await client.waitFor(
        frame => frame.t === "agents" && sessionIds(rowsOf(frame)).length === 2,
        "first discovery page",
        expandFrom,
        30_000,
      );
      await server.waitForMarker(lines => lines.filter(line => line.startsWith("session-list")).length >= 1, "first page");

      const pageOne = client.frames
        .slice(expandFrom)
        .filter(frame => frame.t === "agents")
        .map(rowsOf)
        .find(rows => sessionIds(rows).length === 2);
      assert.ok(pageOne !== undefined, "a snapshot carried the first page");
      assert.deepEqual(sessionIds(pageOne!), ["hist-session-03", "hist-session-02"]);
      assert.ok(
        pageOne!.filter(row => row.type === "session").every(row => row.source === "live"),
        "agent-listed rows are the live source",
      );
      const leaf = loadMoreRow(pageOne!);
      assert.ok(leaf !== undefined, "one load-more leaf while a cursor remains");
      assert.equal(String(leaf!.label), "Load more…");
      assert.equal(pageOne!.some(row => String(row.id).startsWith("agent:" + AGENT + ":unavailable")), false);

      const pidsAfterExpand = pidsOf(await server.markerLines());
      assert.equal(pidsAfterExpand.length, 2, "one chat child plus exactly one discovery child");
      const discoveryPid = pidsAfterExpand[1]!;
      assert.notEqual(discoveryPid, chatPid);

      // Load more continues the same child and cursor.
      const moreFrom = client.frames.length;
      client.send({ command: "agents/load-more", projectId, agentName: AGENT });
      const exhausted = await client.waitFor(
        frame => frame.t === "agents"
          && sessionIds(rowsOf(frame)).length === 3
          && loadMoreRow(rowsOf(frame)) === undefined,
        "third session row with no leaf",
        moreFrom,
        30_000,
      );
      assert.deepEqual(sessionIds(rowsOf(exhausted)).sort(), ["hist-session-01", "hist-session-02", "hist-session-03"]);
      assert.equal(pidsOf(await server.markerLines()).length, 2, "a load-more never spawns a second child");

      // No discovery traffic is a chat card or a consent surface.
      const discoveryFrames = client.frames.slice(expandFrom);
      assert.equal(
        discoveryFrames.some(frame => frame.t === "view"),
        false,
        `discovery produced a view surface: ${JSON.stringify(discoveryFrames.filter(frame => frame.t === "view"))}`,
      );
      assert.equal(
        discoveryFrames.some(frame => typeof frame.t === "string" && frame.t.startsWith("chat/")),
        false,
        "discovery never produces a chat/* frame",
      );
      assert.equal(
        discoveryFrames.some(frame => frame.t === "op" || frame.t === "card"),
        false,
        "discovery never registers a chat card",
      );

      // Collapse releases only the discovery child; the live chat survives.
      const collapseFrom = client.frames.length;
      client.send({ command: "agents/toggle-expand", projectId, agentName: AGENT });
      const collapsed = await client.waitFor(
        frame => frame.t === "agents" && sessionIds(rowsOf(frame)).length === 0,
        "collapsed snapshot",
        collapseFrom,
        30_000,
      );
      assert.equal(collapsed.t, "agents");
      await waitForPidExit(discoveryPid);
      assert.doesNotThrow(() => process.kill(chatPid, 0), "the launched chat is still running");
      assert.equal(chatId.length > 0, true);
    } finally {
      await server?.dispose().catch(() => {});
      await rm(root, { recursive: true, force: true });
    }
  });
});

describe("serverAgentsDiscovery: refusal matrix (57-05 Task 2)", function () {
  this.timeout(180_000);

  it("answers every refused agents command once, with no spawn and a stable status", async () => {
    const root = await mkdtemp(join(tmpdir(), "acp-agents-refusals-"));
    let server: UploadServer | undefined;
    try {
      const started = await launched(root);
      server = started.server;
      const { client } = started;
      const projectId = server.project.projectId;
      const pidsBefore = pidsOf(await server.markerLines());
      const refusals: Array<Record<string, unknown>> = [
        { command: "agents/toggle-expand", projectId, agentName: AGENT, operationId: "forged" },
        { command: "agents/load-more", projectId, agentName: AGENT, cursor: "page-2" },
        { command: "agents/refresh", projectId, agentName: "ghost" },
        { command: "agents/retry", projectId, agentName: AGENT, childId: "child-1" },
        { command: "agents/load-more", agentName: AGENT },
        { command: "agents/refresh", projectId: "p-foreign", agentName: AGENT },
      ];
      for (const refusal of refusals) {
        const from = client.frames.length;
        client.send(refusal);
        const answer = await client.waitFor(frame => frame.t === "agents", `answer for ${String(refusal.command)}`, from, 2_000);
        assert.equal(answer.t, "agents");
      }
      // The forged toggle names a real agent, so the one-shot stale status
      // lands on its row; a ghost agent only gets a fresh snapshot.
      const withStatus = client.frames
        .filter(frame => frame.t === "agents")
        .map(rowsOf)
        .filter(rows => statusOf(rows) === STALE_STATUS);
      assert.ok(withStatus.length >= 1, "a refusal is answered with a visible row status");
      assert.equal(pidsOf(await server.markerLines()).length, pidsBefore.length, "a refusal spawns nothing");
    } finally {
      await server?.dispose().catch(() => {});
      await rm(root, { recursive: true, force: true });
    }
  });

  it("load-more and retry after collapse are stale, spawn nothing, and the next expand starts a new operation", async () => {
    const root = await mkdtemp(join(tmpdir(), "acp-agents-stale-"));
    let server: UploadServer | undefined;
    try {
      const started = await launched(root, { HISTORY_SESSIONS: "3", HISTORY_PAGE: "2" });
      server = started.server;
      const { client } = started;
      const projectId = server.project.projectId;

      const expandFrom = client.frames.length;
      client.send({ command: "agents/toggle-expand", projectId, agentName: AGENT });
      await client.waitFor(frame => frame.t === "agents" && sessionIds(rowsOf(frame)).length === 2, "page one", expandFrom, 30_000);
      const firstDiscoveryPid = pidsOf(await server.markerLines())[1]!;

      client.send({ command: "agents/toggle-expand", projectId, agentName: AGENT });
      await client.waitFor(frame => frame.t === "agents" && sessionIds(rowsOf(frame)).length === 0, "collapse", client.frames.length, 30_000);
      await waitForPidExit(firstDiscoveryPid);

      const listsAfterCollapse = (await server.markerLines()).filter(line => line.startsWith("session-list")).length;
      const staleFrom = client.frames.length;
      client.send({ command: "agents/load-more", projectId, agentName: AGENT });
      const stale = await client.waitFor(frame => frame.t === "agents" && statusOf(rowsOf(frame)) === STALE_STATUS, "stale load-more", staleFrom, 2_000);
      assert.equal(sessionIds(rowsOf(stale)).length, 0);
      assert.equal((await server.markerLines()).filter(line => line.startsWith("session-list")).length, listsAfterCollapse, "no session-list after collapse");

      const pidsAfterCollapse = pidsOf(await server.markerLines());
      const retryFrom = client.frames.length;
      client.send({ command: "agents/retry", projectId, agentName: AGENT });
      await client.waitFor(frame => frame.t === "agents" && statusOf(rowsOf(frame)) === STALE_STATUS, "stale retry", retryFrom, 2_000);
      assert.equal(pidsOf(await server.markerLines()).length, pidsAfterCollapse.length, "retry after collapse spawns nothing");

      // One-shot: the next expand clears the status and starts a new child.
      const reFrom = client.frames.length;
      client.send({ command: "agents/toggle-expand", projectId, agentName: AGENT });
      await client.waitFor(
        frame => frame.t === "agents" && sessionIds(rowsOf(frame)).length === 2 && statusOf(rowsOf(frame)) === undefined,
        "re-expanded without a carried status",
        reFrom,
        30_000,
      );
      const pidsNow = pidsOf(await server.markerLines());
      assert.equal(pidsNow.length, pidsAfterCollapse.length + 1, "the re-expand starts exactly one new child");
      assert.notEqual(pidsNow[pidsNow.length - 1]!, firstDiscoveryPid);
    } finally {
      await server?.dispose().catch(() => {});
      await rm(root, { recursive: true, force: true });
    }
  });

  it("cold capabilities spawn nothing and show No history yet", async () => {
    const root = await mkdtemp(join(tmpdir(), "acp-agents-cold-"));
    let server: UploadServer | undefined;
    try {
      server = await startUploadServer({
        agentScript: HISTORY_AGENT,
        root,
        env: { HISTORY_MARKER: join(root, "upload-marker.log"), HISTORY_CAPS: "list,load,resume" },
      });
      const client = await server.connect();
      await server.bindFresh(client);
      const runtime = server.runtime.server.projects.get(server.project.projectId)!;
      // Consented but never spawned: unconsented cold agents ask for permission instead.
      runtime.consent.grant(AGENT, runtime.catalog().find(candidate => candidate.name === AGENT)!.agentDefinition);
      const from = client.frames.length;
      client.send({ command: "agents/toggle-expand", projectId: server.project.projectId, agentName: AGENT });
      const frame = await client.waitFor(
        f => f.t === "agents" && hintLabels(rowsOf(f)).includes("No history yet"),
        "cold body",
        from,
        5_000,
      );
      assert.equal(hintLabels(rowsOf(frame)).includes("History unavailable"), false);
      assert.equal(pidsOf(await server.markerLines()).length, 0, "cold expansion spawns nothing");
    } finally {
      await server?.dispose().catch(() => {});
      await rm(root, { recursive: true, force: true });
    }
  });

  it("an unconsented cold agent asks for permission, and granting loads its history", async () => {
    const root = await mkdtemp(join(tmpdir(), "acp-agents-cold-grant-"));
    let server: UploadServer | undefined;
    try {
      server = await startUploadServer({
        agentScript: HISTORY_AGENT,
        root,
        env: { HISTORY_MARKER: join(root, "upload-marker.log"), HISTORY_CAPS: "list,load,resume", HISTORY_SESSIONS: "2" },
      });
      const client = await server.connect();
      await server.bindFresh(client);
      const projectId = server.project.projectId;
      const from = client.frames.length;
      client.send({ command: "agents/toggle-expand", projectId, agentName: AGENT });
      const asking = await client.waitFor(
        f => f.t === "agents" && hintLabels(rowsOf(f)).includes("Grant access…"),
        "permission block",
        from,
        5_000,
      );
      assert.equal(pidsOf(await server.markerLines()).length, 0, "nothing spawns before permission");
      const consentRow = rowsOf(asking).find(row => row.id === `agent:${AGENT}:consent`) as
        { confirm?: { revision?: string } } | undefined;
      const revision = consentRow?.confirm?.revision;
      assert.equal(typeof revision, "string", "the consent block carries its revision");

      const grantFrom = client.frames.length;
      client.send({ command: "agents/consent", projectId, agentName: AGENT, revision });
      await client.waitFor(
        f => f.t === "agents" && sessionIds(rowsOf(f)).length === 2,
        "history after grant",
        grantFrom,
        15_000,
      );
    } finally {
      await server?.dispose().catch(() => {});
      await rm(root, { recursive: true, force: true });
    }
  });

  it("sessionList without consent shows local rows and spawns nothing", async () => {
    const root = await mkdtemp(join(tmpdir(), "acp-agents-consent-"));
    let server: UploadServer | undefined;
    try {
      const started = await launched(root);
      server = started.server;
      const runtime = server.runtime.server.projects.get(server.project.projectId)!;
      const entry = runtime.catalog().find(candidate => candidate.name === AGENT)!;
      runtime.consent.revoke(AGENT, entry.agentDefinition);

      const { client } = started;
      const from = client.frames.length;
      client.send({ command: "agents/toggle-expand", projectId: server.project.projectId, agentName: AGENT });
      const frame = await client.waitFor(
        f => f.t === "agents" && hintLabels(rowsOf(f)).includes("Grant access…"),
        "consent leaf",
        from,
        5_000,
      );
      assert.equal(rowsOf(frame).some(row => row.source === "live"), false);
      assert.equal(pidsOf(await server.markerLines()).length, 1, "only the chat child exists");
    } finally {
      await server?.dispose().catch(() => {});
      await rm(root, { recursive: true, force: true });
    }
  });

  it("loadSession-only capabilities and no capabilities show local/unavailable rows and spawn nothing", async () => {
    const root = await mkdtemp(join(tmpdir(), "acp-agents-tiers-"));
    let server: UploadServer | undefined;
    try {
      const started = await launched(root);
      server = started.server;
      const { client } = started;
      const runtime = server.runtime.server.projects.get(server.project.projectId)!;
      const stores = runtime.stores();
      // Seed local metadata explicitly so the local tier has a row to show.
      stores.history.upsert({ agentName: AGENT, cwd: server.project.canonicalDir, sessionId: "local-1", title: "Local one" });

      stores.capabilities.update(AGENT, { sessionList: false, loadSession: true, sessionResume: false });
      const loadFrom = client.frames.length;
      client.send({ command: "agents/toggle-expand", projectId: server.project.projectId, agentName: AGENT });
      const localFrame = await client.waitFor(
        f => f.t === "agents" && sessionIds(rowsOf(f)).length > 0,
        "local rows",
        loadFrom,
        5_000,
      );
      assert.ok(rowsOf(localFrame).filter(row => row.type === "session").every(row => row.source === "local"));
      assert.equal(pidsOf(await server.markerLines()).length, 1);

      // Collapse, drop local metadata, then a no-capability record is unavailable.
      client.send({ command: "agents/toggle-expand", projectId: server.project.projectId, agentName: AGENT });
      await client.waitFor(f => f.t === "agents" && sessionIds(rowsOf(f)).length === 0, "collapsed", client.frames.length, 5_000);
      for (const entry of stores.history.entriesFor(AGENT, server.project.canonicalDir)) {
        stores.history.forget(AGENT, entry.cwd, entry.sessionId);
      }
      stores.capabilities.update(AGENT, { sessionList: false, loadSession: false, sessionResume: false });
      const noneFrom = client.frames.length;
      client.send({ command: "agents/toggle-expand", projectId: server.project.projectId, agentName: AGENT });
      const unavailable = await client.waitFor(
        f => f.t === "agents" && hintLabels(rowsOf(f)).includes("History unavailable"),
        "unavailable body",
        noneFrom,
        5_000,
      );
      assert.equal(sessionIds(rowsOf(unavailable)).length, 0);
      assert.equal(pidsOf(await server.markerLines()).length, 1, "a non-live tier never spawns");
    } finally {
      await server?.dispose().catch(() => {});
      await rm(root, { recursive: true, force: true });
    }
  });
});

describe("serverAgentsDiscovery: refresh on a collapsed row (quick-261128-esv)", function () {
  this.timeout(180_000);

  it("refresh on a collapsed live agent expands it and starts exactly one listing", async () => {
    const root = await mkdtemp(join(tmpdir(), "acp-agents-refresh-live-"));
    let server: UploadServer | undefined;
    try {
      const started = await launched(root, { HISTORY_SESSIONS: "3", HISTORY_PAGE: "2" });
      server = started.server;
      const { client, chatPid } = started;
      const projectId = server.project.projectId;
      const pidsBefore = pidsOf(await server.markerLines());
      const refreshFrom = client.frames.length;
      client.send({ command: "agents/refresh", projectId, agentName: AGENT });
      const frame = await client.waitFor(
        f => f.t === "agents" && sessionIds(rowsOf(f)).length === 2,
        "refresh listing",
        refreshFrom,
        30_000,
      );
      const rows = rowsOf(frame);
      assert.equal(rows.find(row => row.id === `agent:${AGENT}`)?.expanded, true, "refresh expands the collapsed row");
      assert.equal(statusOf(rows), undefined, "a served refresh posts no status");
      assert.deepEqual(sessionIds(rows), ["hist-session-03", "hist-session-02"]);
      const pidsAfter = pidsOf(await server.markerLines());
      assert.equal(pidsAfter.length, pidsBefore.length + 1, "refresh starts exactly one discovery child");
      assert.notEqual(pidsAfter[pidsAfter.length - 1], chatPid);
    } finally {
      await server?.dispose().catch(() => {});
      await rm(root, { recursive: true, force: true });
    }
  });

  it("refresh on a consent-less agent answers the stale status and spawns nothing", async () => {
    const root = await mkdtemp(join(tmpdir(), "acp-agents-refresh-stale-"));
    let server: UploadServer | undefined;
    try {
      const started = await launched(root);
      server = started.server;
      const runtime = server.runtime.server.projects.get(server.project.projectId)!;
      const entry = runtime.catalog().find(candidate => candidate.name === AGENT)!;
      runtime.consent.revoke(AGENT, entry.agentDefinition);
      const { client } = started;
      const pidsBefore = pidsOf(await server.markerLines());
      const from = client.frames.length;
      client.send({ command: "agents/refresh", projectId: server.project.projectId, agentName: AGENT });
      const answer = await client.waitFor(
        f => f.t === "agents" && statusOf(rowsOf(f)) === STALE_STATUS,
        "stale refresh",
        from,
        2_000,
      );
      assert.equal(sessionIds(rowsOf(answer)).length, 0);
      assert.equal(pidsOf(await server.markerLines()).length, pidsBefore.length, "a non-live refresh spawns nothing");
    } finally {
      await server?.dispose().catch(() => {});
      await rm(root, { recursive: true, force: true });
    }
  });

  it("the posted snapshot carries an explicit refreshable fact per agent row", async () => {
    const root = await mkdtemp(join(tmpdir(), "acp-agents-refreshable-"));
    let server: UploadServer | undefined;
    try {
      server = await startUploadServer({
        agentScript: HISTORY_AGENT,
        root,
        agentDefinitions: {
          [AGENT]: {
            command: process.execPath,
            args: [HISTORY_AGENT],
            displayName: "Upload Agent",
            env: {
              HISTORY_MARKER: join(root, "upload-marker.log"),
              HISTORY_CAPS: "list,load,resume",
              HISTORY_SESSIONS: "3",
              HISTORY_PAGE: "2",
            },
          },
          cold: {
            command: process.execPath,
            args: [HISTORY_AGENT],
            displayName: "Cold Agent",
            env: { HISTORY_MARKER: join(root, "cold-marker.log") },
          },
        },
      });
      const chatClient = await server.connect();
      await server.launch(chatClient, AGENT);
      // The initialize marker proves arrival, not the recorded capability.
      await server.waitForCapabilities(AGENT);
      const client = await server.connect();
      await server.bindFresh(client);
      const from = client.frames.length;
      client.send({ command: "agents/toggle-expand", projectId: server.project.projectId, agentName: AGENT });
      const frame = await client.waitFor(
        f => f.t === "agents" && sessionIds(rowsOf(f)).length === 2,
        "snapshot with the refreshable fact",
        from,
        30_000,
      );
      const rows = rowsOf(frame);
      assert.equal(rows.find(row => row.id === `agent:${AGENT}`)?.refreshable, true);
      assert.equal(rows.find(row => row.id === "agent:cold")?.refreshable, false);
    } finally {
      await server?.dispose().catch(() => {});
      await rm(root, { recursive: true, force: true });
    }
  });
});

describe("serverAgentsDiscovery: unbound connections", function () {
  this.timeout(180_000);

  it("an unbound refusal names the binding problem and the bind clears it", async () => {
    const root = await mkdtemp(join(tmpdir(), "acp-agents-unbound-"));
    let server: UploadServer | undefined;
    try {
      const started = await launched(root);
      server = started.server;
      const projectId = server.project.projectId;
      const client = await server.connect();
      const cases: Array<[Record<string, unknown>, string]> = [
        [{ command: "agents/toggle-expand", agentName: AGENT }, "Open a project to see its history."],
        [{ command: "agents/toggle-expand", projectId, agentName: AGENT }, "This tab is not connected to the project. Reload the page."],
      ];
      for (const [envelope, text] of cases) {
        const from = client.frames.length;
        client.send(envelope);
        await client.waitFor(frame => frame.t === "agents" && statusOf(rowsOf(frame)) === text, text, from, 5_000);
      }
      const from = client.frames.length;
      await server.bindFresh(client);
      const bound = await client.waitFor(frame => frame.t === "agents", "bound snapshot", from, 5_000);
      assert.equal(statusOf(rowsOf(bound)), undefined);
    } finally {
      await server?.dispose().catch(() => {});
      await rm(root, { recursive: true, force: true });
    }
  });
});
