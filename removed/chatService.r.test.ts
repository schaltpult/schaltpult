// Extracted from ./chatService.test.ts by scripts/extract-r-tests.mjs — R-bucket tests only.
// Review, then: node scripts/test-tiers.mjs archive --bucket R
// A08/R02 (06.2-21): the chat application service boundary. Start/open own
// operation state and the aggregate application effects WITHOUT a visible
// pane — presentation seams are inert no-ops here on purpose: an open must
// complete even when no presenter watches it. Real registry + real
// aggregates over in-memory SDK pairs (no real children — nothing can hold
// the mocha exit open).

import assert from "node:assert";
import {
  client,
  methods,
  RequestError,
  type ClientConnection,
} from "@agentclientprotocol/sdk/unstable";
import type { ChildProcess } from "node:child_process";
import { createChatAggregate } from "../src/chat/chatAggregate.js";
import type { ChatAggregate, ChatAggregateDeps, ChatConnection, ChatHooks } from "../src/chat/chatTypes.js";
import { createChatRegistry } from "../src/chat/chatRegistry.js";
import type { AgentDefinition, SpawnedAgent } from "../src/connection/spawnTypes.js";
import type { CatalogEntry } from "../src/discovery/catalog.js";
import type { HistoryRecorder } from "../src/chat/historyStore.js";
import type { AuthChatHandle } from "../src/connection/authController.js";
import { createChatService, type ChatService } from "../src/application/chatService.js";
import {
  createMockAgent,
  DEFAULT_INITIALIZE_RESPONSE,
  type MockAgent,
  type MockAgentOverrides,
} from "./mocks/agent.js";
import type { InitializeResponse } from "@agentclientprotocol/sdk/unstable";
import { mockSpawnedAgent } from "./support/agentFixtures.js";
import { TEST_CLIENT_VERSION, testV1Connection } from "./support/testInitialize.js";
import type { AcpPeer } from "../src/protocol/peer.js";

const SESSION_CAPS: InitializeResponse = {
  ...DEFAULT_INITIALIZE_RESPONSE,
  agentCapabilities: { loadSession: true, sessionCapabilities: { list: {}, resume: {} } },
};

const ENTRY: CatalogEntry = {
  name: "nobs",
  agentDefinition: { command: "mock" },
} as unknown as CatalogEntry;

type Fixture = {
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
};

function serviceFixture(opts?: {
  agentOverrides?: MockAgentOverrides;
  consent?: boolean | (() => boolean);
  consentFlush?: () => Promise<void>;
  catalog?: () => CatalogEntry[];
  resolveCwd?: () => Promise<{ dir: string } | { aborted: true }>;
  skipAttach?: boolean;
  /** 49-06: force a pre-request frame-budget failure. */
  maxPromptFrameBytes?: number;
}): Fixture {
  const chatRegistered: string[] = [];
  const spawns: AgentDefinition[] = [];
  const authHandles: AuthChatHandle[] = [];
  const mocks: MockAgent[] = [];
  const consentAllowed = (): boolean => (typeof opts?.consent === "function" ? opts.consent() : opts?.consent ?? true);
  const loadOverlay: { chatId: string; up: boolean; label?: string }[] = [];
  const historyCalls: Fixture["history"]["calls"] = [];
  const history: Fixture["history"] = {
    calls: historyCalls,
    onSessionNew: (agentName, cwd, sessionId, firstPrompt) =>
      historyCalls.push({ kind: "new", agentName, cwd, sessionId, extra: firstPrompt }),
    onTitle: (agentName, cwd, sessionId, title) =>
      historyCalls.push({ kind: "title", agentName, cwd, sessionId, extra: title }),
    onActivity: (agentName, cwd, sessionId) =>
      historyCalls.push({ kind: "activity", agentName, cwd, sessionId }),
    forget: (agentName, cwd, sessionId) =>
      historyCalls.push({ kind: "forget", agentName, cwd, sessionId }),
  };
  const registry = createChatRegistry();
  const makeChat = (overrides: MockAgentOverrides = {}): ChatAggregate => {
    const mock = createMockAgent({ initialize: SESSION_CAPS, ...overrides });
    const deps: ChatAggregateDeps = {
      spawnAgent: () => mockSpawnedAgent(),
      createConnection: (_child: ChildProcess, hooks: ChatHooks): ChatConnection => {
        const app = client({ name: "chat-service-test" }).onNotification(
          methods.client.session.update,
          (ctx) => hooks.onUpdate(ctx.params),
        );
        const conn: ClientConnection = app.connect(mock.app);
        return testV1Connection(conn);
      },
      initialize: (peer: AcpPeer) => peer.initialize(),
      isAuthIntent: () => false,
      log: () => {},
      emit: () => {},
      onStateChange: () => {},
    };
    return createChatAggregate({ agentDefinition: { command: "mock", args: [] }, cwd: "/w", chatId: "unit", deps });
  };
  const service = createChatService({
    registry,
    catalog: opts?.catalog ?? (() => [ENTRY]),
    consent: {
      has: () => consentAllowed(),
      ...(opts?.consentFlush !== undefined ? { flush: opts.consentFlush } : {}),
    },
    auth: {
      notifyRpcError: (handle) => { authHandles.push(handle); },
      retire: () => {},
    },
    resolveCwd:
      opts?.resolveCwd ??
      (async () => ({ dir: "/w" })),
    createHostDeps: () =>
      ({
        spawnAgent: (launched: AgentDefinition) => {
          spawns.push(launched);
          return {
          child: {} as ChildProcess,
          mechanism: "posix" as const,
          exited: new Promise<never>(() => {}),
          kill: async () => {},
          // Required force signature ahead of the public contract (28-05).
          forceKill() {},
          onStderrLine: () => {},
          onCrash: () => {},
          } satisfies SpawnedAgent & { forceKill(): void };
        },
        createConnection: (_c: unknown, hooks: ChatHooks): ChatConnection => {
          const mock = createMockAgent({ initialize: SESSION_CAPS, ...(opts?.agentOverrides ?? {}) });
          mocks.push(mock);
          const app = client({ name: "chat-service-test" }).onNotification(
            methods.client.session.update,
            (ctx) => hooks.onUpdate(ctx.params),
          );
          const conn: ClientConnection = app.connect(mock.app);
          return testV1Connection(conn);
        },
        initialize: (peer: AcpPeer) => peer.initialize(),
        isAuthIntent: () => false,
        log: () => {},
        ...(opts?.maxPromptFrameBytes !== undefined
          ? { maxPromptFrameBytes: opts.maxPromptFrameBytes }
          : {}),
      }) as unknown as ReturnType<() => never>,
    history,
    log: () => {},
  });
  // Presentation seams are inert: an application open must complete with a
  // disposed/absent presenter (A08 — pane lifetime is not chat lifetime).
  if (!opts?.skipAttach) {
    service.attach({
      makeView: () => ({ emit: () => {}, onStateChange: () => {}, onSessionInfo: () => {}, onInteractionsChange: () => {} }),
      events: {
        chatRegistered: (chatId) => chatRegistered.push(chatId),
        loadOverlay: (chatId, up, label) => loadOverlay.push({ chatId, up, label }),
      },
    });
  }
  return { service, history, registry, makeChat, chatRegistered, loadOverlay, spawns, authHandles, mocks };
}

describe("chatService (06.2-21, A08/R02)", () => {

  // 49-06 (D-14, SEND-03): the prompt path distinguishes pre-request failures
  // (definite no execution) from a transport close after the RPC was issued
  // (bytes may have reached the agent). Nothing is inferred from silence,
  // a timeout or message text.
  describe("submission uncertainty (49-06)", () => {
    const identity = (chatId: string) => ({
      runtimeId: "runtime-1",
      projectId: "project-1",
      chatId,
      tabId: "tab-1",
    });

    it("an identical-text action with a new id is a distinct submission with exactly one request", async () => {
      let promptCalls = 0;
      const f = serviceFixture({
        agentOverrides: {
          prompt: async () => {
            promptCalls += 1;
            throw new RequestError(-32602, "agent refused the prompt");
          },
        },
      });
      const started = await f.service.startConversation(ENTRY);
      assert.strictEqual(started.status, "started");
      if (started.status !== "started") return;
      const base = {
        chatId: started.chatId,
        text: "same text",
        draftRevision: 1,
        identity: identity(started.chatId),
      };
      const first = await f.service.acceptSubmission({ ...base, actionId: "act-1" });
      assert.strictEqual(first.status, "failed");
      assert.strictEqual(promptCalls, 1);
      const second = await f.service.acceptSubmission({ ...base, actionId: "act-2" });
      assert.strictEqual(second.status, "failed");
      assert.strictEqual(promptCalls, 2, "a new id is a new action, exactly one request");
    });
  });
});
