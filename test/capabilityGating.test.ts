// CROSS-06: per-connection capability gating (§2.4) verified end-to-end
// against real SDK initialize handshakes — session-method gates, visible
// fallbacks on every existing surface, two-connection isolation, and
// interleaved-initialize ownership.

import assert from "node:assert/strict";
import {
  RequestError,
  type InitializeResponse,
} from "@agentclientprotocol/sdk/unstable";
import type { ChildProcess } from "node:child_process";
import { mapAgentCapabilities } from "../src/connection/connection.js";
import { createChatAggregate } from "../src/chat/chatAggregate.js";
import type { ChatAggregate, OutEnvelope } from "../src/chat/chatTypes.js";
import { isAuthRequired } from "../src/util/errors.js";
import type { AgentDefinition, SpawnedAgent, CrashInfo } from "../src/connection/spawnTypes.js";
import { createMockAgent, type MockAgent } from "./mocks/agent.js";
import { connectMockAgent } from "./support/agentFixtures.js";
import type { AcpPeer } from "../src/protocol/peer.js";
import { settle } from "./support/ticks.js";
import type { Log } from "../src/util/log.js";
const collectLog = (sink: (line: string) => void): Log => ({ error: sink, warn: sink, info: sink, debug: sink });

const agentDefinition: AgentDefinition = { command: "mock", args: [] };

function fakeSpawned() {
  const stderrCbs: Array<(line: string) => void> = [];
  const crashCbs: Array<(info: CrashInfo) => void> = [];
  const spawned = {
    child: {} as ChildProcess,
    mechanism: "posix" as const,
    exited: new Promise<never>(() => {}),
    killCount: 0,
    async kill() {
      this.killCount++;
    },
    // Required force signature ahead of the public contract (28-05).
    forceKill() {
      this.killCount++;
    },
    onStderrLine(cb: (line: string) => void) {
      stderrCbs.push(cb);
    },
    onCrash(cb: (info: CrashInfo) => void) {
      crashCbs.push(cb);
    },
  } satisfies SpawnedAgent & { forceKill(): void; killCount: number };
  return spawned;
}

type Fixture = {
  chat: ChatAggregate;
  logs: string[];
  envelopes: OutEnvelope[];
  mock: MockAgent;
};

function makeFixture(mock: MockAgent): Fixture {
  const logs: string[] = [];
  const envelopes: OutEnvelope[] = [];
  const spawned = fakeSpawned();
  const deps = {
    spawnAgent: () => spawned,
    createConnection: connectMockAgent(mock),
    initialize: (peer: AcpPeer) => peer.initialize(),
    isAuthIntent: isAuthRequired,
    isAuthRequired,
    log: collectLog((line) => logs.push(line)),
    emit: (e: OutEnvelope) => envelopes.push(e),
    onStateChange: () => {},
  };
  const chat = createChatAggregate({ agentDefinition, cwd: "/ws", chatId: `chat-${Math.random().toString(36).slice(2)}`, deps });
  return { chat, logs, envelopes, mock };
}

const withCaps = (agentCapabilities: InitializeResponse["agentCapabilities"]): InitializeResponse => ({
  protocolVersion: 1,
  agentCapabilities,
  agentInfo: { name: "mock", version: "0" },
  authMethods: [],
});


describe("capability gating (CROSS-06, §2.4)", () => {
  describe("mapAgentCapabilities session-method gates", () => {
    it("empty-object sessionCapabilities.{list,resume,close} each advertise their method", () => {
      const rec = mapAgentCapabilities({ sessionCapabilities: { list: {}, resume: {}, close: {} } });
      assert.equal(rec.sessionList, true);
      assert.equal(rec.sessionResume, true);
      assert.equal(rec.sessionClose, true);
      assert.equal(rec.session, true);
    });

    it("omitted, null, malformed sessionCapabilities or entries advertise nothing", () => {
      for (const bad of [undefined, null, "nope", { list: "nope" }, { close: null }]) {
        const rec = mapAgentCapabilities({ sessionCapabilities: bad } as never);
        assert.equal(rec.session, bad !== undefined && bad !== null && typeof bad === "object");
        assert.equal(rec.sessionList, false, `list for ${JSON.stringify(bad)}`);
        assert.equal(rec.sessionResume, false, `resume for ${JSON.stringify(bad)}`);
        assert.equal(rec.sessionClose, false, `close for ${JSON.stringify(bad)}`);
      }
    });
  });

  it("session/close advertised → teardown sends session/close on the owning connection", async () => {
    const mock = createMockAgent({ initialize: withCaps({ sessionCapabilities: { close: {} } }) });
    const f = makeFixture(mock);
    await f.chat.start();
    await f.chat.prompt("hello");
    await f.chat.dispose();
    await settle();
    assert.deepStrictEqual(mock.received.close.map((c) => c.sessionId), ["s1"]);
    assert.equal(f.chat.state().lifecycle.phase, "closed");
  });

  for (const [label, data] of [
    ["matching data.sessionId", { sessionId: "s1" }],
    ["mismatched data.sessionId", { sessionId: "other" }],
  ] as const) {
    it(`session/close -32002 with ${label} is a successful close (SC-2)`, async () => {
      // SDK ≥2.4 resolves a -32002 close response client-side
      // (jsonrpc.js treatSessionNotFoundAsSuccess), so the aggregate never
      // sees the error — dispose must simply succeed, whatever data the
      // agent echoed on the error frame.
      const mock = createMockAgent({
        initialize: withCaps({ sessionCapabilities: { close: {} } }),
        closeSession: () => {
          throw new RequestError(-32002, "Resource not found", data);
        },
      });
      const f = makeFixture(mock);
      await f.chat.start();
      await f.chat.prompt("hello");
      await f.chat.dispose();
      await settle();
      assert.equal(f.chat.state().lifecycle.phase, "closed");
      assert.ok(!f.logs.some((l) => l.includes("close failed")), `no failure log: ${JSON.stringify(f.logs)}`);
    });
  }

  it("a non-session-gone close error still surfaces as a retirement failure", async () => {
    const mock = createMockAgent({
      initialize: withCaps({ sessionCapabilities: { close: {} } }),
      closeSession: () => {
        throw new RequestError(-32001, "boom");
      },
    });
    const f = makeFixture(mock);
    await f.chat.start();
    await f.chat.prompt("hello");
    await f.chat.dispose();
    await settle();
    assert.equal(f.chat.state().lifecycle.phase, "closed");
    assert.ok(
      f.logs.some((l) => l.includes("close failed")),
      `expected the retirement failure log, got: ${JSON.stringify(f.logs)}`,
    );
    assert.ok(!f.logs.some((l) => l.includes("session already closed")));
  });

  it("session/close not advertised → teardown terminates without the RPC AND shows the visible skip notice", async () => {
    const f = makeFixture(createMockAgent()); // no capabilities advertised
    await f.chat.start();
    await f.chat.prompt("hello");
    await f.chat.dispose();
    await settle();
    assert.deepStrictEqual(f.mock.received.close, []);
    assert.ok(
      f.logs.some((l) => l.includes("session/close not advertised")),
      `expected a visible skip notice in logs, got: ${JSON.stringify(f.logs)}`,
    );
  });

  it("interleaved initializes: each connection's record reflects its own result", async () => {
    const deferred: Array<() => void> = [];
    const resolveOrder: string[] = [];
    const mk = (advertise: boolean) =>
      createMockAgent({
        initializeFn: () =>
          new Promise<InitializeResponse>((res) => {
            deferred.push(() => res(withCaps(advertise ? { sessionCapabilities: { close: {} } } : {})));
          }),
      });
    const mockA = mk(true);
    const mockB = mk(false);
    const fa = makeFixture(mockA);
    const fb = makeFixture(mockB);
    const startA = fa.chat.start();
    const startB = fb.chat.start();
    await settle(); // both initialize RPCs are in flight
    // Resolve in interleaved (reverse) order: B first, then A.
    deferred[1]!();
    resolveOrder.push("B");
    deferred[0]!();
    resolveOrder.push("A");
    await Promise.all([startA, startB]);
    await fa.chat.prompt("a");
    await fb.chat.prompt("b");
    await fa.chat.dispose();
    await fb.chat.dispose();
    await settle();
    // A's own record said close; B's own record did not — no cross-assignment.
    assert.deepStrictEqual(mockA.received.close.map((c) => c.sessionId), ["s1"]);
    assert.deepStrictEqual(mockB.received.close, []);
    assert.ok(fb.logs.some((l) => l.includes("session/close not advertised")));
  });

  it("B03/T03 capability matrix: a failed-open binding cannot create a session through the options path either", async () => {
    const f = makeFixture(createMockAgent()); // nothing advertised → unsupported restoration
    await f.chat.start();
    await f.chat.prompt("first turn"); // s1
    await f.chat.reconnect(); // restoration unsupported → failed-open
    const out = await f.chat.setOption("mode", "fast");
    // Quick 261007-h2w: a sessionless pick queues (ok) but can never
    // lazy-create a session — sends stay blocked by the failed-open binding.
    assert.deepStrictEqual(out, { ok: true }, "the pick queues without a session");
    assert.strictEqual(f.mock.received.sessionNew.length, 1, "no session/new through the option path");
    assert.deepStrictEqual(f.mock.received.setConfigOption, []);
    await assert.rejects(() => f.chat.prompt("second turn"), /restore|reconnect|new chat/i,
      "the queued pick never reaches the agent while the binding blocks sends");
    await f.chat.dispose();
  });
});
