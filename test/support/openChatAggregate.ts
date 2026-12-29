// Opens a chat aggregate over a fake peer for the chat-level suites: captures
// ChatHooks, tracks every opened aggregate for one afterEach dispose, and
// waits for the ready lifecycle on the tick budget instead of a fixed count.
import type { ChildProcess } from "node:child_process";
import { createChatAggregate } from "../../src/chat/chatAggregate.js";
import type { ChatAggregate, ChatAggregateDeps, ChatHooks } from "../../src/chat/chatTypes.js";
import type { InitializeResult, PeerCapabilities } from "../../src/connection/initializeTypes.js";
import type { AgentDefinition, SpawnedAgent } from "../../src/connection/spawnTypes.js";
import type { AcpPeer } from "../../src/protocol/peer.js";
import type { Log } from "../../src/util/log.js";
import { noopLog } from "../../src/util/log.js";
import { fakePeer } from "./fakePeer.js";
import { fakeSpawned } from "./fakeSpawned.js";
import { until } from "./ticks.js";

export type OpenChatAggregateOptions = {
  chatId?: string;
  cwd?: string;
  agentDefinition?: AgentDefinition;
  /** The default fake peer's capabilities. */
  capabilities?: Partial<PeerCapabilities>;
  /** Overrides for the default fake peer. */
  peerCalls?: Partial<AcpPeer>;
  /** An explicit peer; ignores `capabilities`/`peerCalls`. */
  peer?: AcpPeer;
  /** Replaces the initialize step; default `peer.initialize()`. */
  initialize?: (peer: AcpPeer) => Promise<InitializeResult> | InitializeResult;
  createConnection?: ChatAggregateDeps["createConnection"];
  spawnAgent?: () => SpawnedAgent;
  isAuthIntent?: (error: unknown) => boolean;
  isAuthRequired?: (error: unknown) => boolean;
  log?: Log;
  emit?: ChatAggregateDeps["emit"];
  onStateChange?: ChatAggregateDeps["onStateChange"];
  onSignInOffer?: () => void;
  onSignInOfferWithdrawn?: () => void;
  signInWithoutMethods?: boolean;
  now?: () => number;
  /** Start only, without waiting for the ready lifecycle. */
  waitReady?: boolean;
};

export type OpenChatAggregate = {
  chat: ChatAggregate;
  /** The hooks the aggregate passed to `createConnection`. */
  hooks: ChatHooks;
  peer: AcpPeer;
  dispose(): Promise<void>;
};

const opened: ChatAggregate[] = [];

/** Dispose every aggregate opened through `openChatAggregate`. */
export async function disposeOpenChatAggregates(): Promise<void> {
  while (opened.length > 0) await opened.pop()!.dispose();
}

export async function openChatAggregate(options: OpenChatAggregateOptions = {}): Promise<OpenChatAggregate> {
  let hooks!: ChatHooks;
  const peer = options.peer ?? fakePeer(1, options.peerCalls ?? {}, options.capabilities ?? {});
  const baseConnection = options.createConnection ?? (() => ({ peer, close: () => {} }));
  const chat = createChatAggregate({
    agentDefinition: options.agentDefinition ?? { command: "fake", protocol: "v1" },
    cwd: options.cwd ?? "/ws",
    chatId: options.chatId ?? "c1",
    deps: {
      spawnAgent: options.spawnAgent ?? (() => fakeSpawned()),
      createConnection: (child: ChildProcess, connectionHooks, identity, definition) => {
        hooks = connectionHooks;
        return baseConnection(child, connectionHooks, identity, definition);
      },
      initialize: async (target) => {
        const init = options.initialize ?? ((candidate: AcpPeer) => candidate.initialize());
        return await init(target);
      },
      isAuthIntent: options.isAuthIntent ?? (() => false),
      isAuthRequired: options.isAuthRequired ?? (() => false),
      log: options.log ?? noopLog,
      emit: options.emit ?? (() => {}),
      onStateChange: options.onStateChange ?? (() => {}),
      ...(options.onSignInOffer === undefined ? {} : { onSignInOffer: options.onSignInOffer }),
      ...(options.onSignInOfferWithdrawn === undefined ? {} : { onSignInOfferWithdrawn: options.onSignInOfferWithdrawn }),
      ...(options.signInWithoutMethods === undefined ? {} : { signInWithoutMethods: options.signInWithoutMethods }),
      ...(options.now === undefined ? {} : { now: options.now }),
    },
  });
  opened.push(chat);
  const dispose = async (): Promise<void> => {
    const index = opened.indexOf(chat);
    if (index >= 0) opened.splice(index, 1);
    await chat.dispose();
  };
  try {
    await chat.start();
    if (options.waitReady !== false) {
      await until(() => chat.state().lifecycle.phase === "ready", "chat ready");
    }
  } catch (error) {
    await dispose();
    throw error;
  }
  return { chat, hooks, peer, dispose };
}
