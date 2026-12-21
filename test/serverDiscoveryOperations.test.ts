// 45-02 (AM-13, LOG-02): the discovery operation registry against real
// children. Consent refusal spawns nothing; setup, handshake and listing
// failures are distinct attributed entries; operations are independent; last
// release and shutdown confirm retirement. Real spawnAgent + transport +
// initialize — only the agent definition is hostile (AGENTS.md: no shared-seam stubs).
import assert from "node:assert/strict";
import { describe, it } from "mocha";
import { readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomBytes } from "node:crypto";
import { createDiscoveryOperations, type DiscoveryOperationDeps, type DiscoveryOperations } from "../src/server/discoveryOperations.js";
import { createDiagnostics, type Diagnostics, type DiagnosticEntry } from "../src/server/diagnostics.js";
import { createTrafficStore, type TrafficStore } from "../src/server/traffic.js";
import { createAgentInfoStore, type AgentInfoStore } from "../src/discovery/agentInfoStore.js";
import { createProcessOwnership, type ProcessOwnership } from "../src/host/processOwnership.js";
import { createProjectConsentStore, type ProjectConsentStore } from "../src/server/consentStore.js";
import type { AgentDefinition } from "../src/connection/spawnTypes.js";
import { TEST_CLIENT_VERSION } from "./support/testInitialize.js";
import { createRecordingLog, type RecordingLog } from "./support/recordingLog.js";
import { noopLog } from "../src/util/log.js";

const AGENT = "discovery-fixture";
const PROJECT = "project-discovery";

type Fixture = {
  ops: DiscoveryOperations;
  diagnostics: Diagnostics;
  traffic: TrafficStore;
  agentInfo: AgentInfoStore;
  ownership: ProcessOwnership;
  consent: ProjectConsentStore;
  recorded: RecordingLog;
  /** Marker file for the Nth start attempt (catalog is read per start). */
  marker(ordinal: number): string;
  dispose(): Promise<void>;
};

const markerBase = (): string => join(tmpdir(), `discovery-ops-${process.pid}-${randomBytes(4).toString("hex")}`);

function makeFixture(
  mode: string,
  opts: {
    consent?: boolean;
    secret?: string;
    onComplete?: DiscoveryOperationDeps["onComplete"];
    protocol?: AgentDefinition["protocol"];
  } = {},
): Fixture {
  const base = markerBase();
  const secret = opts.secret ?? `DISCOVERY_SECRET_${randomBytes(4).toString("hex")}`;
  const recorded = createRecordingLog();
  const diagnostics = createDiagnostics();
  const traffic = createTrafficStore();
  const agentInfo = createAgentInfoStore();
  const ownership = createProcessOwnership({ log: noopLog });
  const consent = createProjectConsentStore();
  let starts = 0;
  const marker = (ordinal: number): string => `${base}-${ordinal}.log`;
  const agentDefinitionFor = (ordinal: number): AgentDefinition => ({
    command: process.execPath,
    args: ["test/support/discoveryFailureAgent.ts"],
    env: { DISCOVERY_MODE: mode, DISCOVERY_MARKER: marker(ordinal), DISCOVERY_SECRET: secret },
    ...(opts.protocol === undefined ? {} : { protocol: opts.protocol }),
  });
  if (opts.consent !== false) consent.grant(AGENT, agentDefinitionFor(1));
  const ops = createDiscoveryOperations({
    projectId: PROJECT,
    canonicalDir: process.cwd(),
    // Each start reads the live catalog: a fresh marker path per operation.
    // The fixture's marker env changes per start, so treat every definition as
    // the effective definition already consented for that start.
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
    ...(opts.onComplete === undefined ? {} : { onComplete: opts.onComplete }),
    log: recorded.log,
  });
  return {
    ops, diagnostics, traffic, agentInfo, ownership, consent, recorded, marker,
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

const entries = (f: Fixture): DiagnosticEntry[] => f.diagnostics.read(PROJECT)?.entries ?? [];
const ofKind = <K extends DiagnosticEntry["kind"]>(f: Fixture, kind: K): Extract<DiagnosticEntry, { kind: K }>[] =>
  entries(f).filter((entry): entry is Extract<DiagnosticEntry, { kind: K }> => entry.kind === kind);

describe("discovery operations (45-02, AM-13)", () => {
  it("a consent refusal spawns nothing and records an attributed setup failure", async () => {
    const f = makeFixture("session-list", { consent: false });
    try {
      const result = await f.ops.start(AGENT);
      assert.equal(result.outcome.status, "consent-required");
      assert.equal(f.ops.operations().length, 0, "a refused operation is never registered");
      assert.deepEqual(pids(f.marker(1)), [], "no child may be spawned without the AM-02 tuple");

      const setup = ofKind(f, "discovery-setup");
      assert.equal(setup.length, 1);
      assert.equal(setup[0].outcome, "consent-required");
      assert.equal(setup[0].operationId, result.operationId);
      assert.equal(setup[0].agentName, AGENT);
      assert.equal(ofKind(f, "discovery-handshake").length, 0);
      assert.equal(ofKind(f, "discovery-listing").length, 0);
    } finally {
      await f.dispose();
    }
  });

  it("an exit before initialize records a handshake failure distinct from the listing failure", async () => {
    const f = makeFixture("exit-before-init");
    try {
      const result = await f.ops.start(AGENT);
      assert.equal(result.outcome.status, "error");
      await waitFor(() => ofKind(f, "discovery-handshake").length > 0);
      const handshake = ofKind(f, "discovery-handshake");
      const listing = ofKind(f, "discovery-listing");
      // Pitfall 13: the two phases are never conflated.
      assert.ok(handshake.some(entry => entry.outcome === "initialize-failed"), "handshake failure missing");
      assert.ok(listing.some(entry => entry.outcome === "error"), "listing failure missing");
      for (const entry of [...handshake, ...listing]) {
        assert.equal(entry.operationId, result.operationId);
        assert.equal(entry.agentName, AGENT);
      }
      assert.equal(f.ops.operations().length, 0, "a terminal outcome retires the operation");
      const terminal = f.recorded.entries.filter(entry =>
        entry.level === "error" && entry.line.includes("discoveryListing[discovery-fixture]: listing failed:"));
      assert.equal(terminal.length, 1, "one terminal failure line at error level");
    } finally {
      await f.dispose();
    }
  });

  it("an auth-required listing failure records auth-required, not error", async () => {
    const f = makeFixture("auth");
    try {
      const result = await f.ops.start(AGENT);
      assert.equal(result.outcome.status, "error");
      const listing = ofKind(f, "discovery-listing");
      const auth = listing.find(entry => entry.outcome === "auth-required");
      assert.ok(auth, "the auth-required listing outcome is recorded");
      assert.match(auth.detail, /Authentication required/);
      assert.equal(listing.some(entry => entry.outcome === "error"), false, "an auth failure is not a listing error");
    } finally {
      await f.dispose();
    }
  });

  it("a missing session/list capability is a listing error, never a handshake error", async () => {
    const f = makeFixture("no-session-list");
    try {
      const result = await f.ops.start(AGENT);
      assert.equal(result.outcome.status, "error");
      const handshake = ofKind(f, "discovery-handshake");
      assert.ok(handshake.some(entry => entry.outcome === "initialized"), "a successful initialize must be recorded");
      assert.equal(handshake.some(entry => entry.outcome === "initialize-failed"), false);
      const listing = ofKind(f, "discovery-listing");
      const failure = listing.find(entry => entry.outcome === "error");
      assert.ok(failure);
      assert.match(failure.detail, /session\/list/);
      assert.equal(failure.operationId, result.operationId);
      assert.equal(failure.agentName, AGENT);
      // The successful handshake writes the server-wide last agentInfo.
      assert.equal(f.agentInfo.get(AGENT)?.name, "discovery-fixture");
    } finally {
      await f.dispose();
    }
  });

  it("a successful listing records setup, handshake and completion for one operation", async () => {
    const f = makeFixture("session-list");
    try {
      const result = await f.ops.start(AGENT);
      assert.equal(result.outcome.status, "ok");
      const setup = ofKind(f, "discovery-setup");
      assert.ok(setup.some(entry => entry.outcome === "started"));
      assert.ok(ofKind(f, "discovery-handshake").some(entry => entry.outcome === "initialized"));
      assert.ok(ofKind(f, "discovery-listing").some(entry => entry.outcome === "complete"));
      for (const entry of entries(f).filter(entry => entry.kind.startsWith("discovery-"))) {
        assert.equal(entry.operationId, result.operationId);
        assert.equal(entry.agentName, AGENT);
      }
      assert.equal(f.ops.operations().length, 0);
      const greetings = f.recorded.entries.filter(entry =>
        entry.level === "info" && entry.line.includes("discovery-fixture 1 · ACP v1"));
      assert.equal(greetings.length, 1, "the greeting is logged once at info level");
    } finally {
      await f.dispose();
    }
  });

  it("auto probes v2 then records one version-fallback and one initialized for the v1 fixture", async () => {
    const f = makeFixture("session-list", { protocol: "auto" });
    try {
      const result = await f.ops.start(AGENT);
      assert.equal(result.outcome.status, "ok");
      const handshake = ofKind(f, "discovery-handshake");
      assert.equal(handshake.filter(entry => entry.outcome === "version-fallback").length, 1);
      assert.equal(handshake.filter(entry => entry.outcome === "initialized").length, 1);
      assert.equal(handshake.filter(entry => entry.outcome === "initialize-failed").length, 0);
      assert.ok(ofKind(f, "discovery-listing").some(entry => entry.outcome === "complete"));
      assert.equal(f.ops.operations().length, 0);
    } finally {
      await f.dispose();
    }
  });

  it("auto records the failed v1 fallback as one initialize-failed without a duplicate fallback entry", async () => {
    const f = makeFixture("fail-v1-fallback", { protocol: "auto" });
    try {
      const result = await f.ops.start(AGENT);
      assert.equal(result.outcome.status, "error");
      const handshake = ofKind(f, "discovery-handshake");
      assert.equal(handshake.filter(entry => entry.outcome === "version-fallback").length, 1);
      assert.equal(handshake.filter(entry => entry.outcome === "initialize-failed").length, 1);
      assert.equal(handshake.filter(entry => entry.outcome === "initialized").length, 0);
      assert.ok(ofKind(f, "discovery-listing").some(entry => entry.outcome === "error"), "listing error missing");
      assert.equal(f.ops.operations().length, 0);
    } finally {
      await f.dispose();
    }
  });

  it("explicit v2 rejects the v1 fixture and records initialize-failed, never version-fallback", async () => {
    const f = makeFixture("session-list", { protocol: "v2" });
    try {
      const result = await f.ops.start(AGENT);
      assert.equal(result.outcome.status, "error");
      const handshake = ofKind(f, "discovery-handshake");
      assert.ok(handshake.some(entry => entry.outcome === "initialize-failed"));
      assert.equal(handshake.some(entry => entry.outcome === "version-fallback"), false);
      assert.equal(handshake.some(entry => entry.outcome === "initialized"), false);
      assert.equal(f.ops.operations().length, 0);
    } finally {
      await f.dispose();
    }
  });

  it("a throwing onComplete hook is logged and never turns a completed sweep into a failed one (57 IN-05)", async () => {
    const f = makeFixture("session-list", {
      onComplete: () => {
        throw new Error("reconcile boom");
      },
    });
    try {
      const result = await f.ops.start(AGENT);
      assert.equal(result.outcome.status, "ok", "the sweep still completed");
      assert.ok(ofKind(f, "discovery-listing").some(entry => entry.outcome === "complete"));
      assert.equal(ofKind(f, "discovery-listing").filter(entry => entry.outcome === "error").length, 0, "no phantom listing error");
      assert.ok(f.recorded.lines().some(line => line.includes("onComplete") && line.includes("reconcile boom")), "the hook failure is logged");
    } finally {
      await f.dispose();
    }
  });

  it("a throwing view listener never fails the sweep nor makes release reject (57 IN-05)", async () => {
    const f = makeFixture("session-list");
    try {
      const result = await f.ops.start(AGENT, {
        onChange: () => {
          throw new Error("listener boom");
        },
      });
      assert.equal(result.outcome.status, "ok", "listener failures do not reach the listing");
      assert.equal(ofKind(f, "discovery-listing").filter(entry => entry.outcome === "error").length, 0);
      assert.ok(f.recorded.lines().some(line => line.includes("onChange") && line.includes("listener boom")));
      await f.ops.release(result.operationId);
    } finally {
      await f.dispose();
    }
  });

  it("agent stderr is attributed to the operation and launch secrets are redacted", async () => {
    const secret = `DISCOVERY_SECRET_${randomBytes(4).toString("hex")}`;
    const f = makeFixture("stderr", { secret });
    try {
      const pending = f.ops.start(AGENT).catch(error => ({ error }));
      // Node emits its own module-type warnings on stderr; wait for the
      // fixture's credential echo before asserting the redaction contract.
      await waitFor(() => ofKind(f, "stderr").some(entry => entry.text.includes("credential=")));
      const [operation] = f.ops.operations();
      assert.ok(operation, "an in-flight operation stays registered");
      assert.equal(operation.owners, 1);
      const stderr = ofKind(f, "stderr");
      // "stderr" is itself an agent definition env value, so it is redacted too.
      assert.ok(stderr.some(entry => entry.text.includes("discovery fixture:") && entry.text.includes("marker")));
      assert.equal(JSON.stringify(entries(f)).includes(secret), false, "an env secret leaked into diagnostics");
      assert.ok(stderr.some(entry => entry.text.includes("[redacted]")));
      const launch = ofKind(f, "launch");
      assert.equal(launch.length, 1);
      assert.equal(launch[0].operationId, operation.operationId);
      assert.equal(launch[0].agentName, AGENT);

      const [pid] = pids(f.marker(1));
      assert.ok(pid !== undefined && alive(pid));
      await f.ops.release(operation.operationId);
      await waitFor(() => !alive(pid));
      await pending;
      assert.equal(f.ops.operations().length, 0);
    } finally {
      await f.dispose();
    }
  });

  it("two operations never share a listing or process; retiring one leaves the other alive", async () => {
    const f = makeFixture("hold");
    try {
      const pendingA = f.ops.start(AGENT).catch(() => undefined);
      const pendingB = f.ops.start(AGENT).catch(() => undefined);
      await waitFor(() => f.ops.operations().length === 2 && pids(f.marker(1)).length === 1 && pids(f.marker(2)).length === 1);
      const [opA, opB] = f.ops.operations();
      assert.ok(opA && opB);
      assert.notEqual(opA.operationId, opB.operationId);
      assert.notEqual(opA.generation, opB.generation);
      const [pidA] = pids(f.marker(1));
      const [pidB] = pids(f.marker(2));
      assert.ok(pidA !== undefined && pidB !== undefined && pidA !== pidB);
      assert.ok(alive(pidA) && alive(pidB));

      await f.ops.release(opA.operationId);
      await waitFor(() => !alive(pidA));
      assert.equal(alive(pidB), true, "the surviving operation's process must stay alive");
      assert.ok(f.ops.operations().some(operation => operation.operationId === opB.operationId));

      await f.ops.shutdown();
      await waitFor(() => !alive(pidB));
      assert.equal(f.ops.operations().length, 0);
      await Promise.all([pendingA, pendingB]);
    } finally {
      await f.dispose();
    }
  });

  it("shutdown retires every in-flight operation and confirms ownership release", async () => {
    const f = makeFixture("hold");
    try {
      const pending = [f.ops.start(AGENT).catch(() => undefined), f.ops.start(AGENT).catch(() => undefined)];
      await waitFor(() => f.ops.operations().length === 2 && pids(f.marker(1)).length === 1 && pids(f.marker(2)).length === 1);
      assert.equal(f.ownership.size(), 2);
      await f.ops.shutdown();
      await waitFor(() => f.ownership.size() === 0);
      await waitFor(() => f.ops.operations().length === 0);
      for (const pid of [...pids(f.marker(1)), ...pids(f.marker(2))]) assert.equal(alive(pid), false);
      await Promise.all(pending);
    } finally {
      await f.dispose();
    }
  });
});
