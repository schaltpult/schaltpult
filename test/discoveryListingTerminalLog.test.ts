// Terminal logging guard coverage for discovery listings: one terminal line per
// operation, guard reset for loadMore/retryAfterAuth, silence on cancellation,
// and no duplicate from overlapping failListing/outer catch paths.
import assert from "node:assert/strict";
import { describe, it } from "mocha";
import { createDiscoveryListing, type DiscoveryEvent } from "../src/discovery/discoveryListing.js";
import type { DiscoveryTarget } from "../src/discovery/discoveryIdentity.js";
import type { AgentDefinition, SpawnedAgent } from "../src/connection/spawnTypes.js";
import type { InitializeResult } from "../src/connection/initializeTypes.js";
import type { AcpPeer } from "../src/protocol/peer.js";
import { createRecordingLog } from "./support/recordingLog.js";

type Deferred<T> = {
  promise: Promise<T>;
  resolve(value: T): void;
  reject(error: unknown): void;
};

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

type ListParams = { cwd: string; cursor?: string };

function makeFixture() {
  const recorded = createRecordingLog();
  const events: Array<{ target: DiscoveryTarget; event: DiscoveryEvent }> = [];
  const spawnedSignals: Deferred<void>[] = [];
  const exits: Deferred<void>[] = [];
  let listSessionsImpl: (params: ListParams, signal: AbortSignal) => Promise<unknown> =
    async () => ({ sessions: [], nextCursor: null });
  let initializeImpl: () => Promise<InitializeResult> = async () =>
    ({ authMethods: [], capabilities: { sessionList: true } } as unknown as InitializeResult);

  const listing = createDiscoveryListing({
    isTrusted: () => true,
    hasConsent: () => true,
    spawnAgent: () => {
      const spawnedSignal = deferred<void>();
      const exit = deferred<void>();
      spawnedSignals.push(spawnedSignal);
      exits.push(exit);
      spawnedSignal.resolve(undefined);
      return {
        child: {},
        exited: exit.promise,
        onStderrLine: () => {},
        onCrash: () => {},
        kill: async () => {},
      } as unknown as SpawnedAgent;
    },
    connect: () => ({
      peer: {
        listSessions: (params: ListParams, signal: AbortSignal) => listSessionsImpl(params, signal),
        authenticate: async () => {},
      } as unknown as AcpPeer,
      close: () => {},
    }),
    initialize: () => initializeImpl(),
    isAuthIntent: (error) => error instanceof Error && error.message.includes("auth-required"),
    log: recorded.log,
    onEvent: (target, event) => events.push({ target, event }),
  });

  return {
    listing,
    recorded,
    events,
    exits,
    setListSessions(impl: (params: ListParams, signal: AbortSignal) => Promise<unknown>): void {
      listSessionsImpl = impl;
    },
    setInitialize(impl: () => Promise<InitializeResult>): void {
      initializeImpl = impl;
    },
    lastSpawnedSignal(): Promise<void> {
      return spawnedSignals.at(-1)!.promise;
    },
    terminalLines() {
      return recorded.entries.filter((entry) =>
        entry.line.includes("discoveryListing[hostile]: listing failed")
        || entry.line.includes("discoveryListing[hostile]: authentication required"));
    },
  };
}

const target = (): DiscoveryTarget => ({
  agentName: "hostile",
  cwd: "/workspace",
  generation: 1,
  launchIdentity: "hostile",
});

const definition = (): AgentDefinition => ({ command: "agent", args: [], protocol: "v1" });

const pageOne = {
  sessions: [{ sessionId: "s1", cwd: "/workspace", title: "one" }],
  nextCursor: "cursor-2",
};

function authError(): Error {
  return new Error("auth-required");
}

describe("discovery listing terminal log guard", () => {
  it("loadMore resets the guard: an auth outcome and a later failure each emit one terminal line", async () => {
    const f = makeFixture();
    try {
      f.setListSessions(async () => pageOne);
      const first = await f.listing.expand(target(), definition());
      assert.equal(first.status, "ok");
      assert.equal(f.terminalLines().length, 0);

      f.setListSessions(async () => { throw authError(); });
      const authOutcome = await f.listing.loadMore("hostile", "/workspace");
      assert.equal(authOutcome.status, "error");
      assert.equal(authOutcome.status === "error" && authOutcome.authRequired, true);
      assert.equal(f.terminalLines().length, 1);
      assert.equal(f.terminalLines()[0]!.level, "info");
      assert.match(f.terminalLines()[0]!.line, /authentication required/);

      f.setListSessions(async () => { throw new Error("second page boom"); });
      const failed = await f.listing.loadMore("hostile", "/workspace");
      assert.equal(failed.status, "error");
      assert.equal(f.terminalLines().length, 2, "guard reset gives the later failure its own line");
      assert.equal(f.terminalLines()[1]!.level, "error");
      assert.match(f.terminalLines()[1]!.line, /listing failed: second page boom/);
    } finally {
      await f.listing.dispose();
    }
  });

  it("retryAfterAuth resets the guard after an auth failure and logs one error line for its own failure", async () => {
    const f = makeFixture();
    try {
      f.setListSessions(async () => { throw authError(); });
      const first = await f.listing.expand(target(), definition());
      assert.equal(first.status, "error");
      assert.equal(first.status === "error" && first.authRequired, true);
      assert.equal(f.terminalLines().length, 1);
      assert.equal(f.terminalLines()[0]!.level, "info");

      f.setListSessions(async () => { throw new Error("retry failed"); });
      const retried = await f.listing.retryAfterAuth("hostile", "/workspace");
      assert.equal(retried.status, "error");
      assert.equal(f.terminalLines().length, 2, "retry failure emits its own single terminal line");
      assert.equal(f.terminalLines()[1]!.level, "error");
      assert.match(f.terminalLines()[1]!.line, /listing failed: retry failed/);
      assert.equal(f.terminalLines().filter((entry) => entry.level === "info").length, 1);
    } finally {
      await f.listing.dispose();
    }
  });

  it("a cancelled loadMore writes no terminal line", async () => {
    const f = makeFixture();
    try {
      f.setListSessions(async () => pageOne);
      const first = await f.listing.expand(target(), definition());
      assert.equal(first.status, "ok");

      const started = deferred<void>();
      const response = deferred<unknown>();
      f.setListSessions(() => {
        started.resolve(undefined);
        return response.promise;
      });
      const pending = f.listing.loadMore("hostile", "/workspace");
      await started.promise;
      f.listing.closeBranch("hostile", "/workspace");
      response.reject(new Error("late answer"));
      const outcome = await pending;
      assert.equal(outcome.status, "cancelled");
      assert.deepEqual(f.terminalLines(), [], "cancelled loadMore logs no terminal line");
    } finally {
      await f.listing.dispose();
    }
  });

  it("process death during initialize emits one terminal line despite the overlapping outer catch", async () => {
    const f = makeFixture();
    try {
      f.setInitialize(() => new Promise<InitializeResult>(() => {}));
      const pending = f.listing.expand(target(), definition());
      await f.lastSpawnedSignal();
      f.exits[0]!.resolve(undefined);
      const outcome = await pending;
      assert.equal(outcome.status, "error");
      const terminal = f.terminalLines();
      assert.equal(terminal.length, 1, "failListing and outer catch share one guard");
      assert.equal(terminal[0]!.level, "error");
      assert.match(terminal[0]!.line, /agent process exited before listing completed/);
      assert.equal(f.events.filter((entry) => entry.event.type === "error").length, 1);
    } finally {
      await f.listing.dispose();
    }
  });

  it("auth-parked process death emits the auth line once and the death error once", async () => {
    const f = makeFixture();
    try {
      f.setListSessions(async () => { throw authError(); });
      const first = await f.listing.expand(target(), definition());
      assert.equal(first.status, "error");
      assert.equal(f.terminalLines().length, 1);
      assert.equal(f.terminalLines()[0]!.level, "info");
      assert.match(f.terminalLines()[0]!.line, /authentication required/);

      f.exits[0]!.resolve(undefined);
      await new Promise(resolve => setTimeout(resolve, 10));
      const terminal = f.terminalLines();
      assert.equal(terminal.length, 2, "parked process death gets its own terminal line");
      assert.equal(terminal[0]!.level, "info");
      assert.match(terminal[0]!.line, /authentication required/);
      assert.equal(terminal[1]!.level, "error");
      assert.match(terminal[1]!.line, /listing failed: agent process exited before listing completed/);
    } finally {
      await f.listing.dispose();
    }
  });
});
