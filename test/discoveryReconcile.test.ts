// 57-04 (HIST-03): the complete-sweep reconcile is the ONLY local-metadata
// prune path. It prunes exactly the local entries of one (agent, cwd) missing
// from the accumulated union plus the ids of currently open sessions, and
// nothing at all when the sweep did not finish cleanly.
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "mocha";
import { createHistoryStore } from "../src/chat/historyStore.js";
import { reconcileCompleteSweep } from "../src/server/discoveryReconcile.js";
import { startUploadServer, type UploadServer } from "./support/uploadServerHarness.js";
import { memoryState } from "./support/memoryState.js";

const AGENT = "smoke";

function seeded() {
  const store = createHistoryStore(memoryState(), { flushMs: 5 });
  store.upsert({ agentName: AGENT, cwd: "/ws", sessionId: "remote-1" });
  store.upsert({ agentName: AGENT, cwd: "/ws", sessionId: "remote-2" });
  store.upsert({ agentName: AGENT, cwd: "/ws", sessionId: "local-only" });
  store.upsert({ agentName: AGENT, cwd: "/other", sessionId: "other-cwd" });
  store.upsert({ agentName: "other-agent", cwd: "/ws", sessionId: "other-agent" });
  return store;
}

const ids = (store: ReturnType<typeof seeded>): string[] =>
  store.snapshot().map(entry => entry.sessionId).sort();

describe("discoveryReconcile: the one safe prune (57-04, HIST-03)", function () {
  this.timeout(60_000);

  it("prunes exactly the (agent, cwd) entries absent from the complete union", () => {
    const store = seeded();
    const pruned = reconcileCompleteSweep({
      history: store,
      agentName: AGENT,
      cwd: "/ws",
      rows: [{ sessionId: "remote-1" }, { sessionId: "remote-2" }],
      openSessionIds: [],
    });
    assert.equal(pruned, 1);
    assert.deepEqual(ids(store), ["other-agent", "other-cwd", "remote-1", "remote-2"]);
  });

  it("protects a local entry whose session is open in a live chat", () => {
    const store = seeded();
    const pruned = reconcileCompleteSweep({
      history: store,
      agentName: AGENT,
      cwd: "/ws",
      rows: [{ sessionId: "remote-1" }, { sessionId: "remote-2" }],
      openSessionIds: ["local-only"],
    });
    assert.equal(pruned, 0);
    assert.ok(store.entryFor(AGENT, "/ws", "local-only"));
  });

  it("running the same sweep twice prunes nothing the second time", () => {
    const store = seeded();
    const input = {
      history: store,
      agentName: AGENT,
      cwd: "/ws",
      rows: [{ sessionId: "remote-1" }, { sessionId: "remote-2" }],
      openSessionIds: [] as string[],
    };
    assert.equal(reconcileCompleteSweep(input), 1);
    const afterFirst = ids(store);
    assert.equal(reconcileCompleteSweep(input), 0);
    assert.deepEqual(ids(store), afterFirst);
  });

  it("cannot prune with a false flag: the module always completes, and the store refuses otherwise", () => {
    const store = seeded();
    // A complete union with no rows prunes the pair — proving the module's
    // flags are true without exposing them as input.
    assert.equal(reconcileCompleteSweep({
      history: store, agentName: AGENT, cwd: "/ws", rows: [], openSessionIds: [],
    }), 3);
    assert.deepEqual(ids(store), ["other-agent", "other-cwd"]);

    const guarded = seeded();
    for (const flags of [
      { complete: false, cwdFiltered: true, errorFree: true },
      { complete: true, cwdFiltered: false, errorFree: true },
      { complete: true, cwdFiltered: true, errorFree: false },
    ]) {
      assert.equal(guarded.reconcile({ agentName: AGENT, cwd: "/ws", sessions: [], ...flags }), 0);
    }
    assert.equal(ids(guarded).length, 5);
  });

  it("a completed real sweep prunes through the composition root; an errored sweep does not", async () => {
    const root = await mkdtemp(join(tmpdir(), "acp-reconcile-"));
    let server: UploadServer | undefined;
    let failing: UploadServer | undefined;
    try {
      server = await startUploadServer({
        root,
        agentScript: join(process.cwd(), "test/support/discoveryFailureAgent.ts"),
        env: { DISCOVERY_MODE: "pages", DISCOVERY_MARKER: join(root, "discovery-complete.log") },
      });
      const project = await server.selectProject();
      const runtime = server.runtime.server.projects.get(project.projectId);
      assert.ok(runtime);
      const stores = server.runtime.server.historyDocuments.forProject(project.projectId);
      stores.history.upsert({ agentName: AGENT, cwd: project.canonicalDir, sessionId: "local-only" });
      stores.history.upsert({ agentName: AGENT, cwd: "/elsewhere", sessionId: "other-cwd" });
      const agentDefinition = runtime.catalog().find(entry => entry.name === AGENT)!.agentDefinition;
      runtime.consent.grant(AGENT, agentDefinition);

      const started = await runtime.discovery.start(AGENT);
      assert.equal(started.outcome.status, "ok");
      let outcome = started.outcome as { status: "ok"; nextCursor: string | null };
      while (outcome.nextCursor !== null) {
        const next = await runtime.discovery.loadMore(started.operationId);
        assert.equal(next.status, "ok");
        outcome = next as { status: "ok"; nextCursor: string | null };
      }
      assert.equal(stores.history.entryFor(AGENT, project.canonicalDir, "local-only"), undefined, "the complete sweep pruned the local entry");
      assert.ok(stores.history.entryFor(AGENT, "/elsewhere", "other-cwd"), "a foreign cwd survives");

      // A second project with a sweep that errors on page two.
      failing = await startUploadServer({
        root,
        agentScript: join(process.cwd(), "test/support/discoveryFailureAgent.ts"),
        env: { DISCOVERY_MODE: "list-error-second-page", DISCOVERY_MARKER: join(root, "discovery-error.log") },
        projectDir: await mkdtemp(join(root, "project-")),
      });
      const errorProject = await failing.selectProject();
      const errorRuntime = failing.runtime.server.projects.get(errorProject.projectId);
      assert.ok(errorRuntime);
      const errorStores = failing.runtime.server.historyDocuments.forProject(errorProject.projectId);
      errorStores.history.upsert({ agentName: AGENT, cwd: errorProject.canonicalDir, sessionId: "local-only" });
      errorRuntime.consent.grant(AGENT, errorRuntime.catalog().find(entry => entry.name === AGENT)!.agentDefinition);
      const errorStart = await errorRuntime.discovery.start(AGENT);
      assert.equal(errorStart.outcome.status, "ok");
      const failed = await errorRuntime.discovery.loadMore(errorStart.operationId);
      assert.equal(failed.status, "error");
      assert.ok(errorStores.history.entryFor(AGENT, errorProject.canonicalDir, "local-only"), "an errored sweep deletes nothing");
    } finally {
      await failing?.dispose().catch(() => {});
      await server?.dispose().catch(() => {});
      await rm(root, { recursive: true, force: true });
    }
  });
});
