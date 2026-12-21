// Extracted from ./sessionBinding.test.ts by scripts/extract-r-tests.mjs — R-bucket tests only.
// Review, then: node scripts/test-tiers.mjs archive --bucket R
// 06.2-05 (B03/A01/T03): the explicit session-binding union and the
// capability-positive reconnect restoration, proven at the RPC level —
// the next prompt's session identity and the absence of unintended
// session/new calls, not notice presence/absence.

import assert from "node:assert/strict";
import { type InitializeResponse } from "@agentclientprotocol/sdk/unstable";
import type { ChildProcess } from "node:child_process";
import { createChatAggregate } from "../src/chat/chatAggregate.js";
import type { ChatAggregate, OutEnvelope } from "../src/chat/chatTypes.js";
import { isAuthRequired } from "../src/util/errors.js";
import type { AgentDefinition, SpawnedAgent } from "../src/connection/spawnTypes.js";
import { createMockAgent, DEFAULT_INITIALIZE_RESPONSE, type MockAgent, type MockAgentOverrides } from "./mocks/agent.js";
import { connectMockAgent } from "./support/agentFixtures.js";
import type { AcpPeer } from "../src/protocol/peer.js";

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
    onRpcError: (error: unknown) => rpcErrors.push(error),
    onSessionGone: (sessionId: string) => gone.push(sessionId),
    log: () => {},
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

describe("reconnect restoration (B03/T03, RPC-proven)", () => {

  it("B03: resume-only advertisement restores through session/resume and blocks nothing afterwards", async () => {
    const f = makeFixture({ initialize: RESUME_ONLY });
    await f.chat.start();
    await f.chat.prompt("first turn");
    await f.chat.reconnect();
    assert.deepStrictEqual(f.mock.received.resume.map((p) => p.sessionId), ["s1"]);
    await f.chat.prompt("second turn");
    assert.strictEqual(f.chat.state().sessionId, "s1");
    assert.strictEqual(f.mock.received.sessionNew.length, 1);
    await f.chat.dispose();
  });
});
