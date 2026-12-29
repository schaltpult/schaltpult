// 13-05 human-checkpoint regression: a discovery child is not a black box.
// (1) Agent stderr must reach the host log (chat parity) — the checkpoint
// defect was an EMPTY "Schaltpult" channel while demo-agent stalled with a
// diagnostic on stderr. (2) Process death (launch failure or pre-initialize
// exit) must surface as a listing error, never an eternal "Loading…" leaf.
// Real spawnAgent + real transport + real initialize — only the agent definition is
// hostile (AGENTS.md: no private stubs for shared seams).
import assert from "node:assert";
import { describe, it } from "mocha";
import type { AgentDefinition } from "../src/connection/spawnTypes.js";
import type { InitializeResult } from "../src/connection/initializeTypes.js";
import type { AcpPeer } from "../src/protocol/peer.js";
import {
  discoveryTarget as target,
  fakeDiscoveryListingFixture,
  realDiscoveryListingFixture,
} from "./support/discoveryListingFixture.js";
import { fakeSpawned } from "./support/fakeSpawned.js";
import { withTimeout } from "./support/ticks.js";

describe("discovery spawn failures surface as listing errors (13-05 checkpoint defect)", () => {
  it("a launch failure (ENOENT) settles with an error event", async () => {
    const f = realDiscoveryListingFixture({ clientName: "discovery-spawn-failure-test" });
    try {
      const agentDefinition: AgentDefinition = { command: "/nonexistent-acp-agent-probe", args: ["--acp"] };
      const outcome = await withTimeout(f.listing.expand(target(), agentDefinition), 2000, "expand() on launch failure");
      assert.equal(outcome.status, "error", "expand() settles with an error when the spawn fails to launch");
      assert.ok(f.events.some((e) => e.event.type === "error"), "a launch failure must emit a listing error event");
      assert.equal(f.events[0]?.event.type, "start");
      const terminal = f.failedLines();
      assert.equal(terminal.length, 1, "one terminal failure line per operation");
      assert.equal(terminal[0]!.level, "error");
    } finally {
      await f.dispose().catch(() => {});
    }
  });

  it("redacts launch secrets from the terminal error and the mirrored stderr at debug", async () => {
    const f = realDiscoveryListingFixture({ clientName: "discovery-spawn-failure-test" });
    try {
      const secret = "s3cr3t-launch-value";
      const agentDefinition: AgentDefinition = {
        command: "sh",
        args: ["-c", `echo ${secret} >&2; exit 3`, secret],
      };
      await withTimeout(f.listing.expand(target(), agentDefinition), 2000, "expand() on launch failure");
      const terminal = f.failedLines();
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
    } finally {
      await f.dispose().catch(() => {});
    }
  });

  it("redacts launch secrets from the terminal failure error text", async () => {
    const secret = "terminal-s3cr3t-value";
    const f = fakeDiscoveryListingFixture({
      spawnAgent: () => fakeSpawned(),
      connect: () => ({ peer: {} as AcpPeer, close: () => {} }),
      initialize: async () => { throw new Error(`initialize failed with ${secret}`); },
      isAuthIntent: () => false,
    });
    const outcome = await f.listing.expand(target(), { command: "x", args: [secret], protocol: "v1" });
    await f.dispose();
    assert.equal(outcome.status, "error");
    const terminal = f.failedLines();
    assert.equal(terminal.length, 1, "one terminal failure line");
    assert.equal(terminal[0]!.level, "error");
    assert.ok(terminal[0]!.line.includes("[redacted]"), "the terminal error text is redacted");
    assert.ok(!terminal[0]!.line.includes(secret), "the terminal error carries no secret");
  });

  it("sign-in required logs one info line and no error line", async () => {
    const authError = new Error("sign in required");
    const f = fakeDiscoveryListingFixture({
      spawnAgent: () => fakeSpawned(),
      connect: () => ({ peer: {} as AcpPeer, close: () => {} }),
      initialize: async () => { throw authError; },
      isAuthIntent: (error) => error === authError,
    });
    const outcome = await f.listing.expand(target(), { command: "x", args: [], protocol: "v1" });
    await f.dispose();
    assert.equal(outcome.status, "error");
    if (outcome.status !== "error") return;
    assert.equal(outcome.authRequired, true);
    const terminal = f.terminalLines();
    assert.equal(terminal.length, 1, "one terminal line for the auth outcome");
    assert.equal(terminal[0]!.level, "info");
    assert.ok(terminal[0]!.line.includes("authentication required"));
    assert.equal(terminal.some((entry) => entry.level === "error"), false, "auth-required is not an error");
  });

  it("a cancelled listing writes no terminal line", async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const f = fakeDiscoveryListingFixture({
      spawnAgent: () => fakeSpawned(),
      connect: () => ({ peer: {} as AcpPeer, close: () => {} }),
      initialize: async () => {
        await gate;
        throw new Error("late failure after close");
      },
      isAuthIntent: () => false,
    });
    let spawned = false;
    const pending = f.listing.expand(target(), { command: "x", args: [], protocol: "v1" });
    spawned = true;
    f.listing.closeBranch("hostile", process.cwd());
    release();
    const outcome = await pending;
    await f.dispose();
    assert.equal(spawned, true);
    assert.equal(outcome.status, "cancelled");
    assert.deepEqual(
      f.terminalLines(),
      [],
      "a cancelled listing logs no terminal line",
    );
  });

  it("a silent agent ends the listing: at the start, and at a page", async () => {
    for (const [silent, message] of [["initialize", /did not start in time/], ["session/list", /did not answer in time/]] as const) {
      let kills = 0;
      const f = fakeDiscoveryListingFixture({
        startTimeoutMs: silent === "initialize" ? 20 : 5_000,
        answerTimeoutMs: 20,
        spawnAgent: () => fakeSpawned({ kill: async () => { kills += 1; } }),
        connect: () => ({ peer: { listSessions: () => new Promise(() => {}) } as unknown as AcpPeer, close: () => {} }),
        initialize: () => silent === "initialize" ? new Promise<InitializeResult>(() => {})
          : Promise.resolve({ capabilities: { sessionList: true }, authMethods: [] } as never),
        isAuthIntent: () => false,
      });
      const outcome = await withTimeout(f.listing.expand(target(), { command: "x", args: [], protocol: "v1" }), 2000, `silent agent (${silent})`);
      assert.ok(outcome.status === "error", silent);
      assert.match(String(outcome.error), message);
      assert.deepEqual(f.events.map((entry) => entry.event.type), ["start", "error"], silent);
      assert.ok(kills > 0, `${silent}: the process is stopped`);
      await f.dispose();
    }
  });
});
