// 45-05 (AM-13, LOG-02): discovery is owned by the project runtime. The
// registry is created lazily from the composition seam, consent-gated by the
// runtime's own AM-02 store, independent per operation, and retired with the
// runtime. Real children only (AGENTS.md: no shared-seam stubs).
import assert from "node:assert/strict";
import { describe, it } from "mocha";
import { readFileSync } from "node:fs";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomBytes } from "node:crypto";
import { createProjectCatalog } from "../src/server/projectCatalog.js";
import { createProjectRuntimes } from "../src/server/projects.js";
import { createDiscoveryOperations } from "../src/server/discoveryOperations.js";
import { createDiagnostics, type Diagnostics, type DiagnosticEntry } from "../src/server/diagnostics.js";
import { createTrafficStore } from "../src/server/traffic.js";
import { createAgentInfoStore } from "../src/discovery/agentInfoStore.js";
import { createProcessOwnership, type ProcessOwnership } from "../src/host/processOwnership.js";
import type { AgentDefinition } from "../src/connection/spawnTypes.js";
import { TEST_CLIENT_VERSION } from "./support/testInitialize.js";
import { noopLog } from "../src/util/log.js";

const AGENT = "discovery-runtime-fixture";
// Absolute: the discovery cwd is the project directory, not the repo root.
const AGENT_ARGS = [join(process.cwd(), "test/support/discoveryFailureAgent.ts")];

type RuntimeFixture = {
  projectId: string;
  runtime: import("../src/server/projectTypes.js").ProjectRuntime;
  diagnostics: Diagnostics;
  ownership: ProcessOwnership;
  events: { catalogs: number; discoveries: number };
  marker(ordinal: number): string;
  dispose(): Promise<void>;
};

const base = (): string => join(tmpdir(), `disc-runtime-${process.pid}-${randomBytes(4).toString("hex")}`);
const markerRe = (stem: string, ordinal: number): string => `${stem}-${ordinal}.log`;

function agentDefinitionFor(mode: string, marker: string): AgentDefinition {
  return { command: process.execPath, args: AGENT_ARGS, env: { DISCOVERY_MODE: mode, DISCOVERY_MARKER: marker } };
}

async function makeFixture(mode: string): Promise<RuntimeFixture> {
  const stem = base();
  const projectDir = await realpath(await mkdtemp(join(tmpdir(), "acp-disc-runtime-project-")));
  const stateDir = await mkdtemp(join(tmpdir(), "acp-disc-runtime-state-"));
  const diagnostics = createDiagnostics();
  const traffic = createTrafficStore();
  const agentInfo = createAgentInfoStore();
  const ownership = createProcessOwnership({ log: noopLog });
  const events = { catalogs: 0, discoveries: 0 };
  let starts = 0;
  const marker = (ordinal: number): string => markerRe(stem, ordinal);
  const catalog = createProjectCatalog({ stateDir, log: noopLog });
  const runtimes = createProjectRuntimes(catalog, {
    catalogFor: () => {
      events.catalogs += 1;
      return [{ name: AGENT, agentDefinition: agentDefinitionFor(mode, marker(Math.max(starts, 1))) }];
    },
    discoveryFor: (projectId, canonicalDir, runtimeConsent) => {
      events.discoveries += 1;
      return createDiscoveryOperations({
        projectId,
        canonicalDir,
        catalog: () => [{ name: AGENT, agentDefinition: agentDefinitionFor(mode, marker(++starts)) }],
        hasConsent: (agentName, agentDefinition) => runtimeConsent.has(agentName, agentDefinition),
        diagnostics,
        traffic,
        agentInfo,
        clientVersion: TEST_CLIENT_VERSION,
        ownership,
        log: noopLog,
      });
    },
  });
  const selected = await runtimes.select(projectDir);
  assert.equal(selected.ok, true);
  if (!selected.ok) throw new Error("selection failed");
  const runtime = runtimes.get(selected.projectId);
  assert.ok(runtime);

  return {
    projectId: selected.projectId,
    runtime,
    diagnostics,
    ownership,
    events,
    marker,
    async dispose() {
      for (const candidate of runtimes.all()) {
        candidate.dispose();
        await candidate.shutdown().catch(() => {});
      }
      for (let ordinal = 1; ordinal <= starts; ordinal++) {
        for (const pid of pids(marker(ordinal))) {
          try { process.kill(pid, "SIGKILL"); } catch { /* already gone */ }
        }
      }
      for (let ordinal = 1; ordinal <= starts; ordinal++) await rm(marker(ordinal), { force: true });
      await rm(projectDir, { recursive: true, force: true });
      await rm(stateDir, { recursive: true, force: true });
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

const ofKind = <K extends DiagnosticEntry["kind"]>(f: RuntimeFixture, kind: K): Extract<DiagnosticEntry, { kind: K }>[] =>
  (f.diagnostics.read(f.projectId)?.entries ?? []).filter((entry): entry is Extract<DiagnosticEntry, { kind: K }> => entry.kind === kind);

describe("project runtime discovery ownership (45-05, AM-13)", () => {
  it("creates discovery lazily and keeps one stable registry per runtime", async () => {
    const f = await makeFixture("session-list");
    try {
      assert.equal(f.events.discoveries, 0, "no registry before the first access");
      const first = f.runtime.discovery;
      const second = f.runtime.discovery;
      assert.equal(first, second);
      assert.equal(f.events.discoveries, 1, "the factory runs exactly once");
    } finally {
      await f.dispose();
    }
  });

  it("a granted tuple starts a real operation and records an attributed entry", async () => {
    const f = await makeFixture("session-list");
    try {
      const agentDefinition = agentDefinitionFor("session-list", f.marker(1));
      f.runtime.consent.grant(AGENT, agentDefinition);
      await f.runtime.consent.flush();

      const result = await f.runtime.discovery.start(AGENT);
      assert.equal(result.outcome.status, "ok");
      const setup = ofKind(f, "discovery-setup");
      assert.ok(setup.some(entry => entry.outcome === "started"));
      assert.ok(ofKind(f, "discovery-handshake").some(entry => entry.outcome === "initialized"));
      assert.ok(ofKind(f, "discovery-listing").some(entry => entry.outcome === "complete"));
      for (const entry of [...setup, ...ofKind(f, "discovery-handshake"), ...ofKind(f, "discovery-listing")]) {
        assert.equal(entry.operationId, result.operationId);
        assert.equal(entry.agentName, AGENT);
      }
      await waitFor(() => f.ownership.size() === 0);
    } finally {
      await f.dispose();
    }
  });

  it("refuses an ungranted tuple with no spawn", async () => {
    const f = await makeFixture("session-list");
    try {
      const result = await f.runtime.discovery.start(AGENT);
      assert.equal(result.outcome.status, "consent-required");
      const setup = ofKind(f, "discovery-setup");
      assert.equal(setup.length, 1);
      assert.equal(setup[0].outcome, "consent-required");
      assert.equal(setup[0].operationId, result.operationId);
      assert.deepEqual(pids(f.marker(1)), [], "a refusal must never spawn a child");
    } finally {
      await f.dispose();
    }
  });

  it("keeps two operations independent; retiring one leaves the other's child alive", async () => {
    const f = await makeFixture("hold");
    try {
      f.runtime.consent.grant(AGENT, agentDefinitionFor("hold", f.marker(1)));
      f.runtime.consent.grant(AGENT, agentDefinitionFor("hold", f.marker(2)));
      await f.runtime.consent.flush();
      const pendingA = f.runtime.discovery.start(AGENT).catch(() => undefined);
      const pendingB = f.runtime.discovery.start(AGENT).catch(() => undefined);
      await waitFor(() => f.runtime.discovery.operations().length === 2 && pids(f.marker(1)).length === 1 && pids(f.marker(2)).length === 1);
      const [opA, opB] = f.runtime.discovery.operations();
      assert.ok(opA && opB);
      assert.notEqual(opA.operationId, opB.operationId);
      const [pidA] = pids(f.marker(1));
      const [pidB] = pids(f.marker(2));
      assert.ok(pidA !== undefined && pidB !== undefined && pidA !== pidB);

      await f.runtime.discovery.release(opA.operationId);
      await waitFor(() => !alive(pidA));
      assert.equal(alive(pidB), true, "the surviving operation keeps its process");
      assert.ok(f.runtime.discovery.operations().some(operation => operation.operationId === opB.operationId));

      await f.runtime.shutdown();
      await waitFor(() => !alive(pidB));
      await Promise.all([pendingA, pendingB]);
    } finally {
      await f.dispose();
    }
  });

  it("shutdown retires every runtime-owned child with a confirmed result", async () => {
    const f = await makeFixture("hold");
    try {
      f.runtime.consent.grant(AGENT, agentDefinitionFor("hold", f.marker(1)));
      f.runtime.consent.grant(AGENT, agentDefinitionFor("hold", f.marker(2)));
      await f.runtime.consent.flush();
      const pending = [f.runtime.discovery.start(AGENT).catch(() => undefined), f.runtime.discovery.start(AGENT).catch(() => undefined)];
      await waitFor(() => f.runtime.discovery.operations().length === 2 && pids(f.marker(1)).length === 1 && pids(f.marker(2)).length === 1);
      assert.equal(f.ownership.size(), 2);

      await f.runtime.shutdown();
      await waitFor(() => f.ownership.size() === 0);
      assert.equal(f.runtime.discovery.operations().length, 0);
      for (const pid of [...pids(f.marker(1)), ...pids(f.marker(2))]) assert.equal(alive(pid), false);
      await Promise.all(pending);
    } finally {
      await f.dispose();
    }
  });

  it("dispose initiates retirement of a live discovery child", async () => {
    const f = await makeFixture("hold");
    try {
      f.runtime.consent.grant(AGENT, agentDefinitionFor("hold", f.marker(1)));
      await f.runtime.consent.flush();
      const pending = f.runtime.discovery.start(AGENT).catch(() => undefined);
      await waitFor(() => pids(f.marker(1)).length === 1);
      const [pid] = pids(f.marker(1));
      assert.ok(pid !== undefined && alive(pid));

      f.runtime.dispose();
      await waitFor(() => !alive(pid));
      await pending;
    } finally {
      await f.dispose();
    }
  });
});
