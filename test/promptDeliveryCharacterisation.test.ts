// 8D2 (R-1) characterisation: the pre-move delivery-lifecycle branch arms that
// the existing aggregate/prompt/queue tests and the 8A golden never execute.
// Recorded against the UNCHANGED aggregate before the promptDelivery move; the
// assertions pin observable facts only (rejection text, wire frames, callbacks,
// logs), so the same file must stay green after the move.

import assert from "node:assert/strict";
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
import { fakeSpawned } from "./support/fakeSpawned.js";
import { deferred, type Deferred } from "./support/deferred.js";
import { settle, until } from "./support/ticks.js";
import type { Log } from "../src/util/log.js";
const collectLog = (sink: (line: string) => void): Log => ({ error: sink, warn: sink, info: sink, debug: sink });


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
  sessionTitle: false,
  sessionFork: false,
  sessionOptions: false, authStatus: false, authLogout: false,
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
    forkSession: async () => "s1-fork",
    rewindSession: async () => {},
    setTitle: async (_sessionId, title) => title,
    prompt: (params) => {
      const pending = deferred<PromptResult>();
      prompts.push({ ...params, deferred: pending });
      return pending.promise;
    },
    cancel: async () => {},
    setConfigOption: async () => ({}),
    sessionOptions: async () => ({}),
    authenticate: async () => {},
    authStatus: async () => ({ state: "unknown" }),
    logout: async () => {},
    close: () => {},
  };
  const definition: AgentDefinition = { command: "fake", protocol: version === 2 ? "v2" : "v1" };
  const deps: ChatAggregateDeps = {
    spawnAgent: () => spawned,
    createConnection: (_child: ChildProcess, _hooks: ChatHooks): ChatConnection => ({ peer, close: () => {} }),
    initialize: (connectionPeer) => connectionPeer.initialize(),
    isAuthIntent: () => false,
    isAuthRequired: () => false,
    log: collectLog((line) => logs.push(line)),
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

  it("rejects an already-cancelled delivery before any frame or session exists", async () => {
    const f = make();
    await f.chat.start();
    const controller = new AbortController();
    controller.abort();
    await assert.rejects(
      f.chat.prompt("never", undefined, { signal: controller.signal }),
      /the message was cancelled before the agent received it/,
    );
    assert.equal(f.prompts.length, 0);
    assert.equal(f.chat.state().lifecycle.phase, "ready", "the guard rolls the operation slot back");
  });

  it("settles the in-flight head as a drop when the change seam disposes the chat", async () => {
    let disposed = false;
    let f!: Fixture;
    f = make({
      version: 1,
      onQueuedChange: (projection) => {
        if (disposed || projection.lastDelta !== "delivered") return;
        disposed = true;
        void f.chat.dispose();
      },
    });
    await f.chat.start();
    f.chat.enqueuePrompt("head", undefined, "act-h");
    await until(() => f.dropped.length === 1);
    assert.deepEqual(f.dropped, ["act-h"]);
    assert.equal(f.prompts.length, 0, "the disposed chat never reaches session/prompt");
  });
});
