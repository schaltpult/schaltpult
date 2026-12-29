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
import { HISTORY_AGENT } from "./support/smokeAgents.js";
import {
  AGENT,
  listedOrder,
  liveIds,
  loadMoreRow,
  recordPids,
  report,
  stopChat,
  timed,
} from "./support/historyWorkloadHarness.js";

describe("history workload: the tracer slice (57-11 Task 1)", function () {
  this.timeout(300_000);

  it("120 sessions over six pages: five load-more round trips, one process, six list requests, resources return", async () => {
    const root = await mkdtemp(join(tmpdir(), "acp-history-workload-1-"));
    let server: UploadServer | undefined;
    const allPids: number[] = [];
    try {
      server = await startUploadServer({
        agentScript: HISTORY_AGENT,
        root,
        env: {
          HISTORY_MARKER: join(root, "upload-marker.log"),
          HISTORY_CAPS: "list,load,resume",
          HISTORY_SESSIONS: "120",
          HISTORY_PAGE: "20",
        },
      });
      const live = server;
      const project = await live.selectProject();
      const runtime = live.runtime.server.projects.get(project.projectId)!;

      // A real chat launch records the capability cache and the exact agent definition
      // grant; stopping it leaves a baseline of no running agent process.
      const seed = await live.connect();
      const launched = await live.launch(seed);
      await live.waitForMarker(lines => lines.includes("initialize"), "seed initialize");
      await live.waitForChatReady(launched.chatId);
      await live.waitForCapabilities(AGENT);
      recordPids(allPids, await live.markerLines());
      await stopChat(live, seed, launched.chatId);
      for (const pid of allPids) await waitGone(pid);
      const baselineAlive = allPids.filter(alive).length;
      assert.equal(baselineAlive, 0, "baseline: no agent process is running");
      assert.equal(runtime.discovery.operations().length, 0, "baseline: no discovery operation");
      const seedPids = allPids.length;

      const client = await live.connect();
      await live.bindFresh(client);

      // Expand to the first page: this starts the discovery child.
      const expandMs = await timed(
        client,
        () => client.send({ command: "agents/toggle-expand", projectId: project.projectId, agentName: AGENT }),
        frame => frame.t === "agents" && liveIds(rowsOf(frame)).length === 20,
        "first page",
      );
      recordPids(allPids, await live.markerLines());
      assert.equal(runtime.discovery.operations().length, 1, "one operation for the expanded agent");
      assert.equal(allPids.length - seedPids, 1, "expand started exactly one discovery process");
      const discoveryPid = allPids[allPids.length - 1]!;
      assert.equal(alive(discoveryPid), true, "the discovery child is running");
      assert.ok(withinBudget(expandMs, EXPAND_CEILING_MS), `expand-to-first-page ${Math.round(expandMs)}ms exceeds ${EXPAND_CEILING_MS}ms`);

      // Five load-more clicks, each timed from the command to the first
      // snapshot whose live row count grew.
      const samples: number[] = [];
      let count = 20;
      for (let step = 1; step <= 5; step++) {
        const target = count + 20;
        samples.push(await timed(
          client,
          () => client.send({ command: "agents/load-more", projectId: project.projectId, agentName: AGENT }),
          frame => frame.t === "agents" && liveIds(rowsOf(frame)).length >= target,
          `load-more ${step}`,
        ));
        count = target;
        if (step < 5) assert.equal(runtime.discovery.operations().length, 1, "the one operation survives pagination");
      }

      const pidsAfterSweep = pidsOf(await live.markerLines());
      assert.equal(pidsAfterSweep.length, allPids.length, "no second discovery process during the sweep");
      const lines = await live.markerLines();
      assert.equal(lines.filter(line => line.startsWith("session-list")).length, 6, "exactly six session/list requests for six pages");
      const finalRows = latestAgents(client)!;
      assert.deepEqual(liveIds(finalRows), listedOrder(120), "120 live rows in the agent's page order");
      assert.equal(loadMoreRow(finalRows), undefined, "no Load more row after the last page");
      assert.equal(
        lines.filter(line => line.startsWith("initialize")).length,
        2,
        "one chat initialize and one discovery initialize, nothing else",
      );

      // Collapse releases the child and the operation.
      const collapseMs = await timed(
        client,
        () => client.send({ command: "agents/toggle-expand", projectId: project.projectId, agentName: AGENT }),
        frame => frame.t === "agents" && liveIds(rowsOf(frame)).length === 0,
        "collapse",
      );
      await waitGone(discoveryPid);
      await waitFor(() => runtime.discovery.operations().length === 0, "operations to return to baseline after collapse", 10_000);
      assert.equal(runtime.discovery.operations().length, 0, "operations returned to baseline after collapse");
      assert.equal(allPids.filter(alive).length, 0, "no agent process remains after collapse");

      const loadMore = summarize(samples);
      report("tracer", {
        sessions: 120,
        pages: 6,
        pids: allPids.length - seedPids,
        listRequests: lines.filter(line => line.startsWith("session-list")).length,
        expandMs: Math.round(expandMs),
        collapseMs: Math.round(collapseMs),
        loadMore,
        operationsAfter: runtime.discovery.operations().length,
        aliveAfter: allPids.filter(alive).length,
      });
      assert.ok(withinBudget(loadMore.p95Ms, LOAD_MORE_P95_BUDGET_MS), `load-more p95 ${loadMore.p95Ms}ms exceeds ${LOAD_MORE_P95_BUDGET_MS}ms`);

      const shutdown = await live.runtime.server.shutdown();
      assert.equal(shutdown.confirmed, true, `shutdown unconfirmed: ${JSON.stringify(shutdown)}`);
      assert.equal(shutdown.initiated, 0, "the ownership inventory was empty when shutdown began");
    } finally {
      await server?.dispose().catch(() => {});
      killLeftovers(allPids);
      await rm(root, { recursive: true, force: true });
    }
  });
});
