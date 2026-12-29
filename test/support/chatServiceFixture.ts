import { createProjectFacts } from "../../src/application/projectFacts.js";
// A08 (06.2-21): shared fixture adapter — constructs the real chat service
// over a MUTABLE ports object. Every port re-reads the object at call time so
// fixtures can swap catalog/cwd/consent after construction (the pre-service
// panel read its deps lazily the same way).

import {
  createChatService,
  type ChatService,
  type ChatServiceDeps,
  type HostAggregateDeps,
  type AggregateViewSeams,
  type ChatServiceEvents,
} from "../../src/application/chatService.js";
import {
  client,
  methods,
  type InitializeResponse,
} from "@agentclientprotocol/sdk/unstable";
import { createChatRegistry, type ChatRegistry } from "../../src/chat/chatRegistry.js";
import type { ChatConnection, ChatHooks } from "../../src/chat/chatTypes.js";
import type { CatalogEntry } from "../../src/discovery/catalog.js";
import type { WorkingDirResult } from "../../src/util/workingDir.js";
import type { HistoryRecorder } from "../../src/chat/historyStore.js";
import type { Log } from "../../src/util/log.js";
import { isAuthRequired as authRequiredCode } from "../../src/util/errors.js";
import type { AgentDefinition } from "../../src/connection/spawnTypes.js";
import type { AuthChatHandle } from "../../src/connection/authController.js";
import {
  createMockAgent,
  type MockAgent,
  type MockAgentOverrides,
} from "../mocks/agent.js";
import { deliverV1 } from "./v1Updates.js";
import { testV1Connection } from "./testInitialize.js";
import { fakeSpawned } from "./fakeSpawned.js";
import { createRecordingLog, type RecordingLog } from "./recordingLog.js";

export type ServiceFixturePorts = {
  registry: ChatRegistry;
  catalog(): CatalogEntry[];
  consent: import("../../src/discovery/consent.js").ConsentStore;
  resolveCwd(): Promise<WorkingDirResult>;
  /** Fixtures return loosely-typed host-dep records; cast at the boundary. */
  createHostDeps(agentName: string): HostAggregateDeps;
  history?: HistoryRecorder;
  log: Log;
};

export function fixtureChatService(ports: ServiceFixturePorts): ChatService {
  return createChatService({
    registry: ports.registry,
    catalog: () => ports.catalog(),
    consent: ports.consent,
    resolveCwd: () => ports.resolveCwd(),
    createHostDeps: (agentName: string) => ports.createHostDeps(agentName),
    ...(ports.history !== undefined ? { history: ports.history } : {}),
    log: {
      error: (line) => ports.log.error(line),
      warn: (line) => ports.log.warn(line),
      info: (line) => ports.log.info(line),
      debug: (line) => ports.log.debug(line),
    },
  });
}

export function fixturePanelService(ports: ServiceFixturePorts) {
  const chatService = fixtureChatService(ports);
  return { chatService, facts: createProjectFacts(chatService, ports.registry) };
}

export type MockChatServiceOptions = {
  /** Mock agent overrides, or a per-spawn factory (0-based). */
  agentOverrides?: MockAgentOverrides | ((call: number) => MockAgentOverrides);
  /** The mock initialize answer; absent uses the mock agent's default. */
  initializeCaps?: InitializeResponse;
  consent?: boolean | (() => boolean);
  consentFlush?: () => Promise<void>;
  catalog?: () => CatalogEntry[];
  resolveCwd?: () => Promise<WorkingDirResult>;
  skipAttach?: boolean;
  /** 49-06: force a pre-request frame-budget failure. */
  maxPromptFrameBytes?: number;
  /** Auth-intent classifier for aggregates the service builds (default: none). */
  isAuthIntent?: (error: unknown) => boolean;
  /** Explicit auth-required code predicate (default: production -32000). */
  isAuthRequired?: (error: unknown) => boolean;
  /** View seams merged over the inert defaults. */
  view?: Partial<AggregateViewSeams>;
  /** Event seams merged over the recording defaults. */
  events?: Partial<ChatServiceEvents>;
  /** Extra service deps spread last (submission callbacks, ...). */
  deps?: Partial<ChatServiceDeps>;
};

export type HistoryCall = {
  kind: string;
  agentName: string;
  cwd: string;
  sessionId: string;
  extra?: string;
};

export type MockChatServiceFixture = {
  service: ChatService;
  registry: ChatRegistry;
  history: HistoryRecorder & { calls: HistoryCall[] };
  spawns: AgentDefinition[];
  mocks: MockAgent[];
  authHandles: AuthChatHandle[];
  chatRegistered: string[];
  loadOverlay: { chatId: string; up: boolean; label?: string }[];
  log: RecordingLog;
  /** Close every chat the service still has registered. */
  dispose(): Promise<void>;
};

/** Opens a chat service over in-memory SDK mock agents, with inert view seams
 *  and a recording log/history. */
export function mockChatServiceFixture(options: MockChatServiceOptions = {}): MockChatServiceFixture {
  const chatRegistered: string[] = [];
  const loadOverlay: { chatId: string; up: boolean; label?: string }[] = [];
  const spawns: AgentDefinition[] = [];
  const authHandles: AuthChatHandle[] = [];
  const mocks: MockAgent[] = [];
  const isAuthIntent = options.isAuthIntent ?? (() => false);
  const isAuthRequired = options.isAuthRequired ?? authRequiredCode;
  const consentAllowed = (): boolean =>
    (typeof options.consent === "function" ? options.consent() : options.consent ?? true);
  const calls: HistoryCall[] = [];
  const history: HistoryRecorder & { calls: HistoryCall[] } = {
    calls,
    onSessionNew: (agentName, cwd, sessionId, firstPrompt) =>
      calls.push({ kind: "new", agentName, cwd, sessionId, extra: firstPrompt }),
    onTitle: (agentName, cwd, sessionId, title) =>
      calls.push({ kind: "title", agentName, cwd, sessionId, extra: title }),
    onActivity: (agentName, cwd, sessionId) =>
      calls.push({ kind: "activity", agentName, cwd, sessionId }),
    forget: (agentName, cwd, sessionId) =>
      calls.push({ kind: "forget", agentName, cwd, sessionId }),
  };
  const registry = createChatRegistry();
  const log = createRecordingLog();
  let mockCall = 0;
  const service = createChatService({
    registry,
    catalog: options.catalog ?? (() => []),
    consent: {
      has: () => consentAllowed(),
      ...(options.consentFlush === undefined ? {} : { flush: options.consentFlush }),
    },
    auth: {
      notifyRpcError: (handle) => { authHandles.push(handle); },
      retire: () => {},
    },
    resolveCwd: options.resolveCwd ?? (async () => ({ dir: "/w" })),
    createHostDeps: () => ({
      spawnAgent: (launched: AgentDefinition) => {
        spawns.push(launched);
        return fakeSpawned();
      },
      createConnection: (_child: unknown, hooks: ChatHooks): ChatConnection => {
        const overrides = typeof options.agentOverrides === "function"
          ? options.agentOverrides(mockCall++)
          : options.agentOverrides ?? {};
        const mock = createMockAgent({
          ...(options.initializeCaps === undefined ? {} : { initialize: options.initializeCaps }),
          ...overrides,
        });
        mocks.push(mock);
        const app = client({ name: "chat-service-fixture" }).onNotification(
          methods.client.session.update,
          (ctx) => deliverV1(hooks, ctx.params),
        );
        return testV1Connection(app.connect(mock.app));
      },
      initialize: (peer) => peer.initialize(),
      isAuthIntent,
      isAuthRequired,
      log: log.log,
      ...(options.maxPromptFrameBytes === undefined
        ? {}
        : { maxPromptFrameBytes: options.maxPromptFrameBytes }),
    }),
    history,
    log: log.log,
    ...options.deps,
  });
  if (options.skipAttach !== true) {
    const view: AggregateViewSeams = {
      emit: () => {},
      onStateChange: () => {},
      onSessionInfo: () => {},
      onInteractionsChange: () => {},
      ...options.view,
    };
    service.attach({
      makeView: () => view,
      events: {
        chatRegistered: (chatId) => chatRegistered.push(chatId),
        loadOverlay: (chatId, up, label) => loadOverlay.push({ chatId, up, label }),
        ...options.events,
      },
    });
  }
  return {
    service,
    registry,
    history,
    spawns,
    mocks,
    authHandles,
    chatRegistered,
    loadOverlay,
    log,
    async dispose() {
      // Teardown is idempotent: a chat the test already closed is not a failure.
      const entries = [...registry.all()];
      await Promise.allSettled(entries.map((entry) => service.closeConversation(entry.chatId)));
    },
  };
}
