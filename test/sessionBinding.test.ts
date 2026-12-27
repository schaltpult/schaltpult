// 06.2-05 (B03/A01/T03): the explicit session-binding union and the
// capability-positive reconnect restoration, proven at the RPC level —
// the next prompt's session identity and the absence of unintended
// session/new calls, not notice presence/absence.

import assert from "node:assert/strict";
import {
  RequestError,
  type InitializeResponse,
} from "@agentclientprotocol/sdk/unstable";
import type { ChildProcess } from "node:child_process";
import { createChatAggregate } from "../src/chat/chatAggregate.js";
import type { ChatAggregate, OutEnvelope } from "../src/chat/chatTypes.js";
import { isAuthRequired } from "../src/util/errors.js";
import type { AgentDefinition, SpawnedAgent } from "../src/connection/spawnTypes.js";
import { createMockAgent, DEFAULT_INITIALIZE_RESPONSE, type MockAgent, type MockAgentOverrides } from "./mocks/agent.js";
import {
  planRestoration,
  mayCreateSession,
  establishmentError,
  type SessionBinding,
} from "../src/connection/sessionBinding.js";
import { connectMockAgent } from "./support/agentFixtures.js";
import { settle } from "./support/serverWaits.js";
import type { AcpPeer } from "../src/protocol/peer.js";
import { noopLog } from "../src/util/log.js";

const agentDefinition: AgentDefinition = { command: "mock", args: [] };

function fakeSpawned(): SpawnedAgent & { forceKill(): void } {
  return {
    child: {} as ChildProcess,
    mechanism: "posix" as const,
    exited: new Promise<never>(() => {}),
    kill: async () => {},
    // Required force signature ahead of the public contract (28-05).
    forceKill: () => {},
    onStderrLine: () => {},
    onCrash: () => {},
  };
}

type Fixture = {
  chat: ChatAggregate;
  envelopes: OutEnvelope[];
  rpcErrors: unknown[];
  gone: string[];
  mock: MockAgent;
};

function makeFixture(overrides: MockAgentOverrides = {}): Fixture {
  const envelopes: OutEnvelope[] = [];
  const rpcErrors: unknown[] = [];
  const gone: string[] = [];
  const mock = createMockAgent(overrides);
  const deps = {
    spawnAgent: () => fakeSpawned(),
    createConnection: connectMockAgent(mock),
    initialize: (peer: AcpPeer) => peer.initialize(),
    isAuthIntent: isAuthRequired,
    isAuthRequired,
    onRpcError: (error: unknown) => rpcErrors.push(error),
    onSessionGone: (sessionId: string) => gone.push(sessionId),
    log: noopLog,
    emit: (e: OutEnvelope) => envelopes.push(e),
    onStateChange: () => {},
  };
  const chat = createChatAggregate({ agentDefinition, cwd: "/ws", chatId: `chat-${Math.random().toString(36).slice(2)}`, deps });
  return { chat, envelopes, rpcErrors, gone, mock };
}

const caps = (agentCapabilities: InitializeResponse["agentCapabilities"]): InitializeResponse => ({
  ...DEFAULT_INITIALIZE_RESPONSE,
  agentCapabilities,
});

const RESUME_ONLY = caps({ sessionCapabilities: { resume: {} } });
const LOAD_ONLY = caps({ loadSession: true });
const BOTH = caps({ loadSession: true, sessionCapabilities: { resume: {} } });

const notices = (f: Fixture) =>
  f.envelopes.filter((e) => e.op.kind === "append" && e.op.item.type === "notice").map((e) => JSON.stringify(e));

describe("session binding union (A01, pure)", () => {
  it("A01: planRestoration prefers resume, falls back to staged load, and reports unsupported", () => {
    assert.deepStrictEqual(planRestoration({ sessionResume: true, loadSession: false }, "s1"), { action: "resume", sessionId: "s1" });
    assert.deepStrictEqual(planRestoration({ sessionResume: true, loadSession: true }, "s1"), { action: "resume", sessionId: "s1" }, "resume preferred when both advertised");
    assert.deepStrictEqual(planRestoration({ sessionResume: false, loadSession: true }, "s1"), { action: "load", sessionId: "s1", transcript: "replace" });
    assert.deepStrictEqual(planRestoration({ sessionResume: false, loadSession: false }, "s1"), { action: "none", reason: "unsupported" });
  });

  it("A01/B03: only the provisional binding authorizes lazy session creation", () => {
    const provisional: SessionBinding = { state: "provisional", intent: { kind: "first-send" } };
    assert.equal(mayCreateSession(provisional), true);
    for (const binding of [
      { state: "opening-existing", sessionId: "s1", intent: { kind: "historical-open", mode: "load" as const } },
      { state: "established", sessionId: "s1", intent: { kind: "first-send" } },
      { state: "restoration-required", sessionId: "s1", intent: { kind: "reconnect-restore" }, transcript: "retain" as const },
      { state: "failed-open", sessionId: "s1", reason: "unsupported" as const, intent: { kind: "reconnect-restore" } },
    ] as SessionBinding[]) {
      assert.equal(mayCreateSession(binding), false, binding.state);
    }
  });

  it("A01: establishmentError names the recovery for every blocked binding", () => {
    for (const binding of [
      { state: "restoration-required", sessionId: "s1", intent: { kind: "reconnect-restore" }, transcript: "retain" as const },
      { state: "failed-open", sessionId: "s1", reason: "unsupported" as const, intent: { kind: "reconnect-restore" } },
      { state: "failed-open", sessionId: "s1", reason: "gone" as const, intent: { kind: "reconnect-restore" } },
    ] as SessionBinding[]) {
      const message = establishmentError(binding);
      assert.ok(message && /restore|reconnect|new chat|exists/i.test(message), `${binding.state}: ${message}`);
    }
    assert.equal(establishmentError({ state: "provisional", intent: { kind: "first-send" } }), undefined);
  });
});

describe("reconnect restoration (B03/T03, RPC-proven)", () => {
  it("B03/T03: both capabilities advertised → reconnect issues session/resume(s1); the next prompt uses s1; no second session/new", async () => {
    const f = makeFixture({ initialize: BOTH });
    await f.chat.start();
    await f.chat.prompt("first turn");
    const sessionNewsBefore = f.mock.received.sessionNew.length;
    await f.chat.reconnect();
    assert.deepStrictEqual(f.mock.received.resume.map((p) => p.sessionId), ["s1"], "resume(s1) hit the wire");
    assert.deepStrictEqual(f.mock.received.load, [], "load not used when resume is advertised");
    await f.chat.prompt("second turn");
    assert.strictEqual(f.chat.state().sessionId, "s1", "next intentional prompt keeps the original session identity");
    assert.strictEqual(f.mock.received.sessionNew.length, sessionNewsBefore, "no unintended session/new");
    assert.deepStrictEqual(f.mock.received.prompt.map((p) => p.sessionId), ["s1", "s1"]);
    assert.ok(!notices(f).some((n) => /Earlier messages unavailable/.test(n)), "retained-transcript reconnect shows no earlier-messages notice");
    await f.chat.dispose();
  });

  it("B03/T03: load-only advertisement stages a replacement replay — merged, not duplicated — and the next prompt uses s1", async () => {
    const f = makeFixture({ initialize: LOAD_ONLY });
    await f.chat.start();
    await f.chat.prompt("first turn");
    await f.chat.reconnect();
    assert.deepStrictEqual(f.mock.received.load.map((p) => p.sessionId), ["s1"], "session/load(s1) restoration");
    await f.chat.prompt("second turn");
    assert.strictEqual(f.chat.state().sessionId, "s1");
    assert.strictEqual(f.mock.received.sessionNew.length, 1, "no unintended session/new");
    await f.chat.dispose();
  });

  it("B03: neither advertisement → visible fallback notice AND the next prompt is blocked with explicit recovery, never a silent new session", async () => {
    const f = makeFixture({ initialize: caps({}) });
    await f.chat.start();
    await f.chat.prompt("first turn");
    await f.chat.reconnect();
    assert.ok(
      notices(f).some((n) => /session\/load and session\/resume are not advertised/.test(n)),
      "unrestorable fallback stays visible",
    );
    await assert.rejects(() => f.chat.prompt("second turn"), /restore|reconnect|new chat/i);
    assert.strictEqual(f.mock.received.sessionNew.length, 1, "B03 fall-through to session/new is impossible");
    await f.chat.dispose();
  });

  it("B03: session-gone restoration prunes metadata (onSessionGone) and blocks sending as an explicit recovery fact", async () => {
    const f = makeFixture({
      initialize: RESUME_ONLY,
      resumeSession: () => {
        throw new RequestError(-32001, "no such session: gone");
      },
    });
    await f.chat.start();
    await f.chat.prompt("first turn");
    await f.chat.reconnect();
    assert.deepStrictEqual(f.gone, ["s1"], "gone prunes the history entry through the existing callback");
    await assert.rejects(() => f.chat.prompt("second turn"), /no longer exists|restore/i);
    assert.strictEqual(f.mock.received.sessionNew.length, 1);
    await f.chat.dispose();
  });

  it("B03/CON-06: auth-required restoration routes to auth (onRpcError), keeps the restore intent, and never creates a session", async () => {
    const f = makeFixture({
      initialize: RESUME_ONLY,
      resumeSession: () => {
        throw new RequestError(-32000, "Authentication required");
      },
    });
    await f.chat.start();
    await f.chat.prompt("first turn");
    await f.chat.reconnect();
    assert.equal(f.rpcErrors.length, 1, "the auth error was routed, not swallowed");
    // 06.2-06 (B05): the restore intent is retained as auth-required — the
    // block names the sign-in recovery instead of the generic restore line.
    await assert.rejects(() => f.chat.prompt("second turn"), /sign in|restore|retry/i);
    assert.strictEqual(f.mock.received.sessionNew.length, 1, "no session/new while authentication is pending");
    await f.chat.dispose();
  });

  it("B03: an expired login during restoration offers sign-in and prunes nothing", async () => {
    const f = makeFixture({
      initialize: RESUME_ONLY,
      resumeSession: () => {
        // The words also match the prose of a gone session.
        throw new RequestError(-32000, "Your login session has expired. Please log in again.");
      },
    });
    await f.chat.start();
    await f.chat.prompt("first turn");
    await f.chat.reconnect();
    assert.deepStrictEqual(f.gone, [], "the history entry and the unsent text stay");
    assert.equal(f.rpcErrors.length, 1, "the auth error was routed");
    assert.strictEqual(f.chat.state().sessionId, "s1", "the session stays bound for the retry");
    await f.chat.dispose();
  });

  it("B03: close during restoration aborts and neutralizes the late response — no throw, no new session", async () => {
    const f = makeFixture({
      initialize: RESUME_ONLY,
      resumeSession: (_params, signal) =>
        new Promise((_resolve, reject) => {
          signal?.addEventListener("abort", () => reject(new RequestError(-32800, "cancelled")), { once: true });
        }),
    });
    await f.chat.start();
    await f.chat.prompt("first turn");
    const reconnecting = f.chat.reconnect();
    await settle(2);
    await f.chat.close("shutdown");
    await reconnecting; // must settle, never reject
    await settle(2);
    assert.strictEqual(f.mock.received.sessionNew.length, 1);
    await f.chat.dispose();
  });

  it("T03: a failed historical open also blocks the silent session/new fall-through (A01 acceptance)", async () => {
    const f = makeFixture({
      initialize: LOAD_ONLY,
      loadSession: () => {
        throw new RequestError(-32001, "boom");
      },
    });
    await assert.rejects(() => f.chat.loadExisting("sess-9"), /boom/);
    await assert.rejects(() => f.chat.prompt("hello"), /restore|reconnect|new chat|load/i, "failed reopen cannot create a new session");
    assert.strictEqual(f.mock.received.sessionNew.length, 0, "zero session/new after a failed reopen");
    await f.chat.dispose();
  });
});
