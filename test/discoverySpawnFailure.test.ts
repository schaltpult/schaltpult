// 13-05 human-checkpoint regression: a discovery child is not a black box.
// (1) Agent stderr must reach the host log (chat parity) — the checkpoint
// defect was an EMPTY "Schaltpult" channel while demo-agent stalled with a
// diagnostic on stderr. (2) Process death (launch failure or pre-initialize
// exit) must surface as a listing error, never an eternal "Loading…" leaf.
// Real spawnAgent + real transport + real initialize — only the agent definition is
// hostile (AGENTS.md: no private stubs for shared seams).
import assert from "node:assert";
import { describe, it } from "mocha";
import { client } from "@agentclientprotocol/sdk/unstable";
import { spawnAgent } from "../src/connection/spawn.js";
import type { AgentDefinition } from "../src/connection/spawnTypes.js";
import { connectTransport } from "../src/connection/transport.js";
import { isAuthRequired } from "../src/util/errors.js";
import { createDiscoveryListing } from "../src/discovery/discoveryListing.js";
import type { DiscoveryEvent } from "../src/discovery/discoveryListing.js";
import type { DiscoveryTarget } from "../src/discovery/discoveryIdentity.js";
import { TEST_CLIENT_VERSION, testV1Connection } from "./support/testInitialize.js";
import type { AcpPeer } from "../src/protocol/peer.js";
import type { SpawnedAgent } from "../src/connection/spawnTypes.js";
import { createRecordingLog, type RecordingLog } from "./support/recordingLog.js";

type Observed = { target: DiscoveryTarget; event: DiscoveryEvent };

type Fixture = { listing: ReturnType<typeof createDiscoveryListing>; events: Observed[]; recorded: RecordingLog };

function makeFixture(): Fixture {
  const events: Observed[] = [];
  const recorded = createRecordingLog();
  const listing = createDiscoveryListing({
    isTrusted: () => true,
    hasConsent: () => true,
    spawnAgent,
    connect: (child) => {
      const app = client({ name: "discovery-spawn-failure-test" });
      const conn = app.connect(connectTransport(child));
      return testV1Connection(conn);
    },
    initialize: (_agentName, peer: AcpPeer) => peer.initialize(),
    isAuthIntent: isAuthRequired,
    log: recorded.log,
    onEvent: (target, event) => events.push({ target, event }),
  });
  return { listing, events, recorded };
}

function fakeSpawn(): SpawnedAgent {
  return {
    child: {} as SpawnedAgent["child"],
    mechanism: "posix",
    exited: new Promise(() => {}),
    kill: async () => {},
    forceKill: () => {},
    onStderrLine: () => {},
    onCrash: () => {},
  } as unknown as SpawnedAgent;
}

const target = (): DiscoveryTarget => ({
  agentName: "hostile",
  cwd: process.cwd(),
  generation: 1,
  launchIdentity: "hostile",
});

const settleOrTimeout = (ms: number): Promise<"timeout"> =>
  new Promise((resolve) => setTimeout(() => resolve("timeout"), ms));

describe("discovery spawn failures surface as listing errors (13-05 checkpoint defect)", () => {
  it("a launch failure (ENOENT) settles with an error event", async () => {
    const f = makeFixture();
    const agentDefinition: AgentDefinition = { command: "/nonexistent-acp-agent-probe", args: ["--acp"] };
    const outcome = await Promise.race([f.listing.expand(target(), agentDefinition), settleOrTimeout(2000)]);
    await f.listing.dispose().catch(() => {});
    assert.notEqual(outcome, "timeout", "expand() must settle when the spawn fails to launch");
    assert.ok(f.events.some((e) => e.event.type === "error"), "a launch failure must emit a listing error event");
    assert.equal(f.events[0]?.event.type, "start");
    const terminal = f.recorded.entries.filter((entry) => entry.line.includes("discoveryListing[hostile]: listing failed"));
    assert.equal(terminal.length, 1, "one terminal failure line per operation");
    assert.equal(terminal[0]!.level, "error");
  });

  it("an agent that dies before initialize emits an error event and settles", async () => {
    const f = makeFixture();
    const agentDefinition: AgentDefinition = { command: "sh", args: ["-c", "echo boom-before-initialize >&2; exit 3"] };
    const outcome = await Promise.race([f.listing.expand(target(), agentDefinition), settleOrTimeout(2000)]);
    await f.listing.dispose().catch(() => {});
    assert.notEqual(outcome, "timeout", "expand() must settle when the agent dies pre-initialize");
    assert.ok(f.events.some((e) => e.event.type === "error"), "an early agent death must emit a listing error event");
    const terminal = f.recorded.entries.filter((entry) => entry.line.includes("discoveryListing[hostile]: listing failed"));
    assert.equal(terminal.length, 1, "one terminal failure line per operation");
    assert.equal(terminal[0]!.level, "error");
  });

  it("a clean pre-initialize exit (code 0) also settles with an error event (WR-04)", async () => {
    const f = makeFixture();
    const agentDefinition: AgentDefinition = { command: "sh", args: ["-c", "exit 0"] };
    const outcome = await Promise.race([f.listing.expand(target(), agentDefinition), settleOrTimeout(2000)]);
    await f.listing.dispose().catch(() => {});
    assert.notEqual(outcome, "timeout", "expand() must settle when the agent exits cleanly pre-initialize");
    assert.ok(f.events.some((e) => e.event.type === "error"), "a clean early exit must emit a listing error event");
  });

  it("agent stderr lines are mirrored to the host log (empty-channel defect)", async () => {
    const f = makeFixture();
    const agentDefinition: AgentDefinition = { command: "sh", args: ["-c", "echo boom-before-initialize >&2; exit 3"] };
    await Promise.race([f.listing.expand(target(), agentDefinition), settleOrTimeout(2000)]);
    await f.listing.dispose().catch(() => {});
    assert.ok(
      f.recorded.entries.some((entry) => entry.level === "debug" && entry.line.includes("boom-before-initialize")),
      `agent stderr must reach the host log at debug; got: ${JSON.stringify(f.recorded.entries)}`,
    );
  });

  it("redacts launch secrets from the terminal error and the mirrored stderr at debug", async () => {
    const f = makeFixture();
    const secret = "s3cr3t-launch-value";
    const agentDefinition: AgentDefinition = {
      command: "sh",
      args: ["-c", `echo ${secret} >&2; exit 3`, secret],
    };
    await Promise.race([f.listing.expand(target(), agentDefinition), settleOrTimeout(2000)]);
    await f.listing.dispose().catch(() => {});
    const terminal = f.recorded.entries.filter((entry) => entry.line.includes("discoveryListing[hostile]: listing failed"));
    assert.equal(terminal.length, 1, "the failure writes exactly one terminal line");
    assert.equal(terminal[0]!.level, "error");
    const stderr = f.recorded.entries.filter((entry) => entry.line.includes("discoveryListing[hostile]:") && entry.level === "debug");
    assert.ok(stderr.length >= 1, "agent stderr is mirrored at debug");
    assert.ok(
      stderr.some((entry) => entry.line.includes("[redacted]")),
      "the mirrored stderr redacts the launch secret",
    );
    assert.ok(
      f.recorded.entries.every((entry) => !entry.line.includes(secret)),
      `no log line may contain the launch secret; got: ${JSON.stringify(f.recorded.entries)}`,
    );
  });

  it("redacts launch secrets from the terminal failure error text", async () => {
    const recorded = createRecordingLog();
    const secret = "terminal-s3cr3t-value";
    const listing = createDiscoveryListing({
      isTrusted: () => true,
      hasConsent: () => true,
      spawnAgent: () => fakeSpawn(),
      connect: () => ({ peer: {} as AcpPeer, close: () => {} }),
      initialize: async () => { throw new Error(`initialize failed with ${secret}`); },
      isAuthIntent: () => false,
      log: recorded.log,
      onEvent: () => {},
    });
    const outcome = await listing.expand(target(), { command: "x", args: [secret], protocol: "v1" });
    await listing.dispose();
    assert.equal(outcome.status, "error");
    const terminal = recorded.entries.filter((entry) => entry.line.includes("discoveryListing[hostile]: listing failed"));
    assert.equal(terminal.length, 1, "one terminal failure line");
    assert.equal(terminal[0]!.level, "error");
    assert.ok(terminal[0]!.line.includes("[redacted]"), "the terminal error text is redacted");
    assert.ok(!terminal[0]!.line.includes(secret), "the terminal error carries no secret");
  });

  it("sign-in required logs one info line and no error line", async () => {
    const recorded = createRecordingLog();
    const authError = new Error("sign in required");
    const listing = createDiscoveryListing({
      isTrusted: () => true,
      hasConsent: () => true,
      spawnAgent: () => fakeSpawn(),
      connect: () => ({ peer: {} as AcpPeer, close: () => {} }),
      initialize: async () => { throw authError; },
      isAuthIntent: (error) => error === authError,
      log: recorded.log,
      onEvent: () => {},
    });
    const outcome = await listing.expand(target(), { command: "x", args: [], protocol: "v1" });
    await listing.dispose();
    assert.equal(outcome.status, "error");
    if (outcome.status !== "error") return;
    assert.equal(outcome.authRequired, true);
    const terminal = recorded.entries.filter((entry) => entry.level !== "debug" && entry.line.includes("discoveryListing[hostile]:"));
    assert.equal(terminal.length, 1, "one terminal line for the auth outcome");
    assert.equal(terminal[0]!.level, "info");
    assert.ok(terminal[0]!.line.includes("authentication required"));
    assert.equal(terminal.some((entry) => entry.level === "error"), false, "auth-required is not an error");
  });

  it("a cancelled listing writes no terminal line", async () => {
    const recorded = createRecordingLog();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const listing = createDiscoveryListing({
      isTrusted: () => true,
      hasConsent: () => true,
      spawnAgent: () => fakeSpawn(),
      connect: () => ({ peer: {} as AcpPeer, close: () => {} }),
      initialize: async () => {
        await gate;
        throw new Error("late failure after close");
      },
      isAuthIntent: () => false,
      log: recorded.log,
      onEvent: () => {},
    });
    let spawned = false;
    const pending = listing.expand(target(), { command: "x", args: [], protocol: "v1" });
    spawned = true;
    listing.closeBranch("hostile", process.cwd());
    release();
    const outcome = await pending;
    await listing.dispose();
    assert.equal(spawned, true);
    assert.equal(outcome.status, "cancelled");
    assert.deepEqual(
      recorded.entries.filter((entry) => entry.level !== "debug" && entry.line.includes("discoveryListing[hostile]:")),
      [],
      "a cancelled listing logs no terminal line",
    );
  });
});
