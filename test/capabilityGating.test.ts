// CROSS-06: per-connection capability gating (§2.4) verified end-to-end
// against real SDK initialize handshakes — session-method gates, visible
// fallbacks on every existing surface, two-connection isolation, and
// interleaved-initialize ownership.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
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

    it("loadSession: true advertises load; false does not", () => {
      assert.equal(mapAgentCapabilities({ loadSession: true }).loadSession, true);
      assert.equal(mapAgentCapabilities({ loadSession: false }).loadSession, false);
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
    ["absent data", undefined],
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

  it("per-connection isolation: a sibling connection's advertisement never unlocks this one", async () => {
    // Two connections of the SAME agent definition with different capabilities.
    const advertises = createMockAgent({ initialize: withCaps({ sessionCapabilities: { close: {} } }) });
    const doesNot = createMockAgent();
    const fa = makeFixture(advertises);
    const fb = makeFixture(doesNot);
    await fa.chat.start();
    await fb.chat.start();
    await fa.chat.prompt("a");
    await fb.chat.prompt("b");
    await fb.chat.dispose();
    await settle();
    assert.deepStrictEqual(doesNot.received.close, []); // never infers from A
    assert.ok(fb.logs.some((l) => l.includes("session/close not advertised")));
    assert.ok(!fa.logs.some((l) => l.includes("session/close not advertised")));
    await fa.chat.dispose();
    await settle();
    assert.deepStrictEqual(advertises.received.close.map((c) => c.sessionId), ["s1"]);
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

  it("B03/T03 reconnect fallback: prior session unrestorable without load/resume shows a visible notice and blocks the silent new-session fall-through", async () => {
    const f = makeFixture(createMockAgent()); // nothing advertised
    await f.chat.start();
    await f.chat.prompt("first turn"); // session s1 established
    await f.chat.reconnect();
    const notices = f.envelopes.filter((e) => e.op.kind === "append" && e.op.item.type === "notice");
    assert.ok(
      notices.some((e) => /session\/load and session\/resume are not advertised/.test(JSON.stringify(e))),
      `expected a visible reconnect fallback notice, got: ${JSON.stringify(notices)}`,
    );
    await assert.rejects(() => f.chat.prompt("second turn"), /restore|reconnect|new chat/i, "no silent session/new after an unrestorable reconnect");
    assert.strictEqual(f.mock.received.sessionNew.length, 1, "exactly one session/new — the original");
  });

  it("B03/T03 reconnect with restoration advertised actually restores: no unrestorable notice, resume/load RPC issued, next prompt keeps s1", async () => {
    const f = makeFixture(createMockAgent({ initialize: withCaps({ loadSession: true }) }));
    await f.chat.start();
    await f.chat.prompt("first turn");
    await f.chat.reconnect();
    await f.chat.prompt("second turn");
    const notices = f.envelopes.filter((e) => e.op.kind === "append" && e.op.item.type === "notice");
    assert.ok(
      !notices.some((e) => /not advertised/.test(JSON.stringify(e))),
      `no fallback notice expected when load is advertised, got: ${JSON.stringify(notices)}`,
    );
    assert.strictEqual(f.mock.received.load.length, 1, "session/load restoration actually hit the wire (T03: notice-absence proves nothing)");
    assert.deepStrictEqual(f.mock.received.load[0], { sessionId: "s1", cwd: "/ws", mcpServers: [] });
    assert.deepStrictEqual(f.mock.received.prompt.map((p) => p.sessionId), ["s1", "s1"], "the next prompt kept the original session identity");
    assert.strictEqual(f.mock.received.sessionNew.length, 1, "no unintended session/new");
  });

  it("invariant: every optional-method call site reads the owning connection's capability record", () => {
    const srcRoot = resolve(process.cwd(), "src"); // mocha runs from the repo root
    const files = ["chat/chatAggregate.ts", "connection/connection.ts", "extension.ts", "vscode/panel.ts"];
    const unguarded: string[] = [];
    const ungated: string[] = [];
    for (const file of files) {
      const source = readFileSync(join(srcRoot, file), "utf8");
      const lines = source.split("\n");
      lines.forEach((line, i) => {
        const m = /\.(load|list|resume|close)\b/.exec(
          /methods\.agent\.session\.[a-zA-Z]+/.exec(line)?.[0] ?? "",
        );
        if (!m) return;
        const method = m[1]!;
        // Every optional-method call site (close 06-01, load/resume 06-02)
        // must reference the owning connection's record nearby.
        // 06-02: 30-line window — the load/resume gate sits in openExisting,
        // a few lines above the request call sites.
        const window = lines.slice(Math.max(0, i - 30), i + 1).join("\n");
        const gateRe = /sessionClose|loadSession|sessionResume|sessionList|capabilities/;
        if (!gateRe.test(window)) {
          if (method === "close") unguarded.push(`${file}:${i + 1}`);
          else ungated.push(`${file}:${i + 1} (${method})`);
        }
      });
    }
    assert.deepStrictEqual(unguarded, [], "session/close call site not reading the owning CapabilityRecord");
    assert.deepStrictEqual(ungated, [], "ungated optional session/load|list|resume call site — add gating + extend this invariant");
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
