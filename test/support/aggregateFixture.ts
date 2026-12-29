// Shared chat-aggregate fixture for the queue/prompt/reading suites: spawns a
// fake process, wires either a mock agent connection or a fake peer, and
// captures envelopes, states, queued projections and deliveries.
import { createChatAggregate } from "../../src/chat/chatAggregate.js";
import type {
  ChatAggregate,
  ChatAggregateDeps,
  ChatConnection,
  ChatHooks,
  ChatPublishedState,
  OutEnvelope,
} from "../../src/chat/chatTypes.js";
import type { QueuedPromptProjection } from "../../src/chat/promptQueue.js";
import type { AgentDefinition } from "../../src/connection/spawnTypes.js";
import type { ProtocolVersion } from "../../src/domain/agentProtocol.js";
import type { AcpPeer } from "../../src/protocol/peer.js";
import { noopLog, type Log } from "../../src/util/log.js";
import type { MockAgent } from "../mocks/agent.js";
import { connectMockAgent, type MockConnectionOptions } from "./agentFixtures.js";
import { fakePeer, promptRecorder, type PromptRecorder } from "./fakePeer.js";
import { fakeSpawned } from "./fakeSpawned.js";
import { settleTicks } from "./ticks.js";
import { deliverV1 } from "./v1Updates.js";

export type AggregateFixtureOptions = {
  version?: ProtocolVersion;
  chatId?: string;
  cwd?: string;
  agentDefinition?: AgentDefinition;
  /** Connect through the shared mock agent (production request handlers). */
  mock?: MockAgent;
  connectionLabel?: string;
  connectionOptions?: MockConnectionOptions;
  /** Explicit peer for the no-mock path; default a prompt-recording fakePeer. */
  peer?: AcpPeer;
  spawned?: ReturnType<typeof fakeSpawned>;
  log?: Log;
  now?: () => number;
  isAuthIntent?: (error: unknown) => boolean;
  isAuthRequired?: (error: unknown) => boolean;
  onQueuedChange?: (projection: QueuedPromptProjection) => void;
  onEnvelope?: (envelope: OutEnvelope) => void;
  onStateChange?: (state: ChatPublishedState) => void;
  extraDeps?: Partial<ChatAggregateDeps>;
};

export type AggregateFixture = {
  chat: ChatAggregate;
  spawned: ReturnType<typeof fakeSpawned>;
  mock?: MockAgent;
  /** Deferred prompts recorded by the default fake peer (empty for a mock agent). */
  prompts: PromptRecorder["prompts"];
  envelopes: OutEnvelope[];
  queuedChanges: QueuedPromptProjection[];
  deliveries: Array<{ text: string; firstPrompt: boolean; sessionId: string }>;
  states: ChatPublishedState[];
  hooks(): ChatHooks;
  /** Deliver a v1 session/update through the captured hooks. */
  update(params: unknown): void;
  /** Flush a few turns (default 6). */
  flush(turns?: number): Promise<void>;
};

export function aggregateFixture(options: AggregateFixtureOptions = {}): AggregateFixture {
  const version = options.version ?? 1;
  const spawned = options.spawned ?? fakeSpawned();
  const recorder = promptRecorder();
  const peer = options.mock === undefined
    ? options.peer ?? fakePeer(version, recorder.peerOverrides)
    : undefined;
  const baseConnection = options.mock === undefined
    ? undefined
    : connectMockAgent(options.mock, options.connectionLabel ?? "test", options.connectionOptions ?? {});
  const envelopes: OutEnvelope[] = [];
  const states: ChatPublishedState[] = [];
  const queuedChanges: QueuedPromptProjection[] = [];
  const deliveries: Array<{ text: string; firstPrompt: boolean; sessionId: string }> = [];
  let hooks: ChatHooks | undefined;
  const deps: ChatAggregateDeps = {
    spawnAgent: () => spawned,
    createConnection: (child, connectionHooks, identity, definition): ChatConnection => {
      hooks = connectionHooks;
      if (baseConnection !== undefined) return baseConnection(child, connectionHooks);
      return { peer: peer!, close: () => {} };
    },
    initialize: (connectionPeer) => connectionPeer.initialize(),
    isAuthIntent: options.isAuthIntent ?? (() => false),
    isAuthRequired: options.isAuthRequired ?? (() => false),
    log: options.log ?? noopLog,
    emit: (envelope) => {
      envelopes.push(envelope);
      options.onEnvelope?.(envelope);
    },
    onStateChange: (state) => {
      states.push(state);
      options.onStateChange?.(state);
    },
    onQueuedChange: (projection) => {
      queuedChanges.push(projection);
      options.onQueuedChange?.(projection);
    },
    onQueuedDelivery: (delivery) => deliveries.push(delivery),
    ...(options.now === undefined ? {} : { now: options.now }),
    ...(options.extraDeps ?? {}),
  };
  const chat = createChatAggregate({
    agentDefinition: options.agentDefinition ?? { command: "fake", protocol: version === 2 ? "v2" : "v1" },
    cwd: options.cwd ?? "/ws",
    chatId: options.chatId ?? "aggregate",
    deps,
  });
  const capturedHooks = (): ChatHooks => {
    if (hooks === undefined) throw new Error("aggregateFixture: no connection hooks yet");
    return hooks;
  };
  return {
    chat,
    spawned,
    ...(options.mock === undefined ? {} : { mock: options.mock }),
    prompts: recorder.prompts,
    envelopes,
    queuedChanges,
    deliveries,
    states,
    hooks: capturedHooks,
    update: (params) => deliverV1(capturedHooks(), params),
    flush: (turns = 6) => settleTicks(turns),
  };
}
