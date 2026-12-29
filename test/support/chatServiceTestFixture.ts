// Shared fixture for the ChatService application-boundary suites: a real chat
// service over in-memory SDK mock agents, with inert view seams and a recording
// log/history. The fixture owns teardown of every chat the service registered.

import assert from "node:assert";
import { deliverV1 } from "./v1Updates.js";
import { client, methods, type ClientConnection } from "@agentclientprotocol/sdk/unstable";
import type { ChildProcess } from "node:child_process";
import { createChatAggregate } from "../../src/chat/chatAggregate.js";
import type {
  ChatAggregate,
  ChatAggregateDeps,
  ChatConnection,
  ChatHooks,
} from "../../src/chat/chatTypes.js";
import { createChatRegistry } from "../../src/chat/chatRegistry.js";
import type { AgentDefinition } from "../../src/connection/spawnTypes.js";
import type { CatalogEntry } from "../../src/discovery/catalog.js";
import type { HistoryRecorder } from "../../src/chat/historyStore.js";
import type { AuthChatHandle } from "../../src/connection/authController.js";
import type { ChatService } from "../../src/application/chatService.js";
import {
  createMockAgent,
  DEFAULT_INITIALIZE_RESPONSE,
  type MockAgent,
  type MockAgentOverrides,
} from "../mocks/agent.js";
import type { InitializeResponse } from "@agentclientprotocol/sdk/unstable";
import { mockSpawnedAgent } from "./agentFixtures.js";
import { testV1Connection } from "./testInitialize.js";
import type { AcpPeer } from "../../src/protocol/peer.js";
import { noopLog } from "../../src/util/log.js";
import { isAuthRequired } from "../../src/util/errors.js";
import type { RecordingLog } from "./recordingLog.js";
import {
  mockChatServiceFixture,
  type MockChatServiceFixture,
  type MockChatServiceOptions,
} from "./chatServiceFixture.js";

export const SESSION_CAPS: InitializeResponse = {
  ...DEFAULT_INITIALIZE_RESPONSE,
  agentCapabilities: { loadSession: true, sessionCapabilities: { list: {}, resume: {} } },
};

export const ENTRY: CatalogEntry = {
  name: "demo-agent",
  agentDefinition: { command: "mock" },
};

export type Fixture = {
  service: ChatService;
  history: HistoryRecorder & {
    calls: { kind: string; agentName: string; cwd: string; sessionId: string; extra?: string }[];
  };
  registry: ReturnType<typeof createChatRegistry>;
  makeChat: (overrides?: MockAgentOverrides) => ChatAggregate;
  chatRegistered: string[];
  loadOverlay: { chatId: string; up: boolean; label?: string }[];
  /** Every agent definition handed to a service-built aggregate's spawnAgent. */
  spawns: AgentDefinition[];
  /** Auth handles captured from onRpcError (the guarded reconnect seam). */
  authHandles: AuthChatHandle[];
  /** Every mock agent the service connected to, in spawn order. */
  mocks: MockAgent[];
  log: RecordingLog;
};

const liveFixtures: MockChatServiceFixture[] = [];

export function serviceFixture(opts?: Omit<MockChatServiceOptions, "initializeCaps">): Fixture {
  const isAuthIntent = opts?.isAuthIntent ?? (() => false);
  const makeChat = (overrides: MockAgentOverrides = {}): ChatAggregate => {
    const mock = createMockAgent({ initialize: SESSION_CAPS, ...overrides });
    const deps: ChatAggregateDeps = {
      spawnAgent: () => mockSpawnedAgent(),
      createConnection: (_child: ChildProcess, hooks: ChatHooks): ChatConnection => {
        const app = client({ name: "chat-service-test" }).onNotification(
          methods.client.session.update,
          (ctx) => deliverV1(hooks, ctx.params),
        );
        const conn: ClientConnection = app.connect(mock.app);
        return testV1Connection(conn);
      },
      initialize: (peer: AcpPeer) => peer.initialize(),
      isAuthIntent,
      isAuthRequired,
      log: noopLog,
      emit: () => {},
      onStateChange: () => {},
    };
    return createChatAggregate({ agentDefinition: { command: "mock", args: [] }, cwd: "/w", chatId: "unit", deps });
  };
  const fixture = mockChatServiceFixture({
    ...opts,
    catalog: opts?.catalog ?? (() => [ENTRY]),
    initializeCaps: SESSION_CAPS,
  });
  liveFixtures.push(fixture);
  return {
    service: fixture.service,
    history: fixture.history,
    registry: fixture.registry,
    makeChat,
    chatRegistered: fixture.chatRegistered,
    loadOverlay: fixture.loadOverlay,
    spawns: fixture.spawns,
    authHandles: fixture.authHandles,
    mocks: fixture.mocks,
    log: fixture.log,
  };
}


/** Closes every chat registered by a fixture created in the current test. */
export async function disposeServiceFixtures(): Promise<void> {
  const fixtures = liveFixtures.splice(0);
  for (const fixture of fixtures) await fixture.dispose();
}
