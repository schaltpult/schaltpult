// Extracted from ./chatAggregate.test.ts by scripts/extract-r-tests.mjs — R-bucket tests only.
// Review, then: node scripts/test-tiers.mjs archive --bucket R
// CHAT-07: ChatAggregate composition — spawn → transport → initialize →
// chatId-routed updates with sessionId validation, pre-session/new buffering
// drained on id match, honest cancellation, full teardown.


import assert from "node:assert";
import { RequestError, type PromptRequest, type PromptResponse } from "@agentclientprotocol/sdk/unstable";
import { createChatAggregate } from "../src/chat/chatAggregate.js";
import type { ChatAggregate, OutEnvelope } from "../src/chat/chatTypes.js";
import type { AgentDefinition } from "../src/connection/spawnTypes.js";
import { isAuthRequired } from "../src/util/errors.js";
import { createMockAgent } from "./mocks/agent.js";
import { connectMockAgent } from "./support/agentFixtures.js";
import type { AcpPeer } from "../src/protocol/peer.js";
import { fakeSpawned } from "./support/fakeSpawned.js";

const agentDefinition: AgentDefinition = { command: "mock", args: [] };

type Fixture = {
  chat: ChatAggregate;
  deps: Parameters<typeof createChatAggregate>[0]["deps"];
  spawned: ReturnType<typeof fakeSpawned>;
  mock: ReturnType<typeof createMockAgent>;
  envelopes: OutEnvelope[];
  states: Array<{ lifecycle: string; turn: string }>;
  /** Every agent definition establish() actually handed to spawnAgent. */
  spawns: AgentDefinition[];
};

function makeFixture(
  mock = createMockAgent(),
  overrides: Partial<Pick<
    Parameters<typeof createChatAggregate>[0]["deps"],
    "resolveLaunchAgentDefinition" | "presentationPorts" | "createWatchdog" | "onTurnHealth" | "onHealthDismissal"
  >> = {},
): Fixture {
  const envelopes: OutEnvelope[] = [];
  const states: Array<{ lifecycle: string; turn: string }> = [];
  const spawned = fakeSpawned();
  const spawns: AgentDefinition[] = [];

  const deps = {
    ...overrides,
    spawnAgent: (launched: AgentDefinition) => {
      spawns.push(launched);
      return spawned;
    },
    createConnection: connectMockAgent(mock),
    initialize: (peer: AcpPeer) => peer.initialize(),
    isAuthIntent: isAuthRequired,
    log: () => {},
    emit: (e: OutEnvelope) => envelopes.push(e),
    onStateChange: (s: { lifecycle: { phase: string }; turn: { phase: string } }) =>
      states.push({ lifecycle: s.lifecycle.phase, turn: s.turn.phase }),
  };

  const chat = createChatAggregate({ agentDefinition, cwd: "/ws", chatId: "chat-1", deps });
  return { chat, deps, spawned, mock, envelopes, states, spawns };
}

function settle() {
  return new Promise((r) => setImmediate(r));
}

// 51-01 Task 2 (G-PARITY): the extracted settlement branch table is identical
// with and without an owner id — hold re-inserts silently, a generic failure
// drops exactly one item with one notice and the next item attempts.
describe("51-01 settleQueuedDelivery parity", () => {
  type Run = { notices: string[]; users: string[]; count: number; lastDelta: string | undefined; prompts: number };

  const observe = (f: ReturnType<typeof makeFixture>): Run => {
    const projection = f.chat.queuedProjection();
    return {
      notices: f.chat.snapshot().items
        .filter((item) => item.type === "notice")
        .map((item) => (item as { text: string }).text),
      users: f.chat.snapshot().items
        .filter((item) => item.type === "user")
        .map((item) => (item as { text: string }).text),
      count: projection.count,
      lastDelta: projection.lastDelta,
      prompts: f.mock.received.prompt.length,
    };
  };

  async function runHold(ownerId?: string): Promise<Run> {
    let call = 0;
    const responses: Array<(r: PromptResponse) => void> = [];
    const mock = createMockAgent({
      prompt: () => {
        call += 1;
        if (call === 1) return new Promise<PromptResponse>((res) => { responses.push(res); });
        // The SDK wraps a plain Error; a RequestError keeps the guard string
        // the hold classification uses (a raced guard, never a drop).
        if (call === 2) throw new RequestError(-32602, "a turn is already in progress");
        return { stopReason: "end_turn" };
      },
    });
    const f = makeFixture(mock);
    try {
      await f.chat.start();
      const turn = f.chat.prompt("turn");
      await settle();
      f.chat.enqueuePrompt("held-1", [], ownerId);
      f.chat.enqueuePrompt("held-2", [], ownerId);
      responses[0]({ stopReason: "end_turn" });
      await turn;
      await settle();
      await settle();
      await settle();
      return observe(f);
    } finally {
      await f.chat.close();
    }
  }

  async function runFail(ownerId?: string): Promise<Run> {
    let call = 0;
    const responses: Array<(r: PromptResponse) => void> = [];
    const mock = createMockAgent({
      prompt: () => {
        call += 1;
        if (call === 1) return new Promise<PromptResponse>((res) => { responses.push(res); });
        if (call === 2) throw new RequestError(-32602, "agent exploded");
        return { stopReason: "end_turn" };
      },
    });
    const f = makeFixture(mock);
    try {
      await f.chat.start();
      const turn = f.chat.prompt("turn");
      await settle();
      f.chat.enqueuePrompt("will-fail", [], ownerId);
      f.chat.enqueuePrompt("will-go", [], ownerId);
      responses[0]({ stopReason: "end_turn" });
      await turn;
      await settle();
      await settle();
      await settle();
      return observe(f);
    } finally {
      await f.chat.close();
    }
  }

  it("hold branch is identical with and without an owner id", async () => {
    const plain = await runHold();
    const owned = await runHold("owner-1");
    assert.deepStrictEqual(owned, plain);
    assert.deepStrictEqual(plain.notices, [], "held: never a failure row");
    assert.deepStrictEqual([...plain.users].sort(), ["held-1", "held-2", "turn"],
      "held: the item is re-inserted, so both queued items survive");
    assert.strictEqual(plain.count, 0);
  });

  it("generic failure branch: ownerless keeps the shipped notice, owner-carrying defers to the failed-work record", async () => {
    const plain = await runFail();
    const owned = await runFail("owner-1");
    assert.deepStrictEqual(plain, {
      notices: ["prompt failed: agent exploded"],
      users: ["turn", "will-go"],
      count: 0,
      lastDelta: "delivered",
      prompts: 3,
    }, "fail-drop: one notice, the next item attempted");
    // 51-03 (UI-SPEC §7.1): the owner-carrying attempt has one record — the
    // failed-work row — so no transcript notice and a `failed` settle delta.
    assert.deepStrictEqual(owned, {
      notices: [],
      users: ["turn", "will-go"],
      count: 0,
      lastDelta: "failed",
      prompts: 3,
    }, "owner-carrying fail-drop: no second report, the next item attempted");
  });
});
