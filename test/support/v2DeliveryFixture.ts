// Shared fake-peer fixture for the v2 prompt-delivery, queue-steer and
// queue-teardown suites: a hand-built AcpPeer records each prompt call so the
// one-in-flight send order, queue projections and settlements stay observable.

import assert from "node:assert/strict";
import { deliverV1, promptTextOf } from "./v1Updates.js";
import { createChatAggregate } from "../../src/chat/chatAggregate.js";
import type {
  ChatAggregate,
  ChatAggregateDeps,
  ChatConnection,
  ChatHooks,
  OutEnvelope,
  PromptSendOptions,
} from "../../src/chat/chatTypes.js";
import type { NewSessionResult } from "../../src/protocol/peer.js";
import type { ProtocolVersion } from "../../src/domain/agentProtocol.js";
import type { PeerCapabilities } from "../../src/connection/initializeTypes.js";
import type { InitializeResult } from "../../src/connection/initializeTypes.js";
import type { AgentDefinition } from "../../src/connection/spawnTypes.js";
import type { QueuedPromptProjection } from "../../src/chat/promptQueue.js";
import type { TimelineItem } from "../../src/timeline/types.js";
import { fakeSpawned } from "./fakeSpawned.js";
import { BASE_CAPABILITIES, fakePeer, promptRecorder, type PromptRecorder } from "./fakePeer.js";
import { sinkLog } from "./recordingLog.js";

export type Fixture = {
  chat: ChatAggregate;
  prompts: PromptRecorder["prompts"];
  queued: QueuedPromptProjection[];
  envelopes: OutEnvelope[];
  logs: string[];
  restored: string[];
  dropped: string[];
  settled: Array<{ actionId: string; outcome: string }>;
  cancels: string[];
  update(params: unknown): void;
  rows(): TimelineItem[];
};

export function makeFixture(
  version: ProtocolVersion,
  capabilities: PeerCapabilities = BASE_CAPABILITIES,
  extraDeps: Partial<ChatAggregateDeps> = {},
): Fixture {
  const recorder = promptRecorder();
  const prompts = recorder.prompts;
  const queued: QueuedPromptProjection[] = [];
  const envelopes: OutEnvelope[] = [];
  const logs: string[] = [];
  const restored: string[] = [];
  const dropped: string[] = [];
  const settled: Fixture["settled"] = [];
  const cancels: string[] = [];
  let hooks!: ChatHooks;
  let initialized = false;
  const peer = fakePeer(version, {
    initialize: async (): Promise<InitializeResult> => ({
      protocolVersion: version,
      agentInfo: { name: "fake", version: "1" },
      capabilities,
      authMethods: [],
    }),
    newSession: async (): Promise<NewSessionResult> => {
      initialized = true;
      return { sessionId: "s1" };
    },
    prompt: recorder.peerOverrides.prompt,
    cancel: async (sessionId) => { cancels.push(sessionId); },
  }, capabilities);
  const definition: AgentDefinition = { command: "fake", protocol: version === 2 ? "v2" : "v1" };
  const chat = createChatAggregate({
    agentDefinition: definition,
    cwd: "/ws",
    chatId: "chat-drain",
    deps: {
      spawnAgent: () => fakeSpawned(),
      createConnection: (_child, chatHooks): ChatConnection => {
        hooks = chatHooks;
        return { peer, close: () => {} };
      },
      initialize: (connectionPeer) => connectionPeer.initialize(),
      isAuthIntent: () => false,
      isAuthRequired: () => false,
      log: sinkLog((line) => logs.push(line)),
      emit: (envelope) => envelopes.push(envelope),
      onStateChange: () => {},
      onQueuedChange: (projection) => queued.push(projection),
      onQueuedDeliveryFailure: (failure) => restored.push(failure.text),
      ...extraDeps,
    },
  });
  return {
    chat,
    prompts,
    queued,
    envelopes,
    logs,
    restored,
    dropped,
    settled,
    cancels,
    update: (params) => deliverV1(hooks, params),
    rows: () => {
      assert.ok(initialized, "the session exists before any update");
      return chat.snapshot().items;
    },
  };
}

export const users = (f: Fixture) => f.rows().filter((item) => item.type === "user") as Array<{ text: string }>;

export function startPrompt(f: Fixture, text: string, options?: PromptSendOptions) {
  return f.chat.prompt(text, undefined, options);
}

export const promptText = (call: Fixture["prompts"][number]): string => promptTextOf(call.prompt);

export function settleTurn(f: Fixture, stopReason: "end_turn" | "cancelled" = "end_turn"): void {
  f.update({
    sessionId: "s1",
    update: { kind: "foregroundState", state: "idle", stopReason },
  });
}
