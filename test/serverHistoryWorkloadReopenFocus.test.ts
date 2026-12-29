import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  killLeftovers,
  latestAgents,
  rowsOf,
  startUploadServer,
  type UploadClient,
  type UploadFrame,
  type UploadProject,
  type UploadServer,
} from "./support/uploadServerHarness.js";
import { pidsOf } from "./support/serverWaits.js";
import {
  EXPAND_CEILING_MS,
  FOCUS_P95_BUDGET_MS,
  LOAD_MORE_P95_BUDGET_MS,
  summarize,
  withinBudget,
} from "./support/workloadStats.js";
import { alive, waitGone } from "./support/pids.js";
import { waitFor, waitForAsync } from "./support/waitFor.js";
import {
  AGENT,
  REPLAY,
  expectedReplay,
  listedOrder,
  liveIds,
  recordPids,
  replayedTexts,
  report,
  seedProject,
  startWorkload,
  timed,
  unexpectedLines,
} from "./support/historyWorkloadHarness.js";

describe("history workload: explicit reopens, replay and focus (57-11 Task 2 Case 2, Case 6)", function () {
  this.timeout(420_000);

  it("five different reopens cost one load each, a 200-item replay is restored, and focusing an open session costs no request", async () => {
    const root = await mkdtemp(join(tmpdir(), "acp-history-workload-3-"));
    let server: UploadServer | undefined;
    const allPids: number[] = [];
    try {
      server = await startWorkload(root, { HISTORY_REPLAY_ITEMS: String(REPLAY) });
      const live = server;
      const project = await live.selectProject();
      await seedProject(live, project, allPids);
      const runtime = live.runtime.server.projects.get(project.projectId)!;
      const markerBase = (await live.markerLines()).length;

      const a = await live.connect();
      await live.bindFresh(a, project);
      const expandMs = await timed(
        a,
        () => a.send({ command: "agents/toggle-expand", projectId: project.projectId, agentName: AGENT }),
        frame => frame.t === "agents" && liveIds(rowsOf(frame)).length === 20,
        "first page",
      );
      const discoveryPid = recordPids(allPids, await live.markerLines())[0]!;
      assert.ok(withinBudget(expandMs, EXPAND_CEILING_MS), `expand ${Math.round(expandMs)}ms exceeds ${EXPAND_CEILING_MS}ms`);
      assert.deepEqual(unexpectedLines(await live.markerLines(), markerBase), [], "expanding cost only initialize and session/list");

      // Five different sessions, one explicit reopen each.
      const sessions = listedOrder(120, 5);
      const chatOf = new Map<string, string>();
      const reopenMs: number[] = [];
      for (const [index, sessionId] of sessions.entries()) {
        const from = a.frames.length;
        const started = performance.now();
        a.send({ command: "agents/open-session", projectId: project.projectId, agentName: AGENT, cwd: project.canonicalDir, sessionId });
        const view = await a.waitFor(frame => frame.t === "view" && frame.view === "show-chat", `${sessionId} chat`, from, 30_000);
        const chatId = String(view.chatId);
        await a.waitFor(frame => frame.t === "load/overlay" && frame.chatId === chatId && frame.up === false, `${sessionId} loaded`, from, 60_000);
        reopenMs.push(performance.now() - started);
        chatOf.set(sessionId, chatId);
        const lines = await live.markerLines();
        assert.equal(lines.filter(line => line === `session-load ${sessionId}`).length, 1, `exactly one load request for ${sessionId}`);
        assert.equal(lines.filter(line => line.startsWith("session-load")).length, index + 1, "no other session was loaded");
        assert.deepEqual(replayedTexts(a.frames.slice(from), chatId), expectedReplay, `${sessionId} restored all ${REPLAY} replayed items in order`);
      }
      assert.equal(new Set(chatOf.values()).size, 5, "five distinct chats");
      const afterReopens = await live.markerLines();
      assert.equal(afterReopens.filter(line => line.startsWith("session-new")).length, 0, "a reopen never creates a session");
      assert.equal(afterReopens.filter(line => line.startsWith("replayed ")).length, 5, "the agent replayed five transcripts");
      const chatPids = recordPids(allPids, afterReopens);
      assert.equal(chatPids.length, 5, "one process per reopened chat");
      assert.equal(runtime.application()?.registry.all().length, 5, "five chats in the registry");

      // A second tab binding after the reopens receives the replayed items in
      // its chat snapshot.
      const b = await live.connect();
      const bFrom = b.frames.length;
      await live.bindFresh(b, project);
      const snapshot = await b.waitFor(frame => frame.t === "snapshot", "second tab snapshot", bFrom, 30_000);
      const seen = new Set(JSON.stringify(snapshot).match(/Replayed item \d+/g) ?? []);
      assert.deepEqual([...seen].sort(), [...expectedReplay].sort(), "the chat snapshot carries all 200 replayed items");

      // Focusing an already-open session: twenty alternations, zero requests.
      const markerBefore = await live.markerLines();
      const focusSamples: number[] = [];
      for (let round = 0; round < 20; round++) {
        const target = sessions[round % sessions.length]!;
        const chatId = chatOf.get(target)!;
        focusSamples.push(await timed(
          a,
          () => a.send({ command: "agents/open-session", projectId: project.projectId, agentName: AGENT, cwd: project.canonicalDir, sessionId: target }),
          frame => frame.t === "view" && frame.view === "show-chat" && frame.chatId === chatId,
          `focus ${target}`,
        ));
      }
      assert.deepEqual(await live.markerLines(), markerBefore, "focusing an open session caused no ACP request of any kind");
      assert.equal(runtime.application()?.registry.all().length, 5, "focusing opened no chat");

      // Case 6: close every client; the discovery operation and its process go,
      // the five live chats stay and are the only owned processes.
      a.ws.close();
      b.ws.close();
      await waitForAsync(() => runtime.discovery.operations().length === 0, "discovery operations released");
      await waitGone(discoveryPid);
      assert.equal(allPids.filter(alive).length, 5, "only the five live chats' processes remain");
      assert.ok(chatPids.every(alive), "each live chat's process is its own");

      const focus = summarize(focusSamples);
      report("reopen-and-focus", {
        reopens: 5,
        replayItems: REPLAY,
        loadRequests: afterReopens.filter(line => line.startsWith("session-load")).length,
        reopenMsMax: Math.round(Math.max(...reopenMs)),
        expandMs: Math.round(expandMs),
        focus,
        liveChats: runtime.application()?.registry.all().length,
        ownedProcessesBeforeShutdown: allPids.filter(alive).length,
      });
      assert.ok(withinBudget(focus.p95Ms, FOCUS_P95_BUDGET_MS), `focus p95 ${focus.p95Ms}ms exceeds ${FOCUS_P95_BUDGET_MS}ms`);
      assert.ok(focus.n >= 10, "at least ten focus measurements");

      const shutdown = await live.runtime.server.shutdown();
      assert.equal(shutdown.confirmed, true, `shutdown unconfirmed: ${JSON.stringify(shutdown)}`);
      assert.equal(shutdown.initiated, 5, "the ownership inventory held exactly the five live chats");
      assert.equal(shutdown.unconfirmed, 0, "the inventory is empty after shutdown");
      for (const pid of allPids) await waitGone(pid);
    } finally {
      await server?.dispose().catch(() => {});
      killLeftovers(allPids);
      await rm(root, { recursive: true, force: true });
    }
  });
});
