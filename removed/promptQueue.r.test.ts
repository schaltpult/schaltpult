// Extracted from ./promptQueue.test.ts by scripts/extract-r-tests.mjs — R-bucket tests only.
// Review, then: node scripts/test-tiers.mjs archive --bucket R
// 17-01 Task 1 (QUEUE-01/04/05): the host-owned prompt queue in the chat
// aggregate — FIFO order, one-per-settle delivery (normal AND cancelled
// settle), waiting-never-flushes, hold-vs-fail-drop classification, reconnect
// survival, re-entrancy (deferred drain), creatingSession enqueue + the
// history seam. Harness analog: test/chatAggregate.test.ts makeFixture.


import assert from "node:assert";
import { type ClientConnection, type PromptResponse } from "@agentclientprotocol/sdk/unstable";
import { createChatAggregate } from "../src/chat/chatAggregate.js";
import type { ChatAggregate, OutEnvelope } from "../src/chat/chatTypes.js";
import type { AgentDefinition } from "../src/connection/spawnTypes.js";
import { isAuthRequired } from "../src/util/errors.js";
import { createMockAgent } from "./mocks/agent.js";
import { type QueuedPromptProjection } from "../src/chat/promptQueue.js";
import { TEST_CLIENT_VERSION } from "./support/testInitialize.js";
import type { AcpPeer } from "../src/protocol/peer.js";
import { fakeSpawned } from "./support/fakeSpawned.js";
import { connectMockAgent } from "./support/agentFixtures.js";

const agentDefinition: AgentDefinition = { command: "mock", args: [] };

type Fixture = {
  chat: ChatAggregate;
  spawned: ReturnType<typeof fakeSpawned>;
  mock: ReturnType<typeof createMockAgent>;
  envelopes: OutEnvelope[];
  queuedChanges: QueuedPromptProjection[];
  deliveries: Array<{ text: string; firstPrompt: boolean; sessionId: string }>;
  logs: string[];
};

function makeFixture(mock = createMockAgent()): Fixture {
  const envelopes: OutEnvelope[] = [];
  const queuedChanges: QueuedPromptProjection[] = [];
  const deliveries: Fixture["deliveries"] = [];
  const logs: string[] = [];
  const spawned = fakeSpawned();

  const deps = {
    spawnAgent: () => spawned,
    // Analog of chatAggregate.test.ts: the waiting case needs a live pending
    // agent request driving the turn to "waiting".
    createConnection: connectMockAgent(mock, "test"),
    initialize: (peer: AcpPeer) => peer.initialize(),
    isAuthIntent: isAuthRequired,
    log: (line: string) => logs.push(line),
    emit: (e: OutEnvelope) => envelopes.push(e),
    onStateChange: () => {},
    onQueuedChange: (p: QueuedPromptProjection) => queuedChanges.push(p),
    onQueuedDelivery: (d: { text: string; firstPrompt: boolean; sessionId: string }) => deliveries.push(d),
  };

  const chat = createChatAggregate({ agentDefinition, cwd: "/ws", chatId: "chat-1", deps });
  return { chat, spawned, mock, envelopes, queuedChanges, deliveries, logs };
}

function settle() {
  return new Promise((r) => setImmediate(r));
}
/** The deferred drain rides microtasks; a few macrotask rounds flush them all. */
async function flush(times = 6) {
  for (let i = 0; i < times; i++) await settle();
}

describe("promptQueue (aggregate)", () => {

  it("delivery-time echo only: no 'queued' row kind ever appears in the snapshot", async () => {
    const responses: Array<(r: PromptResponse) => void> = [];
    const mock = createMockAgent({
      prompt: () => new Promise<PromptResponse>((res) => { responses.push(res); }),
    });
    const f = makeFixture(mock);
    await f.chat.start();
    const first = f.chat.prompt("a");
    await settle();
    f.chat.enqueuePrompt("b", []);
    responses[0]({ stopReason: "end_turn" });
    await first;
    await flush();
    const kinds = new Set(f.chat.snapshot().items.map((i) => i.type));
    assert.ok(![...kinds].some((k) => k.includes("queued")), "no queued marker row kind");
    await f.chat.close();
  });
});
