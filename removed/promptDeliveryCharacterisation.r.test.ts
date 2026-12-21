// Extracted from ./promptDeliveryCharacterisation.test.ts by scripts/extract-r-tests.mjs — R-bucket tests only.
// Review, then: node scripts/test-tiers.mjs archive --bucket R
// 8D2 (R-1) characterisation: the pre-move delivery-lifecycle branch arms that
// the existing aggregate/prompt/queue tests and the 8A golden never execute.
// Recorded against the UNCHANGED aggregate before the promptDelivery move; the
// assertions pin observable facts only (rejection text, wire frames, callbacks,
// logs), so the same file must stay green after the move.

import assert from "node:assert/strict";
import { RequestError } from "@agentclientprotocol/sdk/unstable";
import type { ChildProcess } from "node:child_process";
import { createChatAggregate } from "../src/chat/chatAggregate.js";
import type {
  ChatAggregate,
  ChatAggregateDeps,
  ChatConnection,
  ChatHooks,
  OutEnvelope,
} from "../src/chat/chatTypes.js";
import type { InitializeResult } from "../src/connection/initializeTypes.js";
import type { AcpPeer, NewSessionResult, PromptParams, PromptResult } from "../src/protocol/peer.js";
import type { PeerCapabilities } from "../src/connection/initializeTypes.js";
import type { ProtocolVersion } from "../src/domain/agentProtocol.js";
import type { QueuedPromptProjection } from "../src/chat/promptQueue.js";
import type { AgentDefinition } from "../src/connection/spawnTypes.js";
import { PromptTooLargeError } from "../src/attachments/promptBudget.js";
import { fakeSpawned } from "./support/fakeSpawned.js";
import { deferred, type Deferred } from "./support/deferred.js";

const settle = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));

async function until(ready: () => boolean, maxTicks = 200): Promise<void> {
  for (let i = 0; i < maxTicks && !ready(); i += 1) await settle();
  assert.ok(ready(), "condition not reached");
}

const CAPABILITIES: PeerCapabilities = {
  loadSession: true,
  prompt: true,
  mcp: true,
  session: true,
  sessionList: true,
  sessionResume: true,
  sessionClose: true,
  auth: false,
  providers: false,
  nes: false,
  promptImage: true,
  promptAudio: true,
  promptEmbeddedContext: true,
  sessionDelete: false,
  additionalDirectories: true,
  mcpStdio: true,
  mcpHttp: true,
  heldPromptCancel: false,
};

type FixtureOptions = {
  version?: ProtocolVersion;
  sessionId?: string;
  maxPromptFrameBytes?: number;
  onQueuedChange?(projection: QueuedPromptProjection): void;
  onQueuedDelivery?(delivery: { text: string; firstPrompt: boolean; sessionId: string }): void;
};

type Fixture = {
  chat: ChatAggregate;
  prompts: Array<PromptParams & { deferred: Deferred<PromptResult> }>;
  spawned: ReturnType<typeof fakeSpawned>;
  queued: QueuedPromptProjection[];
  logs: string[];
  dropped: string[];
  settled: Array<{ actionId: string; outcome: string }>;
  states: string[];
};

function makeFixture(options: FixtureOptions = {}): Fixture {
  const version = options.version ?? 1;
  const prompts: Fixture["prompts"] = [];
  const queued: QueuedPromptProjection[] = [];
  const logs: string[] = [];
  const dropped: string[] = [];
  const settled: Fixture["settled"] = [];
  const states: string[] = [];
  const spawned = fakeSpawned();
  const sessionId = options.sessionId ?? "s1";
  const peer: AcpPeer = {
    protocolVersion: version,
    signal: new AbortController().signal,
    closed: new Promise<void>(() => {}),
    initialize: async (): Promise<InitializeResult> => ({
      protocolVersion: version,
      agentInfo: { name: "fake", version: "1" },
      capabilities: CAPABILITIES,
      authMethods: [],
    }),
    newSession: async (): Promise<NewSessionResult> => ({ sessionId }),
    openSession: async () => ({}),
    listSessions: async () => ({ sessions: [] }),
    closeSession: async () => {},
    prompt: (params) => {
      const pending = deferred<PromptResult>();
      prompts.push({ ...params, deferred: pending });
      return pending.promise;
    },
    cancel: async () => {},
    setConfigOption: async () => ({}),
    authenticate: async () => {},
    close: () => {},
  };
  const definition: AgentDefinition = { command: "fake", protocol: version === 2 ? "v2" : "v1" };
  const deps: ChatAggregateDeps = {
    spawnAgent: () => spawned,
    createConnection: (_child: ChildProcess, _hooks: ChatHooks): ChatConnection => ({ peer, close: () => {} }),
    initialize: (connectionPeer) => connectionPeer.initialize(),
    isAuthIntent: () => false,
    log: (line) => logs.push(line),
    emit: (_envelope: OutEnvelope) => {},
    onStateChange: (state) => states.push(state.lifecycle.phase),
    ...(options.maxPromptFrameBytes !== undefined ? { maxPromptFrameBytes: options.maxPromptFrameBytes } : {}),
    onQueuedChange: (projection) => { queued.push(projection); options.onQueuedChange?.(projection); },
    ...(options.onQueuedDelivery !== undefined ? { onQueuedDelivery: options.onQueuedDelivery } : {}),
    onQueuedItemDropped: (actionId) => dropped.push(actionId),
    onQueuedDeliverySettled: (settlement) => settled.push({ actionId: settlement.actionId, outcome: settlement.outcome }),
  };
  const chat = createChatAggregate({ agentDefinition: definition, cwd: "/ws", chatId: "delivery-char", deps });
  return { chat, prompts, spawned, queued, logs, dropped, settled, states };
}

const v1Response = (): PromptResult => ({ accepted: {}, completion: "response", stopReason: "end_turn" });

describe("prompt delivery lifecycle characterisation (8D2)", () => {
  const open: ChatAggregate[] = [];
  const make = (options?: FixtureOptions): Fixture => {
    const fixture = makeFixture(options);
    open.push(fixture.chat);
    return fixture;
  };
  afterEach(async () => {
    while (open.length > 0) await open.pop()!.dispose();
  });

  it("refuses a prompt while the lifecycle is crashed", async () => {
    const f = make();
    await f.chat.start();
    f.spawned.emitCrash({ code: 1, signal: null, stderr: "boom" });
    await until(() => f.states.includes("crashed"));
    await assert.rejects(f.chat.prompt("never"), /chat is not ready/);
    assert.equal(f.prompts.length, 0);
  });

  it("refuses a prompt while the connection is still connecting", async () => {
    const f = make();
    const started = f.chat.start();
    await assert.rejects(f.chat.prompt("never"), /chat is not ready/);
    await started;
    assert.equal(f.prompts.length, 0);
    assert.equal(f.chat.state().lifecycle.phase, "ready");
  });

  it("re-measures the agent-minted session id and rejects an oversized exact frame", async () => {
    const f = make({ sessionId: "s".repeat(1_000), maxPromptFrameBytes: 600 });
    await f.chat.start();
    await assert.rejects(f.chat.prompt("hello"), PromptTooLargeError);
    assert.equal(f.prompts.length, 0, "no session/prompt frame is written");
  });

  it("settles a v1 owner-carrying prompt cancelled after the request as sent", async () => {
    const f = make({ version: 1 });
    await f.chat.start();
    f.chat.enqueuePrompt("queued", undefined, "act-1");
    await until(() => f.prompts.length === 1);
    f.prompts[0]!.deferred.reject(new RequestError(-32800, "cancelled"));
    await until(() => f.settled.length === 1);
    assert.deepEqual(f.settled, [{ actionId: "act-1", outcome: "sent" }]);
  });

  it("logs a throwing delivered callback without reclassifying the prompt", async () => {
    let f!: Fixture;
    f = make({ version: 1, onQueuedDelivery: () => { throw new Error("callback-boom"); } });
    await f.chat.start();
    f.chat.enqueuePrompt("delivered");
    await until(() => f.prompts.length === 1);
    f.prompts[0]!.deferred.resolve(v1Response());
    await until(() => f.logs.some((line) => line.includes("queued delivery callback failed")));
    assert.ok(
      f.logs.some((line) => line.includes("queued delivery callback failed: callback-boom")),
      "the callback failure is logged and the delivery still settles",
    );
    await until(() => f.queued.some((projection) => projection.count === 0 && projection.lastDelta === "delivered"));
  });

  it("logs a throwing change seam on the delivered marker push", async () => {
    let delivered = false;
    let threw = false;
    let f!: Fixture;
    f = make({
      version: 2,
      onQueuedChange: (projection) => {
        if (delivered && !threw && projection.items.every((item) => item.state === undefined)) {
          threw = true;
          throw new Error("marker-boom");
        }
      },
    });
    await f.chat.start();
    f.chat.enqueuePrompt("marked");
    await until(() => f.prompts.length === 1);
    delivered = true;
    f.prompts[0]!.deferred.resolve({ accepted: { messageId: "m1" }, completion: "state" });
    await until(() => f.logs.some((line) => line.includes("queued delivery marker push failed")));
    assert.ok(f.logs.some((line) => line.includes("queued delivery marker push failed: marker-boom")));
  });
});
