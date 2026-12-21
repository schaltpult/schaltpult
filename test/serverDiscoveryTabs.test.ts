// 57-05 (HIST-04/HIST-05, T-57-15/T-57-16/T-57-18): two tabs of one project
// expand the same agent independently — two operations, two child processes,
// two cursors. Collapse, refresh, load-more and disconnect in one tab never
// change the other's rows or kill its child; a socket close releases only the
// operations that connection held, and shutdown retires every project's.
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pidsOf } from "./support/serverWaits.js";
import { startUploadServer, type UploadClient, type UploadFrame, type UploadServer, type UploadProject } from "./support/uploadServerHarness.js";
import { delay } from "./support/ticks.js";
import { alive, waitGone } from "./support/pids.js";

const HISTORY_AGENT = join(process.cwd(), "test/support/historyAgent.ts");
const AGENT = "smoke";


function killLeftovers(pids: number[]): void {
  for (const pid of pids) {
    try {
      if (alive(pid)) process.kill(pid, "SIGKILL");
    } catch {
      // already gone
    }
  }
}

function rowsOf(frame: UploadFrame): Array<Record<string, unknown>> {
  const snapshot = frame.snapshot as { rows?: unknown } | undefined;
  return Array.isArray(snapshot?.rows) ? snapshot!.rows as Array<Record<string, unknown>> : [];
}

function sessionIds(rows: Array<Record<string, unknown>>): string[] {
  return rows.filter(row => row.type === "session").map(row => String(row.sessionId));
}

function latestAgents(client: UploadClient): Array<Record<string, unknown>> | undefined {
  for (let index = client.frames.length - 1; index >= 0; index--) {
    const frame = client.frames[index]!;
    if (frame.t === "agents") return rowsOf(frame);
  }
  return undefined;
}

describe("serverDiscoveryTabs: independent tabs, release and shutdown (57-05 Task 3)", function () {
  this.timeout(240_000);

  type Fixture = {
    server: UploadServer;
    project: UploadProject;
    a: UploadClient;
    b: UploadClient;
    tokenA: string;
    chatPid: number;
    allPids: number[];
  };

  async function fixture(root: string, env: Record<string, string> = {}): Promise<Fixture> {
    const server = await startUploadServer({
      agentScript: HISTORY_AGENT,
      root,
      env: {
        HISTORY_MARKER: join(root, "upload-marker.log"),
        HISTORY_CAPS: "list,load,resume",
        HISTORY_SESSIONS: "5",
        HISTORY_PAGE: "2",
        ...env,
      },
    });
    const chatClient = await server.connect();
    const { chatId } = await server.launch(chatClient);
    await server.waitForMarker(lines => lines.includes("initialize"), "initialize");
    await server.waitForChatReady(chatId);
    const chatPid = pidsOf(await server.markerLines())[0]!;
    const a = await server.connect();
    const tokenA = await server.bindFresh(a);
    const b = await server.connect();
    await server.bindFresh(b);
    return { server, project: server.project, a, b, tokenA, chatPid, allPids: [chatPid] };
  }

  async function expand(client: UploadClient, project: UploadProject, expectedSessions = 2): Promise<void> {
    const from = client.frames.length;
    client.send({ command: "agents/toggle-expand", projectId: project.projectId, agentName: AGENT });
    await client.waitFor(
      frame => frame.t === "agents" && sessionIds(rowsOf(frame)).length === expectedSessions,
      `expanded ${expectedSessions} rows`,
      from,
      30_000,
    );
  }

  it("two tabs expand the same agent into two operations and two children", async () => {
    const root = await mkdtemp(join(tmpdir(), "acp-discovery-tabs1-"));
    let fx: Fixture | undefined;
    try {
      fx = await fixture(root);
      const runtime = fx.server.runtime.server.projects.get(fx.project.projectId)!;
      const expandFromA = fx.a.frames.length;
      const expandFromB = fx.b.frames.length;
      await expand(fx.a, fx.project);
      await expand(fx.b, fx.project);

      const operations = runtime.discovery.operations();
      assert.equal(operations.length, 2, "one operation per tab");
      assert.ok(operations.every(operation => operation.owners === 1), "each tab owns exactly one");
      const pidsAfterExpand = pidsOf(await fx.server.markerLines());
      fx.allPids.push(...pidsAfterExpand);
      assert.equal(pidsAfterExpand.length, 3, "one chat child and two discovery children");
      const [pidA, pidB] = pidsAfterExpand.slice(1);
      assert.notEqual(pidA, pidB);

      const bBefore = JSON.stringify(latestAgents(fx.b));
      const aFrom = fx.a.frames.length;
      fx.a.send({ command: "agents/load-more", projectId: fx.project.projectId, agentName: AGENT });
      await fx.a.waitFor(frame => frame.t === "agents" && sessionIds(rowsOf(frame)).length === 4, "A second page", aFrom, 30_000);
      assert.equal(JSON.stringify(latestAgents(fx.b)), bBefore, "B's snapshot is byte-identical");

      const bFrom = fx.b.frames.length;
      fx.b.send({ command: "agents/load-more", projectId: fx.project.projectId, agentName: AGENT });
      await fx.b.waitFor(frame => frame.t === "agents" && sessionIds(rowsOf(frame)).length === 4, "B second page", bFrom, 30_000);

      assert.equal(runtime.discovery.operations().length, 2, "both tabs still paginate independently");
      assert.equal(alive(fx.chatPid), true, "the live chat is untouched");
      const expansionFrames = [...fx.a.frames.slice(expandFromA), ...fx.b.frames.slice(expandFromB)]
        .filter(frame => frame.t === "view" || (typeof frame.t === "string" && frame.t.startsWith("chat/")));
      assert.deepEqual(expansionFrames, [], "discovery produced no chat card or consent surface");
    } finally {
      if (fx !== undefined) {
        await fx.server.dispose().catch(() => {});
        killLeftovers(fx.allPids);
      }
      await rm(root, { recursive: true, force: true });
    }
  });

  it("collapse releases only that tab; refresh replaces only that tab's child", async () => {
    const root = await mkdtemp(join(tmpdir(), "acp-discovery-tabs2-"));
    let fx: Fixture | undefined;
    try {
      fx = await fixture(root);
      const runtime = fx.server.runtime.server.projects.get(fx.project.projectId)!;
      await expand(fx.a, fx.project);
      await expand(fx.b, fx.project);
      const pids = pidsOf(await fx.server.markerLines());
      fx.allPids.push(...pids);
      const [, pidA, pidB] = pids;

      const collapseFrom = fx.a.frames.length;
      fx.a.send({ command: "agents/toggle-expand", projectId: fx.project.projectId, agentName: AGENT });
      await fx.a.waitFor(frame => frame.t === "agents" && sessionIds(rowsOf(frame)).length === 0, "A collapsed", collapseFrom, 30_000);
      await waitGone(pidA!);
      assert.equal(alive(pidB!), true, "B keeps its child");
      assert.equal(runtime.discovery.operations().length, 1, "only B's operation remains");

      assert.equal(sessionIds(latestAgents(fx.b) ?? []).length, 2, "B's page one is unchanged");

      const refreshFrom = fx.b.frames.length;
      fx.b.send({ command: "agents/refresh", projectId: fx.project.projectId, agentName: AGENT });
      await fx.b.waitFor(frame => frame.t === "agents" && sessionIds(rowsOf(frame)).length === 2, "B refreshed", refreshFrom, 30_000);
      await waitGone(pidB!);
      const refreshed = pidsOf(await fx.server.markerLines());
      fx.allPids.push(...refreshed);
      assert.equal(refreshed.length, 4, "B's refresh started exactly one new child");
      assert.equal(sessionIds(latestAgents(fx.a) ?? []).length, 0, "A stays collapsed");
      // B's refresh re-issues page one: the same first two ids, no lost cursor.
      assert.deepEqual(sessionIds(latestAgents(fx.b) ?? []), ["hist-session-05", "hist-session-04"]);
      assert.equal(alive(fx.chatPid), true, "the live chat is untouched");
    } finally {
      if (fx !== undefined) {
        await fx.server.dispose().catch(() => {});
        killLeftovers(fx.allPids);
      }
      await rm(root, { recursive: true, force: true });
    }
  });

  it("a socket close releases that connection's operations; a resumed tab starts collapsed", async () => {
    const root = await mkdtemp(join(tmpdir(), "acp-discovery-tabs3-"));
    let fx: Fixture | undefined;
    let resumed: UploadClient | undefined;
    try {
      fx = await fixture(root);
      const runtime = fx.server.runtime.server.projects.get(fx.project.projectId)!;
      await expand(fx.a, fx.project);
      await expand(fx.b, fx.project);
      const pids = pidsOf(await fx.server.markerLines());
      fx.allPids.push(...pids);
      const pidA = pids[1]!;
      const bBefore = JSON.stringify(latestAgents(fx.b));

      fx.a.ws.close();
      const started = Date.now();
      while (runtime.discovery.operations().length !== 1 && Date.now() - started < 10_000) await delay(25);
      assert.equal(runtime.discovery.operations().length, 1, "A's operation was released");
      await waitGone(pidA);
      assert.equal(JSON.stringify(latestAgents(fx.b)), bBefore, "B's rows and cursor are unchanged");
      assert.equal(alive(fx.chatPid), true);

      resumed = await fx.server.connect();
      const from = resumed.frames.length;
      await fx.server.resumeWith(resumed, fx.tokenA, fx.project);
      const collapsed = await resumed.waitFor(frame => frame.t === "agents", "resumed snapshot", from, 10_000);
      assert.equal(sessionIds(rowsOf(collapsed)).length, 0, "a resumed tab starts collapsed");
      assert.equal(runtime.discovery.operations().length, 1, "resuming starts no operation");
    } finally {
      if (fx !== undefined) {
        await fx.server.dispose().catch(() => {});
        killLeftovers(fx.allPids);
      }
      await rm(root, { recursive: true, force: true });
    }
  });

  it("a slow page stays independent: B collapses while A's load-more is in flight", async () => {
    const root = await mkdtemp(join(tmpdir(), "acp-discovery-tabs4-"));
    let fx: Fixture | undefined;
    try {
      fx = await fixture(root, { HISTORY_LIST_DELAY_MS: "250" });
      const runtime = fx.server.runtime.server.projects.get(fx.project.projectId)!;
      await expand(fx.a, fx.project);
      await expand(fx.b, fx.project);
      const pids = pidsOf(await fx.server.markerLines());
      fx.allPids.push(...pids);
      const pidB = pids[2]!;

      const moreFrom = fx.a.frames.length;
      fx.a.send({ command: "agents/load-more", projectId: fx.project.projectId, agentName: AGENT });
      // B collapses while A's page is still in flight.
      fx.b.send({ command: "agents/toggle-expand", projectId: fx.project.projectId, agentName: AGENT });
      const page = await fx.a.waitFor(frame => frame.t === "agents" && sessionIds(rowsOf(frame)).length === 4, "A page arrives", moreFrom, 30_000);
      assert.equal(sessionIds(rowsOf(page)).length, 4);
      await waitGone(pidB);
      assert.equal(runtime.discovery.operations().length, 1, "only A's operation remains");
      assert.equal(runtime.discovery.operations()[0]!.owners, 1, "A's operation is still independent");
    } finally {
      if (fx !== undefined) {
        await fx.server.dispose().catch(() => {});
        killLeftovers(fx.allPids);
      }
      await rm(root, { recursive: true, force: true });
    }
  });

  it("shutdown retires every project's operations with every child dead", async () => {
    const root = await mkdtemp(join(tmpdir(), "acp-discovery-tabs5-"));
    let fx: Fixture | undefined;
    try {
      fx = await fixture(root);
      const second = await fx.server.selectProject();
      const chat2 = await fx.server.connect();
      await fx.server.launch(chat2);
      const a2 = await fx.server.connect();
      await fx.server.bindFresh(a2, second);
      const b2 = await fx.server.connect();
      await fx.server.bindFresh(b2, second);

      await expand(fx.a, fx.project);
      await expand(a2, second);
      const pids = pidsOf(await fx.server.markerLines());
      fx.allPids.push(...pids);
      assert.equal(pids.length, 4, "two chats and two discovery children");

      await fx.server.runtime.server.shutdown();
      for (const pid of pids) await waitGone(pid);
      assert.equal(pids.filter(pid => alive(pid)).length, 0, "no child survives shutdown");
      const runtime = fx.server.runtime.server.projects.get(fx.project.projectId)!;
      assert.equal(runtime.discovery.operations().length, 0);
    } finally {
      if (fx !== undefined) {
        await fx.server.dispose().catch(() => {});
        killLeftovers(fx.allPids);
      }
      await rm(root, { recursive: true, force: true });
    }
  });

  it("no tab action stops a live chat or produces a consent/auth chat surface", async () => {
    const root = await mkdtemp(join(tmpdir(), "acp-discovery-tabs6-"));
    let fx: Fixture | undefined;
    try {
      fx = await fixture(root);
      const fromA = fx.a.frames.length;
      const fromB = fx.b.frames.length;
      await expand(fx.a, fx.project);
      await expand(fx.b, fx.project);
      fx.a.send({ command: "agents/toggle-expand", projectId: fx.project.projectId, agentName: AGENT });
      await fx.a.waitFor(frame => frame.t === "agents" && sessionIds(rowsOf(frame)).length === 0, "collapsed", fx.a.frames.length, 30_000);
      await expand(fx.a, fx.project);

      const after = [...fx.a.frames.slice(fromA), ...fx.b.frames.slice(fromB)];
      assert.equal(after.some(frame => frame.t === "view"), false);
      assert.equal(after.some(frame => frame.t === "op" || frame.t === "card"), false);
      assert.equal(alive(fx.chatPid), true, "the live chat kept running");
      const status = fx.server.runtime.server.projects.get(fx.project.projectId)!.application()?.registry.all() ?? [];
      assert.equal(status.length, 1, "exactly the launched chat is registered");
    } finally {
      if (fx !== undefined) {
        await fx.server.dispose().catch(() => {});
        killLeftovers(fx.allPids);
      }
      await rm(root, { recursive: true, force: true });
    }
  });
});
