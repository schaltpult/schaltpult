// 57-04: one discovery operation paginates over ONE retained child, exposes
// its reduced state, reconciles once at the end and retires only on a terminal
// outcome or its last release. Real spawnAgent + transport + initialize —
// only the agent definition is hostile (AGENTS.md: no shared-seam stubs).
import assert from "node:assert/strict";
import { describe, it } from "mocha";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomBytes } from "node:crypto";
import {
  createDiscoveryOperations,
  type DiscoveryOperations,
  type DiscoveryOperationState,
} from "../src/server/discoveryOperations.js";
import type { RemoteSessionInfo } from "../src/discovery/discoveryListing.js";
import type { CapabilityRecord } from "../src/connection/initializeTypes.js";
import { createDiagnostics, type Diagnostics } from "../src/server/diagnostics.js";
import { createTrafficStore, type TrafficStore } from "../src/server/traffic.js";
import { createAgentInfoStore, type AgentInfoStore } from "../src/discovery/agentInfoStore.js";
import { createProcessOwnership, type ProcessOwnership } from "../src/host/processOwnership.js";
import { createProjectConsentStore, type ProjectConsentStore } from "../src/server/consentStore.js";
import type { AgentDefinition } from "../src/connection/spawnTypes.js";
import { TEST_CLIENT_VERSION } from "./support/testInitialize.js";
import { noopLog } from "../src/util/log.js";

const AGENT = "discovery-fixture";
const PROJECT = "project-discovery";
const AGENT_SCRIPT = "test/support/discoveryFailureAgent.ts";

type CompletedSweep = { agentName: string; cwd: string; rows: RemoteSessionInfo[] };
type Initialized = { agentName: string; capabilities: CapabilityRecord };

type Fixture = {
  ops: DiscoveryOperations;
  diagnostics: Diagnostics;
  traffic: TrafficStore;
  agentInfo: AgentInfoStore;
  ownership: ProcessOwnership;
  consent: ProjectConsentStore;
  states: DiscoveryOperationState[];
  completed: CompletedSweep[];
  initialized: Initialized[];
  /** Marker file for the Nth catalog read (each start reads it once). */
  marker(ordinal: number): string;
  /** Creates the slow-page release file. */
  release(): void;
  /** Replace the catalog agent definition args so the running operation goes stale. */
  setCatalogArgs(args: string[]): void;
  /** Add or replace environment for subsequent catalog reads/spawns. */
  setCatalogEnv(env: Record<string, string>): void;
  /** How many catalog reads have happened (one per start plus actions). */
  catalogReads(): number;
  dispose(): Promise<void>;
};

const markerBase = (): string => join(tmpdir(), `discovery-pagination-${process.pid}-${randomBytes(4).toString("hex")}`);

function makeFixture(mode: string, opts: { consent?: boolean } = {}): Fixture {
  const base = markerBase();
  const diagnostics = createDiagnostics();
  const traffic = createTrafficStore();
  const agentInfo = createAgentInfoStore();
  const ownership = createProcessOwnership({ log: noopLog });
  const consent = createProjectConsentStore();
  const states: DiscoveryOperationState[] = [];
  const completed: CompletedSweep[] = [];
  const initialized: Initialized[] = [];
  let starts = 0;
  let catalogArgs = [AGENT_SCRIPT];
  let catalogEnv: Record<string, string> = {};
  const marker = (ordinal: number): string => `${base}-${ordinal}.log`;
  const releasePath = `${base}-release`;
  const agentDefinitionFor = (ordinal: number): AgentDefinition => ({
    command: process.execPath,
    args: [...catalogArgs],
    env: { DISCOVERY_MODE: mode, DISCOVERY_MARKER: marker(ordinal), DISCOVERY_RELEASE: releasePath, ...catalogEnv },
  });
  if (opts.consent !== false) consent.grant(AGENT, agentDefinitionFor(1));
  const ops = createDiscoveryOperations({
    projectId: PROJECT,
    canonicalDir: process.cwd(),
    // Each catalog read yields a fresh marker path; follow-up actions read it
    // only to compare the agent definition identity (command + args). The
    // fixture's marker env changes per start, so treat every definition as the
    // effective definition already consented for that start.
    catalog: () => {
      const definition = agentDefinitionFor(++starts);
      if (opts.consent !== false) consent.grant(AGENT, definition);
      return [{ name: AGENT, agentDefinition: definition }];
    },
    hasConsent: (name, agentDefinition) => consent.has(name, agentDefinition),
    diagnostics,
    traffic,
    agentInfo,
    clientVersion: TEST_CLIENT_VERSION,
    ownership,
    log: noopLog,
    onInitialized: (agentName, capabilities) => initialized.push({ agentName, capabilities }),
    onComplete: input => completed.push({ agentName: input.agentName, cwd: input.cwd, rows: [...input.rows] }),
  });
  return {
    ops, diagnostics, traffic, agentInfo, ownership, consent, states, completed, initialized, marker,
    release() { writeFileSync(releasePath, ""); },
    setCatalogArgs(args) { catalogArgs = [...args]; },
    setCatalogEnv(env) { catalogEnv = { ...catalogEnv, ...env }; },
    catalogReads() { return starts; },
    async dispose() {
      await ops.shutdown().catch(() => {});
      // AGENTS.md leak guard: whatever the registry missed still dies here.
      for (let ordinal = 1; ordinal <= starts; ordinal++) {
        for (const pid of pids(marker(ordinal))) {
          try { process.kill(pid, "SIGKILL"); } catch { /* already gone */ }
        }
      }
      await waitFor(() => ownership.size() === 0).catch(() => {});
      for (let ordinal = 1; ordinal <= starts; ordinal++) rmSync(marker(ordinal), { force: true });
      rmSync(releasePath, { force: true });
    },
  };
}

function markerLines(path: string): string[] {
  try {
    return readFileSync(path, "utf8").split("\n").filter(line => line.length > 0);
  } catch {
    return [];
  }
}

function pids(path: string): number[] {
  return markerLines(path)
    .filter(line => line.startsWith("pid:"))
    .map(line => Number(line.slice(4)))
    .filter(pid => Number.isInteger(pid) && pid > 0);
}

async function waitFor(predicate: () => boolean, timeoutMs = 4000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  assert.fail("timed out waiting for the expected state");
}

const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
};

const sessionListMarkers = (f: Fixture, ordinal: number): string[] =>
  markerLines(f.marker(ordinal)).filter(line => line.startsWith("session-list"));

describe("discovery operations pagination (57-04, HIST-02/03)", function () {
  this.timeout(120_000);

  it("a two-page sweep retains one child, reconciles once at the end and retires", async () => {
    const f = makeFixture("pages");
    try {
      const result = await f.ops.start(AGENT, { onChange: state => f.states.push(state) });
      assert.equal(result.outcome.status, "ok");
      const first = result.outcome as { status: "ok"; rows: RemoteSessionInfo[]; nextCursor: string | null };
      assert.equal(first.rows.length, 2, "the start result carries the first page");
      assert.equal(first.nextCursor, "cursor-2", "a cursor keeps the operation alive");

      const [operation] = f.ops.operations();
      assert.ok(operation);
      assert.equal(operation.operationId, result.operationId);
      assert.equal(operation.owners, 1);
      assert.equal(operation.retired, false);
      assert.equal(pids(f.marker(1)).length, 1, "exactly one pid for the whole sweep");

      const second = await f.ops.loadMore(result.operationId);
      assert.equal(second.status, "ok");
      assert.equal((second as { nextCursor: string | null }).nextCursor, "cursor-3");
      const third = await f.ops.loadMore(result.operationId);
      assert.equal(third.status, "ok");
      assert.equal((third as { nextCursor: string | null }).nextCursor, null);

      assert.equal(f.ops.operations().length, 0, "a terminal outcome retires the operation");
      const [pid] = pids(f.marker(1));
      await waitFor(() => !alive(pid));
      assert.equal(f.completed.length, 1, "the reconcile hook ran exactly once");
      assert.equal(f.completed[0]!.rows.length, 6, "the accumulated union carried every row");
      assert.deepEqual(
        markerLines(f.marker(1)).filter(line => line.startsWith("session-list")),
        ["session-list first", "session-list cursor-2", "session-list cursor-3"],
      );

      const lastState = f.states.filter(state => state.operationId === result.operationId).at(-1);
      assert.ok(lastState);
      assert.equal(lastState.retired, true, "retirement is published to the view");
      assert.equal(lastState.listing?.rows.length, 6);
    } finally {
      await f.dispose();
    }
  });

  it("a page error retires the operation, keeps page-one rows and never reconciles", async () => {
    const f = makeFixture("list-error-second-page");
    try {
      const result = await f.ops.start(AGENT, { onChange: state => f.states.push(state) });
      assert.equal(result.outcome.status, "ok");
      const outcome = await f.ops.loadMore(result.operationId);
      assert.equal(outcome.status, "error");
      assert.equal((outcome as { authRequired: boolean }).authRequired, false);
      assert.equal(f.ops.operations().length, 0, "a non-auth page error retires the operation");
      const [pid] = pids(f.marker(1));
      await waitFor(() => !alive(pid));
      assert.equal(f.completed.length, 0, "an errored sweep never reconciles");
      const last = f.states.at(-1)!;
      assert.equal(last.retired, true);
      assert.equal(last.listing?.status, "error");
      assert.equal(last.listing?.rows.length, 2, "page one's rows are retained");
    } finally {
      await f.dispose();
    }
  });

  it("an auth-required list parks the operation and only an advertised agent method signs in", async () => {
    const f = makeFixture("auth");
    try {
      const result = await f.ops.start(AGENT, { onChange: state => f.states.push(state) });
      assert.equal(result.outcome.status, "error");
      assert.equal((result.outcome as { authRequired: boolean }).authRequired, true);
      assert.equal(f.ops.operations().length, 1, "an auth-parked operation stays alive");
      const state = f.ops.state(result.operationId);
      assert.ok(state);
      assert.equal(state.retired, false);
      assert.deepEqual(
        state.authMethods.map(method => [method.id, method.type]),
        [["agent-login", "agent"], ["terminal-login", "terminal"]],
      );

      assert.equal((await f.ops.authenticate(result.operationId, "terminal-login")).status, "terminal-method");
      assert.equal((await f.ops.authenticate(result.operationId, "not-advertised")).status, "unknown-method");
      assert.equal(
        markerLines(f.marker(1)).filter(line => line.startsWith("authenticate")).length,
        0,
        "no refused method reaches the agent",
      );

      const [pid] = pids(f.marker(1));
      assert.equal((await f.ops.authenticate(result.operationId, "agent-login")).status, "ok");
      await waitFor(() => markerLines(f.marker(1)).includes("authenticate agent-login"));
      assert.equal(pids(f.marker(1))[0], pid, "auth runs on the same connection");

      const retried = await f.ops.retryAfterAuth(result.operationId);
      assert.equal(retried.status, "ok");
      assert.equal((retried as { nextCursor: string | null }).nextCursor, null);
      assert.equal(f.ops.operations().length, 0, "the completed retry retires the operation");
      assert.equal(f.completed.length, 1);
    } finally {
      await f.dispose();
    }
  });

  it("a changed agent definition retires the operation before loadMore, retry or authenticate sends anything", async () => {
    for (const action of ["loadMore", "retryAfterAuth", "authenticate"] as const) {
      const f = makeFixture("pages");
      try {
        const result = await f.ops.start(AGENT);
        assert.equal(result.outcome.status, "ok");
        f.setCatalogArgs(["test/support/otherAgent.ts"]);
        const before = sessionListMarkers(f, 1).length;
        const outcome = action === "loadMore"
          ? await f.ops.loadMore(result.operationId)
          : action === "retryAfterAuth"
            ? await f.ops.retryAfterAuth(result.operationId)
            : await f.ops.authenticate(result.operationId, "agent-login");
        assert.equal(outcome.status, "stale-agent-definition", `${action} must report the stale agentDefinition`);
        assert.equal(f.ops.operations().length, 0, `${action} retires the stale operation`);
        const [pid] = pids(f.marker(1));
        await waitFor(() => !alive(pid));
        assert.equal(sessionListMarkers(f, 1).length, before, `${action} sent no session/list request`);
      } finally {
        await f.dispose();
      }
    }
  });

  it("two operations for one agent have independent processes and cursors", async () => {
    const f = makeFixture("pages");
    try {
      const a = await f.ops.start(AGENT);
      const b = await f.ops.start(AGENT);
      assert.notEqual(a.operationId, b.operationId);
      assert.ok(b.generation > a.generation, "generations strictly increase");
      const [pidA] = pids(f.marker(1));
      const [pidB] = pids(f.marker(2));
      assert.ok(pidA !== undefined && pidB !== undefined && pidA !== pidB);

      const moreA = await f.ops.loadMore(a.operationId);
      assert.equal((moreA as { nextCursor: string | null }).nextCursor, "cursor-3");
      assert.deepEqual(sessionListMarkers(f, 2), ["session-list first"], "B's cursor never advanced");

      await f.ops.release(a.operationId);
      await waitFor(() => !alive(pidA));
      assert.equal(alive(pidB), true, "releasing A never touches B");
      assert.equal((await f.ops.loadMore(b.operationId)).status, "ok");
      assert.equal((await f.ops.loadMore(b.operationId)).status, "ok");
      assert.equal(f.ops.operations().length, 0);
    } finally {
      await f.dispose();
    }
  });

  it("concurrent loads coalesce and release is idempotent", async () => {
    const f = makeFixture("pages");
    try {
      const result = await f.ops.start(AGENT);
      const [first, second] = await Promise.all([
        f.ops.loadMore(result.operationId),
        f.ops.loadMore(result.operationId),
      ]);
      assert.deepEqual([first.status, second.status].sort(), ["cancelled", "ok"]);
      assert.equal(sessionListMarkers(f, 1).length, 2, "one extra request for two concurrent loads");

      await f.ops.release(result.operationId);
      await f.ops.release(result.operationId);
      await f.ops.release(result.operationId);
      assert.equal(f.ops.operations().length, 0, "releasing a retired id is a no-op");
    } finally {
      await f.dispose();
    }
  });

  it("retain then release keeps the child until the last owner leaves", async () => {
    const f = makeFixture("pages");
    try {
      const result = await f.ops.start(AGENT);
      const [pid] = pids(f.marker(1));
      assert.equal(f.ops.retain(result.operationId), true);
      await f.ops.release(result.operationId);
      assert.equal(f.ops.operations().length, 1, "one owner remains");
      assert.equal(alive(pid), true);
      await f.ops.release(result.operationId);
      await waitFor(() => !alive(pid));
      assert.equal(f.ops.operations().length, 0);
    } finally {
      await f.dispose();
    }
  });

  it("a late page after release is inert: no state, no reconcile and no write", async () => {
    const f = makeFixture("slow-page");
    try {
      const result = await f.ops.start(AGENT, { onChange: state => f.states.push(state) });
      assert.equal(result.outcome.status, "ok");
      const pending = f.ops.loadMore(result.operationId);
      await waitFor(() => sessionListMarkers(f, 1).includes("session-list cursor-2"));
      const beforeRelease = f.states.length;
      await f.ops.release(result.operationId);
      await pending;
      await waitFor(() => f.states.length > beforeRelease);
      const retirement = f.states.at(-1)!;
      assert.equal(retirement.retired, true);

      f.release();
      await new Promise(resolve => setTimeout(resolve, 200));
      assert.equal(f.states.length, beforeRelease + 1, "no state follows the retirement notification");
      assert.equal(f.completed.length, 0, "a released sweep never reconciles");
    } finally {
      await f.dispose();
    }
  });

  it("shutdown retires live, auth-parked and mid-fetch operations and blocks new starts", async () => {
    const f = makeFixture("slow-page");
    try {
      const live = await f.ops.start(AGENT);
      assert.equal(live.outcome.status, "ok");
      const fetching = await f.ops.start(AGENT);
      const pending = f.ops.loadMore(fetching.operationId);
      await waitFor(() => sessionListMarkers(f, 2).includes("session-list cursor-2"));

      f.setCatalogEnv({ DISCOVERY_MODE: "auth" });
      const parked = await f.ops.start(AGENT);
      assert.equal(parked.outcome.status, "error");
      assert.equal((parked.outcome as { authRequired: boolean }).authRequired, true);
      assert.equal(f.ops.operations().length, 3);

      const allPids = Array.from({ length: f.catalogReads() }, (_, index) => pids(f.marker(index + 1))).flat();
      assert.equal(allPids.length, 3);
      await f.ops.shutdown();
      assert.equal((await pending).status, "cancelled");
      assert.equal(f.ops.operations().length, 0);
      for (const pid of allPids) await waitFor(() => !alive(pid));

      const reads = f.catalogReads();
      const after = await f.ops.start(AGENT);
      assert.equal(after.outcome.status, "cancelled");
      assert.equal(f.catalogReads(), reads + 1);
      assert.deepEqual(pids(f.marker(reads + 1)), [], "a start after shutdown spawns nothing");
      await f.ops.shutdown();
    } finally {
      await f.dispose();
    }
  });

  it("initialize refreshes the capability record on every start", async () => {
    const f = makeFixture("pages");
    try {
      await f.ops.start(AGENT);
      assert.equal(f.initialized.length, 1);
      assert.equal(f.initialized[0]!.capabilities.sessionList, true);
      f.setCatalogEnv({ DISCOVERY_NO_LIST: "1" });
      await f.ops.start(AGENT);
      assert.equal(f.initialized.length, 2, "a later start calls the seam again");
      assert.equal(f.initialized[1]!.capabilities.sessionList, false, "the new advertisement wins");
    } finally {
      await f.dispose();
    }
  });
});
