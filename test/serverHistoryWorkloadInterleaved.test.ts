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
  Tab,
  listedOrder,
  liveCount,
  liveIds,
  loadMoreRow,
  recordPids,
  report,
  seedProject,
  startWorkload,
  timed,
  unexpectedLines,
} from "./support/historyWorkloadHarness.js";

describe("history workload: two projects, three clients, interleaved discovery (57-11 Task 2 Case 1, Case 6)", function () {
  this.timeout(420_000);

  it("interleaves expand, load-more, collapse, refresh and disconnect with independent rows, then returns every resource", async () => {
    const root = await mkdtemp(join(tmpdir(), "acp-history-workload-2-"));
    let server: UploadServer | undefined;
    const allPids: number[] = [];
    try {
      server = await startWorkload(root);
      const live = server;
      const p1 = await live.selectProject();
      await seedProject(live, p1, allPids);
      const p2 = await live.selectProject();
      await seedProject(live, p2, allPids);
      const runtimeOf = (project: UploadProject) => live.runtime.server.projects.get(project.projectId)!;
      const operations = (project: UploadProject): number => runtimeOf(project).discovery.operations().length;
      assert.equal(allPids.filter(alive).length, 0, "baseline: no agent process is running");
      assert.equal(operations(p1) + operations(p2), 0, "baseline: no discovery operation in either project");
      const markerBase = (await live.markerLines()).length;

      const a: Tab = { name: "A", client: await live.connect(), project: p1 };
      const b: Tab = { name: "B", client: await live.connect(), project: p1 };
      const c: Tab = { name: "C", client: await live.connect(), project: p2 };
      for (const tab of [a, b, c]) await live.bindFresh(tab.client, tab.project);

      const expandSamples: number[] = [];
      const loadMoreSamples: number[] = [];
      let firstPages = 0;
      let loadMores = 0;

      const expected = (counts: readonly [number, number, number | undefined]): void => {
        assert.equal(liveCount(a), counts[0], "A's live rows");
        assert.equal(liveCount(b), counts[1], "B's live rows");
        if (counts[2] !== undefined) assert.equal(liveCount(c), counts[2], "C's live rows");
      };
      const expand = async (tab: Tab): Promise<void> => {
        expandSamples.push(await timed(
          tab.client,
          () => tab.client.send({ command: "agents/toggle-expand", projectId: tab.project.projectId, agentName: AGENT }),
          frame => frame.t === "agents" && liveIds(rowsOf(frame)).length === 20,
          `${tab.name} expand`,
        ));
        firstPages += 1;
        const fresh = recordPids(allPids, await live.markerLines());
        assert.equal(fresh.length, 1, `${tab.name}'s expand started exactly one discovery process`);
        tab.pid = fresh[0];
      };
      const loadMore = async (tab: Tab, to: number): Promise<void> => {
        loadMoreSamples.push(await timed(
          tab.client,
          () => tab.client.send({ command: "agents/load-more", projectId: tab.project.projectId, agentName: AGENT }),
          frame => frame.t === "agents" && liveIds(rowsOf(frame)).length >= to,
          `${tab.name} load-more to ${to}`,
        ));
        loadMores += 1;
        assert.equal(liveCount(tab), to, `${tab.name} gained exactly one page`);
      };
      const collapse = async (tab: Tab): Promise<void> => {
        await timed(
          tab.client,
          () => tab.client.send({ command: "agents/toggle-expand", projectId: tab.project.projectId, agentName: AGENT }),
          frame => frame.t === "agents" && liveIds(rowsOf(frame)).length === 0,
          `${tab.name} collapse`,
        );
        if (tab.pid !== undefined) await waitGone(tab.pid);
        tab.pid = undefined;
      };
      const trackedPids = (): number[] => [a, b, c].map(tab => tab.pid).filter((pid): pid is number => pid !== undefined);

      // Three clients expand the same agent: three operations, three processes.
      await expand(a);
      await expand(b);
      await expand(c);
      expected([20, 20, 20]);
      assert.equal(operations(p1), 2, "two operations in P1");
      assert.equal(operations(p2), 1, "one operation in P2");
      assert.equal(new Set(trackedPids()).size, 3, "three distinct discovery processes");

      await loadMore(a, 40);
      expected([40, 20, 20]);
      await loadMore(c, 40);
      expected([40, 20, 40]);
      await loadMore(b, 40);
      expected([40, 40, 40]);

      await collapse(a);
      expected([0, 40, 40]);
      assert.equal(operations(p1), 1, "collapsing A released only A's operation");
      assert.equal(alive(b.pid!), true, "B keeps its child");

      // B's refresh replaces only B's child and restarts only B's cursor.
      const bOld = b.pid!;
      b.client.send({ command: "agents/refresh", projectId: p1.projectId, agentName: AGENT });
      firstPages += 1;
      await waitForAsync(async () => {
        const fresh = recordPids(allPids, await live.markerLines());
        if (fresh.length > 0) b.pid = fresh[0];
        return b.pid !== bOld;
      }, "B's refreshed child");
      await waitGone(bOld);
      await waitForAsync(() => liveCount(b) === 20, "B's refreshed first page");
      expected([0, 20, 40]);
      assert.equal(alive(c.pid!), true, "C's child is untouched by B's refresh");

      await loadMore(c, 60);
      expected([0, 20, 60]);
      await expand(a);
      expected([20, 20, 60]);
      await loadMore(b, 40);
      expected([20, 40, 60]);

      // C disconnects: only C's operation is released, A and B keep their rows.
      const cPid = c.pid!;
      c.client.ws.close();
      await waitForAsync(() => operations(p2) === 0, "C's operation released");
      await waitGone(cPid);
      expected([20, 40, undefined]);
      assert.equal(operations(p1), 2, "P1's operations are untouched by C leaving");

      // A paginates to exhaustion (its child retires with the cursor); B follows.
      for (let to = 40; to <= 120; to += 20) await loadMore(a, to);
      expected([120, 40, undefined]);
      assert.equal(loadMoreRow(latestAgents(a.client)!), undefined, "A shows no Load more row at the end");
      assert.deepEqual(liveIds(latestAgents(a.client)!), listedOrder(120), "A's 120 rows are in the agent's page order");
      for (let to = 60; to <= 100; to += 20) await loadMore(b, to);
      expected([120, 100, undefined]);
      assert.deepEqual(liveIds(latestAgents(b.client)!), listedOrder(120, 100), "B's rows keep the agent's page order");

      // Everything but the expand and list traffic stayed off the agents.
      const lines = await live.markerLines();
      assert.deepEqual(unexpectedLines(lines, markerBase), [], "expand, refresh and load-more cost only initialize and session/list");
      assert.equal(
        lines.slice(markerBase).filter(line => line.startsWith("session-list")).length,
        firstPages + loadMores,
        "one session/list per first page and per load-more",
      );
      assert.equal(lines.some(line => line.startsWith("session-load") || line.startsWith("session-new")), false);

      await collapse(b);
      await collapse(a);
      expected([0, 0, undefined]);

      // Case 6: after every client closes, every operation and process is gone.
      a.client.ws.close();
      b.client.ws.close();
      await waitForAsync(() => operations(p1) === 0 && operations(p2) === 0, "every operation released");
      for (const pid of allPids) await waitGone(pid);
      assert.equal(allPids.filter(alive).length, 0, "every discovery process is dead");

      const expandSummary = summarize(expandSamples);
      const loadMoreSummary = summarize(loadMoreSamples);
      report("three-clients-two-projects", {
        projects: 2,
        clients: 3,
        expand: expandSummary,
        loadMore: loadMoreSummary,
        firstPages,
        loadMores,
        sessionListLines: lines.slice(markerBase).filter(line => line.startsWith("session-list")).length,
        operationsAfter: operations(p1) + operations(p2),
        aliveAfter: allPids.filter(alive).length,
      });
      assert.ok(withinBudget(expandSummary.maxMs, EXPAND_CEILING_MS), `expand max ${expandSummary.maxMs}ms exceeds ${EXPAND_CEILING_MS}ms`);
      assert.ok(withinBudget(loadMoreSummary.p95Ms, LOAD_MORE_P95_BUDGET_MS), `load-more p95 ${loadMoreSummary.p95Ms}ms exceeds ${LOAD_MORE_P95_BUDGET_MS}ms`);
      assert.ok(loadMoreSummary.n >= 10, "at least ten load-more measurements");

      const shutdown = await live.runtime.server.shutdown();
      assert.equal(shutdown.confirmed, true, `shutdown unconfirmed: ${JSON.stringify(shutdown)}`);
      assert.equal(shutdown.initiated, 0, "no process was owned when shutdown began");
      assert.equal(shutdown.unconfirmed, 0);
    } finally {
      await server?.dispose().catch(() => {});
      killLeftovers(allPids);
      await rm(root, { recursive: true, force: true });
    }
  });
});
