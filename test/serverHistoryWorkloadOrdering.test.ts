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
  listedOrder,
  liveIds,
  recordPids,
  report,
  seedProject,
  sessionRowIds,
  startWorkload,
} from "./support/historyWorkloadHarness.js";

describe("history workload: empty, adjacency and ordering (57-11 Task 2 Case 4)", function () {
  this.timeout(420_000);

  it("local rows with equal lastActiveAt keep store insertion order across restarts", async () => {
    const root = await mkdtemp(join(tmpdir(), "acp-history-workload-6-"));
    let server: UploadServer | undefined;
    const allPids: number[] = [];
    try {
      // A load-only agent: no list capability, so the local tier is the source.
      const env = { HISTORY_CAPS: "load" };
      server = await startWorkload(root, env);
      const project = await server.selectProject();
      await seedProject(server, project, allPids);
      await server.runtime.server.shutdown();
      await server.dispose();
      server = undefined;

      const insertion = ["tie-c", "tie-a", "tie-e", "tie-b", "tie-d"];
      const stamp = 1_700_000_100_000;
      await writeFile(join(root, "state", "history.json"), JSON.stringify({
        version: 1,
        projects: {
          [project.projectId]: {
            version: 1,
            agents: {
              [AGENT]: insertion.map(sessionId => ({
                cwd: project.canonicalDir,
                sessionId,
                title: `Title ${sessionId}`,
                createdAt: stamp - 60_000,
                lastActiveAt: stamp,
              })),
            },
          },
        },
      }));

      for (let restart = 1; restart <= 3; restart++) {
        server = await startWorkload(root, env, project);
        const client = await server.connect();
        await server.bindFresh(client, server.project);
        const from = client.frames.length;
        client.send({ command: "agents/toggle-expand", projectId: server.project.projectId, agentName: AGENT });
        const listed = await client.waitFor(
          frame => frame.t === "agents" && sessionRowIds(rowsOf(frame)).length === insertion.length,
          `local rows after start ${restart}`,
          from,
          30_000,
        );
        assert.deepEqual(sessionRowIds(rowsOf(listed)), insertion, `start ${restart}: equal timestamps keep insertion order`);
        assert.equal(pidsOf(await server.markerLines()).length, allPids.length, "the local tier spawned nothing");
        client.ws.close();
        const shutdown = await server.runtime.server.shutdown();
        assert.equal(shutdown.confirmed, true);
        await server.dispose();
        server = undefined;
      }
      report("equal-timestamp-local", { rows: insertion.length, restarts: 3, order: insertion });
    } finally {
      await server?.dispose().catch(() => {});
      killLeftovers(allPids);
      await rm(root, { recursive: true, force: true });
    }
  });

  for (const mode of ["ascending"] as const) {
    it(`live rows keep the agent's page order and are never re-sorted (${mode} timestamps) across a restart`, async () => {
      const root = await mkdtemp(join(tmpdir(), `acp-history-workload-7-${mode}-`));
      let server: UploadServer | undefined;
      const allPids: number[] = [];
      try {
        const env = { HISTORY_UPDATED: mode };
        server = await startWorkload(root, env);
        const project = await server.selectProject();
        await seedProject(server, project, allPids);
        for (let start = 1; start <= 2; start++) {
          if (start === 2) {
            await server.runtime.server.shutdown();
            await server.dispose();
            server = await startWorkload(root, env, project);
          }
          const current: UploadServer = server;
          const client: UploadClient = await current.connect();
          await current.bindFresh(client, current.project);
          client.send({ command: "agents/toggle-expand", projectId: current.project.projectId, agentName: AGENT });
          await client.waitFor(frame => frame.t === "agents" && liveIds(rowsOf(frame)).length === 20, "first page", 0, 30_000);
          client.send({ command: "agents/load-more", projectId: current.project.projectId, agentName: AGENT });
          await client.waitFor(frame => frame.t === "agents" && liveIds(rowsOf(frame)).length === 40, "second page", 0, 30_000);
          assert.deepEqual(liveIds(latestAgents(client)!), listedOrder(120, 40), `start ${start}: the agent's order is kept under ${mode} timestamps`);
          recordPids(allPids, await current.markerLines());
          client.ws.close();
          const runtimeNow = current.runtime.server.projects.get(current.project.projectId)!;
          await waitForAsync(() => runtimeNow.discovery.operations().length === 0, "operations released");
        }
        report(`live-order-${mode}`, { rows: 40, starts: 2 });
      } finally {
        await server?.dispose().catch(() => {});
        killLeftovers(allPids);
        await rm(root, { recursive: true, force: true });
      }
    });
  }

});
