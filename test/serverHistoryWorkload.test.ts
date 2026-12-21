// 57-11 (EVID-03, HIST-02, HIST-04, HIST-05, HIST-06, HIST-08, T-57-36,
// T-57-37): the phase-sized history, discovery and restart workload on the REAL
// built server with a REAL stdio ACP agent (test/support/historyAgent.ts).
// Nothing is stubbed: the WebSocket channel, discovery operations, the history
// documents and the agent process are the shipped ones.
//
// Latency is wall time from the command to its own expected frame, measured
// with performance.now() and no sleep inside any measured region. The budgets
// are literal constants in this file and are never parameterized: a load-more
// round trip and the focus of an already-open session have a p95 of at most
// 500 ms (an exactly-500 ms p95 passes: the comparison is less than or equal);
// expand-to-first-page starts a child process and is reported against a 5000 ms
// ceiling instead.
//
// One PHASE57_WORKLOAD JSON line per case is the recorded result. The full
// five-root, two-project, three-tab G-CLOSEOUT soak (EVID-03) is NOT RUN here
// and is not due until every Phase 40 to 57 feature is complete.
// Every server and child is disposed in finally, with a SIGKILL leak guard.
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startUploadServer, type UploadClient, type UploadFrame, type UploadProject, type UploadServer } from "./support/uploadServerHarness.js";
import { pidsOf } from "./support/serverWaits.js";
import { percentile } from "./support/workloadStats.js";
import { delay } from "./support/ticks.js";
import { alive, waitGone } from "./support/pids.js";

const HISTORY_AGENT = join(process.cwd(), "test/support/historyAgent.ts");
const AGENT = "smoke";

/** The literal latency budgets. Never raised to make a run pass. */
export const LOAD_MORE_P95_BUDGET_MS = 500;
export const FOCUS_P95_BUDGET_MS = 500;
export const EXPAND_CEILING_MS = 5000;


/** The at-most budget comparison: a value exactly equal to the budget passes. */
export function withinBudget(valueMs: number, budgetMs: number): boolean {
  return valueMs <= budgetMs;
}

export type Summary = { n: number; p50Ms: number; p95Ms: number; maxMs: number };

export function summarize(samples: readonly number[]): Summary {
  return {
    n: samples.length,
    p50Ms: Math.round(percentile(samples, 0.5)),
    p95Ms: Math.round(percentile(samples, 0.95)),
    maxMs: Math.round(Math.max(...samples)),
  };
}

/** Record every marker pid not recorded yet; returns the newly seen ones. */
function recordPids(known: number[], lines: readonly string[]): number[] {
  const fresh = pidsOf(lines).filter(pid => !known.includes(pid));
  known.push(...fresh);
  return fresh;
}

/** The SIGKILL leak guard: every recorded pid is dead when the case ends. */
function killLeftovers(pids: readonly number[]): void {
  for (const pid of pids) {
    try {
      if (alive(pid)) process.kill(pid, "SIGKILL");
    } catch {
      // already gone
    }
  }
}

type Row = Record<string, unknown>;

function rowsOf(frame: UploadFrame): Row[] {
  const snapshot = frame.snapshot as { rows?: unknown } | undefined;
  return Array.isArray(snapshot?.rows) ? snapshot!.rows as Row[] : [];
}

/** The live (agent-listed) session ids in snapshot order. */
function liveIds(rows: readonly Row[]): string[] {
  return rows
    .filter(row => row.type === "session" && String(row.sessionId).startsWith("hist-session-"))
    .map(row => String(row.sessionId));
}

function loadMoreRow(rows: readonly Row[]): Row | undefined {
  return rows.find(row => row.type === "load-more");
}

function latestAgents(client: UploadClient): Row[] | undefined {
  for (let index = client.frames.length - 1; index >= 0; index--) {
    const frame = client.frames[index]!;
    if (frame.t === "agents") return rowsOf(frame);
  }
  return undefined;
}

/** The ids of sessions listed by the agent, newest first: 120, 119, ... */
const listedOrder = (total: number, count = total): string[] =>
  Array.from({ length: count }, (_, index) => `hist-session-${String(total - index).padStart(2, "0")}`);

/** Stop one chat through the shipped stop transaction (request, then confirm). */
async function stopChat(server: UploadServer, client: UploadClient, chatId: string, project: UploadProject = server.project): Promise<void> {
  const from = client.frames.length;
  client.send({ command: "overview/close-request", projectId: project.projectId, chatId });
  const answer = await client.waitFor(
    frame => (frame.t === "stop/decision" || frame.t === "stop/stopped") && frame.chatId === chatId,
    "stop decision",
    from,
    30_000,
  );
  if (answer.t === "stop/decision") {
    const confirmed = client.frames.length;
    client.send({ command: "overview/close-confirm", projectId: project.projectId, chatId });
    await client.waitFor(frame => frame.t === "stop/stopped" && frame.chatId === chatId, "stop stopped", confirmed, 30_000);
  }
}

/** Send a command and time it to the first frame satisfying the predicate. */
async function timed(
  client: UploadClient,
  send: () => void,
  predicate: (frame: UploadFrame) => boolean,
  label: string,
): Promise<number> {
  const from = client.frames.length;
  const started = performance.now();
  send();
  await client.waitFor(predicate, label, from, 30_000);
  return performance.now() - started;
}

function report(label: string, payload: Record<string, unknown>): void {
  console.log(`PHASE57_WORKLOAD ${JSON.stringify({ case: label, ...payload })}`);
}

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
      const started = Date.now();
      while (runtime.discovery.operations().length !== 0 && Date.now() - started < 10_000) await delay(25);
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

// --- 57-11 Task 2: the phase-sized workload ----------------------------------

const AGENT_BASE_ENV = {
  HISTORY_CAPS: "list,load,resume",
  HISTORY_SESSIONS: "120",
  HISTORY_PAGE: "20",
};

/** Start the real server over a caller-owned root (a restart reuses it). */
function startWorkload(
  root: string,
  env: Record<string, string> = {},
  restartOf?: UploadProject,
): Promise<UploadServer> {
  return startUploadServer({
    agentScript: HISTORY_AGENT,
    root,
    ...(restartOf === undefined ? {} : { projectDir: restartOf.canonicalDir }),
    env: { HISTORY_MARKER: join(root, "upload-marker.log"), ...AGENT_BASE_ENV, ...env },
  });
}

/** Poll a condition outside any measured region. */
async function settle(condition: () => boolean | Promise<boolean>, label: string, timeoutMs = 20_000): Promise<void> {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    if (await condition()) return;
    await delay(25);
  }
  throw new Error(`timed out waiting for ${label}`);
}

/**
 * A real chat launch records the capability cache and the exact agent definition grant
 * for the project; stopping it leaves no running agent process behind.
 */
async function seedProject(server: UploadServer, project: UploadProject, allPids: number[]): Promise<void> {
  const seed = await server.connect();
  try {
    const initializesBefore = (await server.markerLines()).filter(line => line === "initialize").length;
    const launched = await server.launch(seed);
    await server.waitForMarker(
      lines => lines.filter(line => line === "initialize").length > initializesBefore,
      "seed initialize",
    );
    // The marker only proves the request arrived; the host records the
    // capabilities when it processes the response. Stopping earlier leaves the
    // project without them and the expansion shows no live first page.
    await server.waitForCapabilities(AGENT);
    const fresh = recordPids(allPids, await server.markerLines());
    await stopChat(server, seed, launched.chatId, project);
    for (const pid of fresh) await waitGone(pid);
  } finally {
    seed.ws.close();
  }
}

const REQUEST_FREE_LINES = /^(pid:\d+|agent-started|initialize|session-list .*|transport-closed)$/;

/** Marker lines gained since an index that are not initialize/list traffic. */
function unexpectedLines(lines: readonly string[], from: number): string[] {
  return lines.slice(from).filter(line => !REQUEST_FREE_LINES.test(line));
}

type Tab = { name: string; client: UploadClient; project: UploadProject; pid?: number };

const liveCount = (tab: Tab): number => liveIds(latestAgents(tab.client) ?? []).length;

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
      await settle(async () => {
        const fresh = recordPids(allPids, await live.markerLines());
        if (fresh.length > 0) b.pid = fresh[0];
        return b.pid !== bOld;
      }, "B's refreshed child");
      await waitGone(bOld);
      await settle(() => liveCount(b) === 20, "B's refreshed first page");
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
      await settle(() => operations(p2) === 0, "C's operation released");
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
      await settle(() => operations(p1) === 0 && operations(p2) === 0, "every operation released");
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

/** The replayed transcript items an open delivered for one chat, in rev order. */
function replayedTexts(frames: readonly UploadFrame[], chatId: string): string[] {
  const texts: string[] = [];
  for (const frame of frames) {
    if (frame.t !== "op" || frame.chatId !== chatId) continue;
    const op = frame.op as { kind?: unknown; item?: { text?: unknown } } | undefined;
    if (op?.kind !== "append") continue;
    const text = op.item?.text;
    if (typeof text === "string" && text.startsWith("Replayed item ")) texts.push(text);
  }
  return texts;
}

const REPLAY = 200;
const expectedReplay = Array.from({ length: REPLAY }, (_, index) => `Replayed item ${index + 1}`);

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
      await settle(() => runtime.discovery.operations().length === 0, "discovery operations released");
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

type PersistedEntry = { sessionId: string; title?: string; createdAt: number; lastActiveAt: number; cwd: string };

async function readPersisted(root: string, project: UploadProject): Promise<{
  entries: PersistedEntry[];
  capabilities: Record<string, unknown> | undefined;
}> {
  const state = join(root, "state");
  const history = JSON.parse(await readFile(join(state, "history.json"), "utf8")) as {
    projects: Record<string, { agents: Record<string, PersistedEntry[]> }>;
  };
  const capabilities = JSON.parse(await readFile(join(state, "session-capabilities.json"), "utf8")) as {
    projects: Record<string, { agents: Record<string, Record<string, unknown>> }>;
  };
  return {
    entries: history.projects[project.projectId]?.agents[AGENT] ?? [],
    capabilities: capabilities.projects[project.projectId]?.agents[AGENT],
  };
}

const sessionRowIds = (rows: readonly Row[]): string[] =>
  rows.filter(row => row.type === "session").map(row => String(row.sessionId));

const hintLabels = (rows: readonly Row[]): string[] =>
  rows.filter(row => row.type === "hint").map(row => String(row.label));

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
      await settle(() => restoredRuntime.discovery.operations().length === 0, "operations released after the restart");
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

describe("history workload: empty, adjacency and ordering (57-11 Task 2 Case 4)", function () {
  this.timeout(420_000);

  it("a project with unknown capabilities and no entries shows No history yet and a whole pass spawns no child", async () => {
    const root = await mkdtemp(join(tmpdir(), "acp-history-workload-5-"));
    let server: UploadServer | undefined;
    try {
      server = await startWorkload(root);
      const project = await server.selectProject();
      const runtime = server.runtime.server.projects.get(project.projectId)!;
      // Consented but never spawned: unconsented cold agents ask for permission instead.
      runtime.consent.grant(AGENT, runtime.catalog().find(candidate => candidate.name === AGENT)!.agentDefinition);
      const client = await server.connect();
      await server.bindFresh(client, project);
      const send = (command: string): void => client.send({ command, projectId: project.projectId, agentName: AGENT });

      for (let pass = 0; pass < 3; pass++) {
        const from = client.frames.length;
        send("agents/toggle-expand");
        const empty = await client.waitFor(
          frame => frame.t === "agents" && hintLabels(rowsOf(frame)).includes("No history yet"),
          "No history yet",
          from,
          10_000,
        );
        assert.equal(hintLabels(rowsOf(empty)).includes("History unavailable"), false, "empty is not reported as an error");
        assert.equal(sessionRowIds(rowsOf(empty)).length, 0);
        const refreshFrom = client.frames.length;
        send("agents/refresh");
        await delay(150);
        const refreshed = client.frames.slice(refreshFrom).filter(frame => frame.t === "agents").at(-1) ?? empty;
        assert.ok(hintLabels(rowsOf(refreshed)).includes("No history yet"), "a refresh keeps the honest empty state");
        const collapseFrom = client.frames.length;
        send("agents/toggle-expand");
        await client.waitFor(frame => frame.t === "agents" && hintLabels(rowsOf(frame)).length === 0, "collapsed", collapseFrom, 10_000);
      }
      assert.deepEqual(await server.markerLines(), [], "no discovery child was ever spawned: the agent wrote nothing");
      assert.equal(runtime.discovery.operations().length, 0);
      report("empty", { passes: 3, agentMarkerLines: (await server.markerLines()).length, operations: 0 });
      client.ws.close();
    } finally {
      await server?.dispose().catch(() => {});
      await rm(root, { recursive: true, force: true });
    }
  });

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

  for (const mode of ["equal", "ascending"] as const) {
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
          await settle(() => runtimeNow.discovery.operations().length === 0, "operations released");
        }
        report(`live-order-${mode}`, { rows: 40, starts: 2 });
      } finally {
        await server?.dispose().catch(() => {});
        killLeftovers(allPids);
        await rm(root, { recursive: true, force: true });
      }
    });
  }

  it("a p95 exactly equal to the budget passes the at-most comparison", () => {
    const samples = Array.from({ length: 20 }, () => LOAD_MORE_P95_BUDGET_MS);
    assert.equal(percentile(samples, 0.95), LOAD_MORE_P95_BUDGET_MS);
    assert.equal(withinBudget(percentile(samples, 0.95), LOAD_MORE_P95_BUDGET_MS), true, "500 against 500 passes");
    assert.equal(withinBudget(500, 500), true);
    assert.equal(withinBudget(501, 500), false, "one millisecond over fails");
    assert.equal(withinBudget(499, 500), true);
    assert.equal(LOAD_MORE_P95_BUDGET_MS, 500, "the budget is the literal 500");
    assert.equal(FOCUS_P95_BUDGET_MS, 500, "the budget is the literal 500");
    assert.equal(EXPAND_CEILING_MS, 5000, "the ceiling is the literal 5000");
    report("budget-comparison", { budgetMs: 500, p95Ms: percentile(samples, 0.95), passes: true });
  });
});
