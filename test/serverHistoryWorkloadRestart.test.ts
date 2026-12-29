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
  hintLabels,
  liveIds,
  readPersisted,
  recordPids,
  report,
  seedProject,
  sessionRowIds,
  startWorkload,
  timed,
} from "./support/historyWorkloadHarness.js";

describe("history workload: a restart mid-run restores persisted slices only (57-11 Task 2 Case 3)", function () {
  this.timeout(420_000);

  it("keeps the 50-entry and 120-code-unit caps, restores no transient state and forgets pre-restart operations", async () => {
    const root = await mkdtemp(join(tmpdir(), "acp-history-workload-4-"));
    let first: UploadServer | undefined;
    let second: UploadServer | undefined;
    const allPids: number[] = [];
    try {
      first = await startWorkload(root);
      const project = await first.selectProject();
      await seedProject(first, project, allPids);
      const runtime = first.runtime.server.projects.get(project.projectId)!;

      // Sixty sessions recorded for one agent through the real store; titles
      // are longer than the 120 code-unit cap.
      const store = runtime.stores().history;
      for (let index = 1; index <= 60; index++) {
        store.upsert({
          agentName: AGENT,
          cwd: project.canonicalDir,
          sessionId: `recorded-${String(index).padStart(2, "0")}`,
          title: `${String(index).padStart(2, "0")}-${"t".repeat(128)}`,
        });
      }
      assert.equal(store.entriesFor(AGENT, project.canonicalDir).length, 50, "the live store keeps at most 50 entries");

      // Transient state before the restart: an expanded listing with a cursor.
      const client = await first.connect();
      await first.bindFresh(client, project);
      client.send({ command: "agents/toggle-expand", projectId: project.projectId, agentName: AGENT });
      await client.waitFor(frame => frame.t === "agents" && liveIds(rowsOf(frame)).length === 20, "first page", 0, 30_000);
      client.send({ command: "agents/load-more", projectId: project.projectId, agentName: AGENT });
      await client.waitFor(frame => frame.t === "agents" && liveIds(rowsOf(frame)).length === 40, "second page", 0, 30_000);
      recordPids(allPids, await first.markerLines());
      const preRestartOperations = runtime.discovery.operations().map(operation => operation.operationId);
      assert.equal(preRestartOperations.length, 1, "one operation before the restart");

      const firstShutdown = await first.runtime.server.shutdown();
      assert.equal(firstShutdown.confirmed, true, `shutdown unconfirmed: ${JSON.stringify(firstShutdown)}`);
      await first.dispose();
      first = undefined;
      for (const pid of allPids) await waitGone(pid);

      const persisted = await readPersisted(root, project);
      assert.equal(persisted.entries.length, 50, "the document holds exactly 50 entries");
      assert.deepEqual(
        persisted.entries.map(entry => entry.sessionId),
        Array.from({ length: 50 }, (_, index) => `recorded-${String(index + 11).padStart(2, "0")}`),
        "the oldest ten were dropped, insertion order kept",
      );
      assert.ok(persisted.entries.every(entry => (entry.title ?? "").length === 120), "every title is capped at 120 code units");
      assert.equal(persisted.capabilities?.sessionList, true);

      // The restarted server over the same state root.
      const restarted = await startWorkload(root, {}, project);
      second = restarted;
      const pidsBeforeBind = pidsOf(await restarted.markerLines()).length;
      const restoredRuntime = restarted.runtime.server.projects.get(restarted.project.projectId)!;
      assert.equal(restarted.project.projectId, project.projectId, "the same project is presented after the restart");
      const docs = restarted.runtime.server.historyDocuments.forProject(restarted.project.projectId);
      assert.deepEqual(
        docs.history.entriesFor(AGENT, project.canonicalDir).map(entry => ({
          sessionId: entry.sessionId,
          title: entry.title,
          createdAt: entry.createdAt,
          lastActiveAt: entry.lastActiveAt,
        })),
        persisted.entries.map(entry => ({
          sessionId: entry.sessionId,
          title: entry.title,
          createdAt: entry.createdAt,
          lastActiveAt: entry.lastActiveAt,
        })),
        "exactly the persisted metadata is restored",
      );
      assert.equal(docs.capabilities.get(AGENT)?.sessionList, true, "the saved capability is restored");

      // Nothing transient survives: no operation, no id, no child, collapsed.
      assert.equal(restoredRuntime.discovery.operations().length, 0, "no discovery operation after the restart");
      for (const id of preRestartOperations) {
        assert.equal(restoredRuntime.discovery.state(id), undefined, "a pre-restart operation id is unknown");
        assert.equal(restoredRuntime.discovery.retain(id), false, "a pre-restart operation id cannot be retained");
      }
      const reborn = await restarted.connect();
      const from = reborn.frames.length;
      await restarted.bindFresh(reborn, restarted.project);
      const collapsed = await reborn.waitFor(frame => frame.t === "agents", "collapsed snapshot", from, 30_000);
      assert.equal(sessionRowIds(rowsOf(collapsed)).length, 0, "the restarted snapshot lists no session");
      assert.equal(hintLabels(rowsOf(collapsed)).length, 0, "the restarted snapshot carries no status or hint");
      assert.equal(pidsOf(await restarted.markerLines()).length, pidsBeforeBind, "binding a tab spawned nothing");

      // A fresh expansion re-reads the agent: page one again, a new child.
      const expandMs = await timed(
        reborn,
        () => reborn.send({ command: "agents/toggle-expand", projectId: restarted.project.projectId, agentName: AGENT }),
        frame => frame.t === "agents" && liveIds(rowsOf(frame)).length === 20,
        "re-expand after restart",
      );
      const fresh = recordPids(allPids, await restarted.markerLines());
      assert.equal(fresh.length, 1, "the re-expansion started exactly one new child");
      assert.ok(withinBudget(expandMs, EXPAND_CEILING_MS), `post-restart expand ${Math.round(expandMs)}ms exceeds ${EXPAND_CEILING_MS}ms`);
      reborn.ws.close();
      await waitForAsync(() => restoredRuntime.discovery.operations().length === 0, "operations released after the restart");
      await waitGone(fresh[0]!);

      report("restart", {
        recorded: 60,
        persisted: persisted.entries.length,
        titleLength: persisted.entries[0]!.title!.length,
        operationsBefore: preRestartOperations.length,
        operationsAfter: restoredRuntime.discovery.operations().length,
        postRestartExpandMs: Math.round(expandMs),
      });
      const secondShutdown = await restarted.runtime.server.shutdown();
      assert.equal(secondShutdown.confirmed, true);
      assert.equal(secondShutdown.initiated, 0);
    } finally {
      await first?.dispose().catch(() => {});
      await second?.dispose().catch(() => {});
      killLeftovers(allPids);
      await rm(root, { recursive: true, force: true });
    }
  });
});
