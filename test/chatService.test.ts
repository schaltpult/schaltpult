// A08/R02 (06.2-21): the chat application service boundary. Start/open own
// operation state and the aggregate application effects WITHOUT a visible
// pane — presentation seams are inert no-ops here on purpose: an open must
// complete even when no presenter watches it. Real registry + real
// aggregates over in-memory SDK pairs (no real children — nothing can hold
// the mocha exit open).

import assert from "node:assert";
import { deliverV1 } from "./support/v1Updates.js";
import {
  client,
  methods,
  RequestError,
  type ClientConnection,
} from "@agentclientprotocol/sdk/unstable";
import type { ChildProcess } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createChatAggregate } from "../src/chat/chatAggregate.js";
import type {
  ChatAggregate,
  ChatAggregateDeps,
  ChatConnection,
  ChatHooks,
  OutEnvelope,
} from "../src/chat/chatTypes.js";
import { createChatRegistry } from "../src/chat/chatRegistry.js";
import type { AgentDefinition, SpawnedAgent } from "../src/connection/spawnTypes.js";
import type { CatalogEntry } from "../src/discovery/catalog.js";
import type { HistoryRecorder } from "../src/chat/historyStore.js";
import type { AuthChatHandle } from "../src/connection/authController.js";
import {
  createChatService,
  ReconnectRefusedError,
  type ChatService,
  type OpenSessionOutcome,
  type StartOutcome,
} from "../src/application/chatService.js";
import {
  createMockAgent,
  DEFAULT_INITIALIZE_RESPONSE,
  type MockAgent,
  type MockAgentOverrides,
} from "./mocks/agent.js";
import type { InitializeResponse } from "@agentclientprotocol/sdk/unstable";
import { settle } from "./support/serverWaits.js";
import { mockSpawnedAgent } from "./support/agentFixtures.js";
import { createConfigurationStore } from "../src/server/configurationStore.js";
import { createAgentDefinitionResolver } from "../src/server/agentDefinitions.js";
import { TEST_CLIENT_VERSION, testV1Connection } from "./support/testInitialize.js";
import type { AcpPeer } from "../src/protocol/peer.js";
import { noopLog } from "../src/util/log.js";
import { isAuthRequired } from "../src/util/errors.js";
import { createRecordingLog, type RecordingLog } from "./support/recordingLog.js";

const SESSION_CAPS: InitializeResponse = {
  ...DEFAULT_INITIALIZE_RESPONSE,
  agentCapabilities: { loadSession: true, sessionCapabilities: { list: {}, resume: {} } },
};

const ENTRY: CatalogEntry = {
  name: "demo-agent",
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
  log: RecordingLog;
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
  /** Auth-intent classifier for aggregates the service builds (default: none). */
  isAuthIntent?: (error: unknown) => boolean;
}): Fixture {
  const chatRegistered: string[] = [];
  const spawns: AgentDefinition[] = [];
  const authHandles: AuthChatHandle[] = [];
  const mocks: MockAgent[] = [];
  const isAuthIntent = opts?.isAuthIntent ?? (() => false);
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
  const log = createRecordingLog();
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
      log: log.log,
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
            (ctx) => deliverV1(hooks, ctx.params),
          );
          const conn: ClientConnection = app.connect(mock.app);
          return testV1Connection(conn);
        },
        initialize: (peer: AcpPeer) => peer.initialize(),
        isAuthIntent,
        isAuthRequired,
        log: log.log,
        ...(opts?.maxPromptFrameBytes !== undefined
          ? { maxPromptFrameBytes: opts.maxPromptFrameBytes }
          : {}),
      }) as unknown as ReturnType<() => never>,
    history,
    log: log.log,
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
  return { service, history, registry, makeChat, chatRegistered, loadOverlay, spawns, authHandles, mocks, log };
}

describe("chatService (06.2-21, A08/R02)", () => {
  describe("openSession", () => {
    it("A08: two concurrent opens of one session triple spawn exactly one chat", async () => {
      const f = serviceFixture();
      const first = f.service.openSession({ agentName: "demo-agent", cwd: "/w", sessionId: "s1", via: "load" });
      const second = f.service.openSession({ agentName: "demo-agent", cwd: "/w", sessionId: "s1", via: "load" });
      const [a, b] = await Promise.all([first, second]);
      assert.strictEqual(a.status, "opened");
      assert.strictEqual(b.status, "opened");
      assert.ok("chatId" in a && "chatId" in b && a.chatId === b.chatId, "one triple, one chat");
      assert.strictEqual(f.registry.all().length, 1);
      assert.strictEqual(f.chatRegistered.length, 1);
    });

    it("A08: a live session open is a zero-RPC focus outcome, never a second chat", async () => {
      const f = serviceFixture();
      const opened = await f.service.openSession({ agentName: "demo-agent", cwd: "/w", sessionId: "s1", via: "load" });
      assert.strictEqual(opened.status, "opened");
      const before = f.registry.all().length;
      const again: OpenSessionOutcome = await f.service.openSession({
        agentName: "demo-agent", cwd: "/w", sessionId: "s1", via: "load",
      });
      assert.strictEqual(again.status, "focused");
      assert.ok("chatId" in again && again.chatId === (opened as { chatId: string }).chatId);
      assert.strictEqual(f.registry.all().length, before);
    });

    it("a failed reopen logs one aggregate error line and the caller stays at debug", async () => {
      const f = serviceFixture({
        agentOverrides: {
          loadSession: () => { throw new RequestError(-32001, "load boom"); },
        },
      });
      const outcome = await f.service.openSession({ agentName: "demo-agent", cwd: "/w", sessionId: "s1", via: "load" });
      assert.strictEqual(outcome.status, "kept");
      assert.ok(outcome.status === "kept" && outcome.reason === "established");
      const errors = f.log.entries.filter((entry) => entry.level === "error");
      assert.strictEqual(errors.length, 1, JSON.stringify(f.log.entries));
      assert.match(errors[0]!.line, /session\/load failed.*load boom/);
      const reopened = f.log.entries.filter((entry) => entry.line.includes("chatService: session reopen failed"));
      assert.deepStrictEqual(reopened.map((entry) => entry.level), ["debug"]);
    });

    it("an auth-required reopen logs no error line from the service", async () => {
      const f = serviceFixture({
        isAuthIntent: isAuthRequired,
        agentOverrides: {
          auth: {
            methods: [{ id: "m1", name: "One" }],
            gated: ["session/load"],
            gateClearsOn: "initialize",
          },
        },
      });
      const outcome = await f.service.openSession({ agentName: "demo-agent", cwd: "/w", sessionId: "s1", via: "load" });
      assert.strictEqual(outcome.status, "kept");
      assert.strictEqual(
        f.log.entries.some((entry) => entry.level === "error"),
        false,
        JSON.stringify(f.log.entries),
      );
      const reopened = f.log.entries.filter((entry) => entry.line.includes("chatService: session reopen failed"));
      assert.deepStrictEqual(reopened.map((entry) => entry.level), ["debug"]);
    });

    it("A08: an open completes with inert presentation seams — pane disposal does not cancel application intent", async () => {
      const f = serviceFixture();
      const outcome = await f.service.openSession({ agentName: "demo-agent", cwd: "/w", sessionId: "s1", via: "resume" });
      assert.strictEqual(outcome.status, "opened");
      assert.deepStrictEqual(
        f.loadOverlay.filter((o) => o.up).length >= 1 && f.loadOverlay.some((o) => !o.up),
        true,
        "overlay transitions were reported to whoever listens",
      );
    });

    it("A08: via:none is visibly unsupported; an unknown agent is unknown; consent gates before spawn", async () => {
      const f = serviceFixture();
      const unsupported = await f.service.openSession({ agentName: "demo-agent", cwd: "/w", sessionId: "s1", via: "none" });
      assert.strictEqual(unsupported.status, "unsupported");
      const gated = serviceFixture({ consent: false });
      const consent = await gated.service.openSession({ agentName: "demo-agent", cwd: "/w", sessionId: "s1", via: "load" });
      assert.strictEqual(consent.status, "consent-required");
      assert.strictEqual(gated.registry.all().length, 0, "no chat spawned before consent");
    });

    it("A08: session-gone pruning fires on the exact (agent, cwd, session) triple", async () => {
      const f = serviceFixture();
      const deps = f.service.aggregateDeps("c-gone", "demo-agent", "/w");
      deps.onSessionGone?.("s-gone");
      assert.deepStrictEqual(
        f.history.calls.filter((c) => c.kind === "forget"),
        [{ kind: "forget", agentName: "demo-agent", cwd: "/w", sessionId: "s-gone" }],
      );
    });

    it("57-07: the opening caller's hooks run in order and a throwing hook never changes the outcome", async () => {
      const f = serviceFixture();
      const order: string[] = [];
      const outcome = await f.service.openSession({
        agentName: "demo-agent",
        cwd: "/w",
        sessionId: "s-hooks",
        via: "load",
        onRegistered: (chatId) => order.push(`registered:${chatId}`),
        onOverlay: (chatId, up) => order.push(up ? `overlay-up:${chatId}` : "overlay-down"),
      });
      assert.strictEqual(outcome.status, "opened");
      assert.ok("chatId" in outcome);
      const chatId = (outcome as { chatId: string }).chatId;
      assert.deepStrictEqual(order, [`registered:${chatId}`, `overlay-up:${chatId}`, "overlay-down"]);
      // The project-wide events keep their shipped order beside the hooks.
      assert.deepStrictEqual(f.chatRegistered, [chatId]);
      assert.deepStrictEqual(f.loadOverlay.map(o => o.up), [true, false]);

      const throwing = serviceFixture();
      const failed = await throwing.service.openSession({
        agentName: "demo-agent",
        cwd: "/w",
        sessionId: "s-hooks-throw",
        via: "load",
        onRegistered: () => {
          throw new Error("hook exploded");
        },
        onOverlay: () => {
          throw new Error("hook exploded");
        },
      });
      assert.strictEqual(failed.status, "opened", "a throwing hook is contained");
      assert.strictEqual(throwing.registry.all().length, 1);
    });
  });

  describe("startConversation", () => {
    it("A08: start registers synchronously, reports the chat, and completes without a presenter", async () => {
      const f = serviceFixture();
      const outcome: StartOutcome = await f.service.startConversation(ENTRY);
      assert.strictEqual(outcome.status, "started");
      assert.ok("chatId" in outcome && typeof outcome.chatId === "string");
      assert.deepStrictEqual(f.chatRegistered, [outcome.chatId]);
      assert.strictEqual(f.registry.all().length, 1);
    });

    it("A08: a consent-gated start reports consent-required and spawns nothing", async () => {
      const f = serviceFixture({ consent: false });
      const outcome = await f.service.startConversation(ENTRY);
      assert.strictEqual(outcome.status, "consent-required");
      assert.strictEqual(f.registry.all().length, 0);
    });

    it("logs a failed chat start at error level", async () => {
      const f = serviceFixture({
        agentOverrides: {
          initializeFn: () => { throw new Error("initialize boom"); },
        },
      });
      const outcome = await f.service.startConversation(ENTRY);
      assert.strictEqual(outcome.status, "failed");
      assert.ok(
        f.log.entries.some((entry) => entry.level === "error" && entry.line.includes("chatService: chat start failed")),
        "a failed start is an error line",
      );
    });

    it("A08: an aborted cwd selection is a cancelled outcome, not a failure", async () => {
      const f = serviceFixture({ resolveCwd: async () => ({ aborted: true }) });
      const outcome = await f.service.startConversation(ENTRY);
      assert.strictEqual(outcome.status, "cancelled");
      assert.strictEqual(f.registry.all().length, 0);
    });
  });

  describe("submitPrompt / closeConversation (A08, R07)", () => {
    function gate<T>() {
      let resolve!: (v: T) => void;
      const promise = new Promise<T>((r) => {
        resolve = r;
      });
      return { promise, resolve };
    }

    it("the first prompt records session/new once with the prompt text; later prompts record activity only", async () => {
      const f = serviceFixture();
      const started = await f.service.startConversation(ENTRY);
      assert.strictEqual(started.status, "started");
      const chatId = (started as { chatId: string }).chatId;
      const first = await f.service.submitPrompt(chatId, "hello world");
      assert.strictEqual(first.status, "sent");
      assert.strictEqual((first as { firstPrompt: boolean }).firstPrompt, true);
      const second = await f.service.submitPrompt(chatId, "again");
      assert.strictEqual(second.status, "sent");
      assert.strictEqual((second as { firstPrompt: boolean }).firstPrompt, false);
      const news = f.history.calls.filter((c) => c.kind === "new");
      assert.strictEqual(news.length, 1, "session/new recorded exactly once");
      assert.strictEqual(news[0].extra, "hello world");
      assert.ok(f.history.calls.every((c) => c.agentName === "demo-agent" && c.cwd === "/w"));
      // The end of the first turn, the second prompt's send and end, and the
      // first send's options commit (onSessionInfo → applyHistoryMeta records
      // activity for every meta push).
      assert.strictEqual(f.history.calls.filter((c) => c.kind === "activity").length, 4);
    });

    it("a queued first prompt records the session when it is sent, not when its turn ends", async () => {
      let sent!: () => void;
      const reachedAgent = new Promise<void>((resolve) => { sent = resolve; });
      const f = serviceFixture({
        agentOverrides: { prompt: () => { sent(); return new Promise<never>(() => {}); } },
      });
      const { chatId } = await f.service.startConversation(ENTRY) as { chatId: string };
      const chat = f.registry.get(chatId)!.chat;
      chat.enqueuePrompt({ text: "queued first" });
      await reachedAgent;
      assert.deepStrictEqual(
        f.history.calls.filter((c) => c.kind === "new").map((c) => c.extra),
        ["queued first"],
      );
      await chat.close();
    });

    const MODEL_OPTION = {
      id: "model", name: "Model", type: "select" as const, currentValue: "x",
      options: [{ value: "x", name: "Small" }, { value: "y", name: "Large" }],
    };
    const OPTION_CAPS: InitializeResponse = {
      ...SESSION_CAPS,
      agentCapabilities: { loadSession: true, sessionCapabilities: { list: {}, resume: {}, options: {} } },
    };
    async function cancelledAfterSessionNew() {
      let releaseOption!: (value: unknown) => void;
      const optionGate = new Promise((resolve) => { releaseOption = resolve; });
      let optionRequested!: () => void;
      const optionSeen = new Promise<void>((resolve) => { optionRequested = resolve; });
      const f = serviceFixture({
        agentOverrides: {
          initialize: OPTION_CAPS,
          newSession: async () => ({ sessionId: "s1", configOptions: [MODEL_OPTION] }) as never,
          setConfigOption: (): never => {
            optionRequested();
            return optionGate as never;
          },
          prompt: async () => ({ stopReason: "end_turn" }),
        },
      });
      const started = await f.service.startConversation(ENTRY);
      assert.strictEqual(started.status, "started");
      const chatId = (started as { chatId: string }).chatId;
      const chat = f.registry.get(chatId)!.chat;
      assert.deepEqual(await chat.setOption("model", "y"), { ok: true });
      const controller = new AbortController();
      const cancelled = chat.prompt("never sent", undefined, { signal: controller.signal });
      await optionSeen;
      controller.abort();
      releaseOption({ configOptions: [{ ...MODEL_OPTION, currentValue: "y" }] });
      await assert.rejects(cancelled, "the first prompt was cancelled while options were applied");
      assert.strictEqual(chat.state().sessionId, "s1", "session/new succeeded");
      assert.strictEqual(f.mocks[0]!.received.prompt.length, 0, "no prompt reached the agent");
      return { f, chatId, chat };
    }

    it("a cancelled first send after session/new leaves the next prompt as the first prompt for history", async () => {
      const { f, chatId } = await cancelledAfterSessionNew();
      const outcome = await f.service.submitPrompt(chatId, "first for history");
      assert.strictEqual(outcome.status, "sent");
      assert.strictEqual((outcome as { firstPrompt: boolean }).firstPrompt, true);
      assert.deepStrictEqual(
        f.history.calls.filter((c) => c.kind === "new").map((c) => c.extra),
        ["first for history"],
        "the first prompt that actually goes out creates the history entry",
      );
    });

    it("a queued prompt after a cancelled first send creates the history entry when it is sent", async () => {
      const { f, chat } = await cancelledAfterSessionNew();
      chat.enqueuePrompt({ text: "queued after cancel" });
      await settle(40);
      assert.strictEqual(f.mocks[0]!.received.prompt.length, 1, "the queued prompt went out");
      assert.deepStrictEqual(
        f.history.calls.filter((c) => c.kind === "new").map((c) => c.extra),
        ["queued after cancel"],
        "onQueuedSent treats it as the first prompt of the created session",
      );
      await chat.close();
    });

    it("an opened session stays as today: prompts record activity only, never a new session", async () => {
      const f = serviceFixture({
        agentOverrides: {
          initialize: SESSION_CAPS,
          loadSession: async () => ({}) as never,
          prompt: async () => ({ stopReason: "end_turn" }),
        },
      });
      const opened = await f.service.openSession({ agentName: "demo-agent", cwd: "/w", sessionId: "s-hist", via: "load" });
      assert.strictEqual(opened.status, "opened");
      const chatId = (opened as { chatId: string }).chatId;
      const outcome = await f.service.submitPrompt(chatId, "hello");
      assert.strictEqual(outcome.status, "sent");
      assert.strictEqual((outcome as { firstPrompt: boolean }).firstPrompt, false);
      assert.strictEqual(f.history.calls.filter((c) => c.kind === "new").length, 0);
      assert.ok(f.history.calls.some((c) => c.kind === "activity"));
      await f.registry.get(chatId)!.chat.close();
    });

    it("a rejected prompt is a failed outcome — the failure is a host-aggregate timeline row", async () => {
      const f = serviceFixture({
        agentOverrides: {
          prompt: async () => {
            throw new Error("agent exploded");
          },
        },
      });
      const started = await f.service.startConversation(ENTRY);
      const chatId = (started as { chatId: string }).chatId;
      const outcome = await f.service.submitPrompt(chatId, "doomed");
      assert.strictEqual(outcome.status, "failed");
      const entry = f.registry.get(chatId)!;
      // 4A: the agent's -32603 answer is a classified headline (delivery unknown on v1) with its
      // own text as the row's detail (the SDK reports a thrown handler as "Internal error").
      assert.ok(
        entry.chat.snapshot().items.some((i) => i.type === "notice"
          && i.text === "The agent reported an error. It is not known whether the message was sent."
          && i.subLine === "Internal error"),
        "the failure is a host-aggregate timeline row",
      );
    });

    it("submit/close of an unknown chat are explicit unknown outcomes, never throws", async () => {
      const f = serviceFixture();
      assert.deepStrictEqual(await f.service.submitPrompt("nope", "x"), {
        status: "unknown-chat",
      });
      assert.deepStrictEqual(await f.service.closeConversation("nope"), {
        status: "unknown-chat",
      });
    });

    it("close during pending setup tears the chat down; a retry may reserve the same triple again", async () => {
      const release = gate<void>();
      const entered = gate<void>();
      const f = serviceFixture({
        agentOverrides: {
          loadSession: async () => {
            entered.resolve();
            await release.promise;
            return {};
          },
        },
      });
      const opening = f.service.openSession({
        agentName: "demo-agent", cwd: "/w", sessionId: "s9", via: "load",
      });
      await entered.promise;
      const chatId = f.registry.all()[0].chatId;
      const closed = await f.service.closeConversation(chatId);
      assert.strictEqual(closed.status, "closed");
      assert.strictEqual(f.registry.all().length, 0, "the half-open chat is gone");
      release.resolve();
      const settled = await opening;
      assert.notStrictEqual(settled.status, "opened", "the closed-over open does not report success");
      // The reservation key must not trap a later open of the same triple.
      const retry = await f.service.openSession({
        agentName: "demo-agent", cwd: "/w", sessionId: "s9", via: "load",
      });
      assert.strictEqual(retry.status, "opened", "reservation released — retry spawns fresh");
      await f.service.closeConversation((retry as { chatId: string }).chatId);
    });
  });

  describe("registry reservation (T-06.2-34)", () => {
    it("publishes the reservation before begin — a reentrant open joins the in-flight promise", async () => {
      const registry = createChatRegistry();
      let begins = 0;
      const entry = { chatId: "c1", agentName: "a", cwd: "/w", chat: {} } as never;
      let joined: Promise<unknown> | undefined;
      const first = registry.reserveBySession("a", "/w", "s1", async () => {
        begins += 1;
        // Reentrant open while `begin` is still running synchronously:
        // must observe the published reservation, not start a second begin.
        joined = registry.reserveBySession("a", "/w", "s1", async () => {
          begins += 1;
          throw new Error("second begin must never run");
        });
        await settle(1);
        return entry;
      });
      const settled = await first;
      const joinedEntry = (await joined) as { chatId?: string };
      assert.strictEqual(begins, 1, "exactly one begin ran");
      assert.strictEqual(settled.chatId, "c1");
      assert.strictEqual(joinedEntry.chatId, "c1", "the reentrant open joined the same flight");
    });
  });

  describe("presentation attachment (07-01, IN-04)", () => {
    const recorderView = () => {
      const calls: string[] = [];
      return {
        calls,
        view: {
          emit: () => calls.push("emit"),
          onStateChange: () => calls.push("onStateChange"),
          onSessionInfo: () => calls.push("onSessionInfo"),
          onInteractionsChange: () => calls.push("onInteractionsChange"),
        },
      };
    };
    const inertEvents = {
      chatRegistered: () => undefined,
      loadOverlay: () => undefined,
    };
    const envelope = { chatId: "c1", rev: 1, op: { kind: "append" } } as never as OutEnvelope;

    it("attach returns an identity-owned disposer; detached seams are inert and the state is explicit", () => {
      const f = serviceFixture({ skipAttach: true });
      const { calls, view } = recorderView();
      const detach = f.service.attach({ makeView: () => view, events: inertEvents });
      assert.strictEqual(f.service.attachmentState(), "attached");
      const deps = f.service.aggregateDeps("c1", "demo-agent", "/w");
      deps.emit(envelope);
      deps.onStateChange({ lifecycle: { phase: "ready" } as never, turn: { phase: "idle" } as never, creatingSession: false, turnIdentity: { status: "absent" } });
      deps.onSessionInfo?.({});
      deps.onInteractionsChange?.([], []);
      assert.deepStrictEqual(calls, ["emit", "onStateChange", "onSessionInfo", "onInteractionsChange"]);

      detach();
      assert.strictEqual(f.service.attachmentState(), "detached");
      deps.emit(envelope);
      deps.onStateChange({ lifecycle: { phase: "ready" } as never, turn: { phase: "idle" } as never, creatingSession: false, turnIdentity: { status: "absent" } });
      deps.onSessionInfo?.({ title: "late" });
      deps.onInteractionsChange?.([], []);
      assert.deepStrictEqual(calls, ["emit", "onStateChange", "onSessionInfo", "onInteractionsChange"],
        "after detach the captured seams are inert");
      assert.deepStrictEqual(f.history.calls.filter((c) => c.kind === "title"), [],
        "no registered chat: detached session-info has no history meta to apply");
    });

    it("WR-02: detached session-info still applies history meta while view forwarding stays suppressed", () => {
      const f = serviceFixture({ skipAttach: true });
      const { calls, view } = recorderView();
      const detach = f.service.attach({ makeView: () => view, events: inertEvents });
      const entry = {
        chatId: "c1",
        agentName: "demo-agent",
        cwd: "/w",
        chat: {
          state: () => ({ sessionId: "s1" }),
          sessionTitle: () => "A title",
        },
      } as never;
      (f.registry as unknown as { get: (id: string) => unknown }).get = () => entry;
      const deps = f.service.aggregateDeps("c1", "demo-agent", "/w");
      detach();
      deps.onSessionInfo?.({ title: "late" });
      assert.deepStrictEqual(calls, [], "view forwarding is suppressed after detach");
      assert.deepStrictEqual(
        f.history.calls.filter((c) => c.kind === "title"),
        [{ kind: "title", agentName: "demo-agent", cwd: "/w", sessionId: "s1", extra: "A title" }],
        "host-side history meta applies regardless of presentation liveness",
      );
      assert.ok(f.history.calls.some((c) => c.kind === "activity"), "activity is recorded too");
    });

    it("a replacement attachment owns the slot: the old seams and the old disposer are inert", async () => {
      const f = serviceFixture({ skipAttach: true });
      const first = recorderView();
      const second = recorderView();
      const detach1 = f.service.attach({ makeView: () => first.view, events: inertEvents });
      const deps1 = f.service.aggregateDeps("c1", "demo-agent", "/w");
      const detach2 = f.service.attach({ makeView: () => second.view, events: inertEvents });
      const deps2 = f.service.aggregateDeps("c2", "demo-agent", "/w");

      deps1.emit(envelope);
      deps2.emit(envelope);
      assert.deepStrictEqual(first.calls, [], "the replaced attachment is silenced");
      assert.deepStrictEqual(second.calls, ["emit"]);

      detach1(); // an OLDER disposer must not detach its replacement
      assert.strictEqual(f.service.attachmentState(), "attached");
      second.calls.length = 0;
      deps2.emit(envelope);
      assert.deepStrictEqual(second.calls, ["emit"]);
      detach2();
      assert.strictEqual(f.service.attachmentState(), "detached");
    });

    it("aggregateDeps without any attachment is an explicit error, not an implicit empty presentation", () => {
      const f = serviceFixture({ skipAttach: true });
      assert.throws(() => f.service.aggregateDeps("c1", "demo-agent", "/w"), /presentation seams not attached/);
    });
  });

  // 42-02 (CONF-03/T-42-08): a reconnect is a future launch — it resolves the
  // current agent definition and consent, refuses explicitly when either is absent, and
  // never spawns from a removed or unconsented capture.
  describe("current agent definition reconnect (42-02)", () => {
    async function startedChat(f: Fixture): Promise<string> {
      const outcome = await f.service.startConversation(ENTRY);
      assert.strictEqual(outcome.status, "started");
      return (outcome as { chatId: string }).chatId;
    }

    /** The auth controller's reconnect seam, captured from onRpcError. */
    function authHandle(f: Fixture, chatId: string): AuthChatHandle {
      f.service.aggregateDeps(chatId, "demo-agent", "/w").onRpcError?.(new Error("auth required"));
      const handle = f.authHandles.at(-1);
      assert.ok(handle, "onRpcError reached the auth controller");
      return handle;
    }

    it("an absent effective agent definition refuses with an actionable reason and spawns nothing", async () => {
      let entries: CatalogEntry[] = [ENTRY];
      const f = serviceFixture({ catalog: () => entries });
      const chatId = await startedChat(f);
      entries = [];
      await assert.rejects(authHandle(f, chatId).reconnect(), (error: unknown) =>
        error instanceof ReconnectRefusedError
        && error.reason === "missing-agent-definition"
        && /management surface/.test(error.message));
      assert.strictEqual(f.spawns.length, 1, "zero additional spawns");
      for (const entry of f.registry.all()) await entry.chat.dispose();
    });

    it("a current tuple without consent refuses as consent-required and spawns nothing", async () => {
      let allowed = true;
      const f = serviceFixture({ consent: () => allowed });
      const chatId = await startedChat(f);
      allowed = false;
      await assert.rejects(authHandle(f, chatId).reconnect(), (error: unknown) =>
        error instanceof ReconnectRefusedError && error.reason === "consent-required");
      assert.strictEqual(f.spawns.length, 1, "zero additional spawns");
      for (const entry of f.registry.all()) await entry.chat.dispose();
    });

    it("a refused reconnect logs its reason once at error", async () => {
      let entries: CatalogEntry[] = [ENTRY];
      const f = serviceFixture({ catalog: () => entries });
      const chatId = await startedChat(f);
      entries = [];
      await assert.rejects(authHandle(f, chatId).reconnect());
      const errors = f.log.entries.filter((entry) => entry.level === "error");
      assert.strictEqual(errors.length, 1, JSON.stringify(errors));
      assert.match(errors[0]!.line, /reconnect refused.*management surface/);
      for (const entry of f.registry.all()) await entry.chat.dispose();
    });

    it("consent present: the durable flush settles before the reconnect respawns", async () => {
      let release!: () => void;
      const flushed = new Promise<void>((resolve) => { release = resolve; });
      let flushCalls = 0;
      const f = serviceFixture({
        consentFlush: () => {
          flushCalls++;
          return flushed;
        },
      });
      const chatId = await startedChat(f);
      const reconnecting = authHandle(f, chatId).reconnect();
      await settle(3);
      assert.strictEqual(flushCalls, 1, "consent.flush() was awaited");
      assert.strictEqual(f.spawns.length, 1, "no spawn before the flush settles");
      release();
      await reconnecting;
      assert.strictEqual(f.spawns.length, 2, "the reconnect spawned after the flush settled");
      for (const entry of f.registry.all()) await entry.chat.dispose();
    });

    it("an override removal keeps the live chat and the next start uses the effective global agent definition", async () => {
      const dir = await mkdtemp(join(tmpdir(), "acp-chat-service-config-"));
      try {
        const configuration = createConfigurationStore({ stateDir: dir, log: noopLog });
        const resolver = createAgentDefinitionResolver({ configPath: join(dir, "agents.json"), configuration, log: noopLog });
        await resolver.load();
        const global = await resolver.save({
          projectId: "p1", scope: "global", name: "agent-x",
          agentDefinition: { command: "global-cmd", args: [] }, expectedRevision: null,
        });
        assert.strictEqual(global.ok, true);
        const override = await resolver.save({
          projectId: "p1", scope: "project", name: "agent-x",
          agentDefinition: { command: "project-cmd", args: ["--p"] }, expectedRevision: null,
        });
        assert.strictEqual(override.ok, true);
        if (!override.ok) return;

        const f = serviceFixture({ catalog: () => resolver.forSpawn("p1") });
        const captured = { name: "agent-x", agentDefinition: { command: "project-cmd", args: ["--p"] } } as CatalogEntry;
        const first = await f.service.startConversation(captured);
        assert.strictEqual(first.status, "started");
        if (first.status !== "started") return;
        assert.deepStrictEqual(f.spawns.map((agentDefinition) => agentDefinition.command), ["project-cmd"]);

        const removed = await resolver.remove({
          projectId: "p1", scope: "project", name: "agent-x", expectedRevision: override.entryRevision,
        });
        assert.strictEqual(removed.ok, true);

        // The edit/removal never touches a live process.
        assert.ok(f.registry.get(first.chatId), "the live chat is still registered");
        assert.strictEqual(f.registry.get(first.chatId)?.chat.state().lifecycle.phase, "ready");

        // The next start resolves the current effective agent definition, not the capture.
        const next = await f.service.startConversation(captured);
        assert.strictEqual(next.status, "started");
        assert.deepStrictEqual(f.spawns.map((agentDefinition) => agentDefinition.command), ["project-cmd", "global-cmd"]);
        for (const entry of f.registry.all()) await entry.chat.dispose();
      } finally {
        await rm(dir, { recursive: true, force: true });
      }
    });
  });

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

    it("a transport close after the prompt RPC settles uncertain with exactly one prompt request", async () => {
      let promptCalls = 0;
      const f = serviceFixture({
        agentOverrides: {
          prompt: () => {
            promptCalls += 1;
            // Never answer; the transport close below rejects the request.
            return new Promise<never>(() => {});
          },
        },
      });
      const started = await f.service.startConversation(ENTRY);
      assert.strictEqual(started.status, "started");
      if (started.status !== "started") return;
      const pending = f.service.acceptSubmission({
        chatId: started.chatId,
        text: "hello",
        actionId: "act-1",
        draftRevision: 1,
        identity: identity(started.chatId),
      });
      await settle(3);
      assert.strictEqual(promptCalls, 1, "the prompt RPC was issued");
      f.mocks[0]!.connection!.close(new Error("ACP connection closed"));
      const outcome = await pending;
      const uncertain = outcome as {
        status: string;
        acceptance: { outcome: string };
      };
      assert.strictEqual(uncertain.status, "uncertain");
      assert.strictEqual(uncertain.acceptance.outcome, "uncertain");
      assert.strictEqual(promptCalls, 1, "one session/prompt request per accepted action");
    });

    it("a RequestError answer settles failed/agent-refused", async () => {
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
      const outcome = await f.service.acceptSubmission({
        chatId: started.chatId,
        text: "hello",
        actionId: "act-1",
        draftRevision: 1,
        identity: identity(started.chatId),
      });
      assert.strictEqual(outcome.status, "failed");
      if (outcome.status !== "failed") return;
      assert.strictEqual(outcome.acceptance.outcome, "failed");
      assert.strictEqual(outcome.acceptance.failureKind, "agent-refused");
      assert.strictEqual(promptCalls, 1);
    });

    it("a pre-request budget failure settles failed/pre-delivery and never emits the echo", async () => {
      const f = serviceFixture({ maxPromptFrameBytes: 8 });
      const started = await f.service.startConversation(ENTRY);
      assert.strictEqual(started.status, "started");
      if (started.status !== "started") return;
      const text = "budget busting text";
      const outcome = await f.service.acceptSubmission({
        chatId: started.chatId,
        text,
        actionId: "act-1",
        draftRevision: 1,
        identity: identity(started.chatId),
      });
      assert.strictEqual(outcome.status, "failed");
      if (outcome.status !== "failed") return;
      assert.strictEqual(outcome.acceptance.outcome, "failed");
      assert.strictEqual(outcome.acceptance.failureKind, "pre-delivery");
      const items = f.registry.get(started.chatId)!.chat.snapshot().items;
      assert.ok(
        !items.some((item) => "text" in item && item.text === text),
        "the user echo is never emitted for a pre-request failure",
      );
      assert.ok(
        items.some(
          (item) => "text" in item && item.text.startsWith("prompt failed:"),
        ),
        "the host failure notice remains a timeline row",
      );
    });

    it("an agent internal error after the prompt RPC keeps the user echo as the record", async () => {
      // CR-05: the SDK reports any exception an agent handler throws as
      // -32603. Such an answer can follow streamed output and tool side
      // effects, so it is `uncertain` — the echoed user row must stay.
      const f = serviceFixture({
        agentOverrides: {
          prompt: async () => {
            throw new RequestError(-32603, "internal error");
          },
        },
      });
      const started = await f.service.startConversation(ENTRY);
      assert.strictEqual(started.status, "started");
      if (started.status !== "started") return;
      const text = "uncertain prompt text 49";
      const outcome = await f.service.acceptSubmission({
        chatId: started.chatId,
        text,
        actionId: "act-1",
        draftRevision: 1,
        identity: identity(started.chatId),
      });
      assert.strictEqual(outcome.status, "uncertain");
      assert.strictEqual((outcome as { acceptance: { outcome: string } }).acceptance.outcome, "uncertain");
      const items = f.registry.get(started.chatId)!.chat.snapshot().items;
      assert.ok(
        items.some((item) => "text" in item && item.text === text),
        "the user echo is the transcript record of an uncertain prompt",
      );
    });
  });

  // 49-06 (D-17, G-PARITY): descriptors are captured in the immutable
  // acceptance but never reach the agent request; the native failure surface
  // keeps its HEAD shape and notice text.
  describe("submission descriptors and native parity (49-06)", () => {
    const identity = (chatId: string) => ({
      runtimeId: "runtime-1",
      projectId: "project-1",
      chatId,
      tabId: "tab-1",
    });

    it("captures attachment descriptors while the agent request stays text-only", async () => {
      const seen: { sessionId: string; prompt: { type: string }[] }[] = [];
      const f = serviceFixture({
        agentOverrides: {
          prompt: async (params) => {
            seen.push(params as unknown as { sessionId: string; prompt: { type: string }[] });
            throw new RequestError(-32602, "agent refused the prompt");
          },
        },
      });
      const started = await f.service.startConversation(ENTRY);
      assert.strictEqual(started.status, "started");
      if (started.status !== "started") return;
      const descriptor = { id: "a", name: "n.txt", kind: "text", size: 4 };
      const outcome = await f.service.acceptSubmission({
        chatId: started.chatId,
        text: "hello",
        actionId: "act-1",
        draftRevision: 1,
        identity: identity(started.chatId),
        attachments: [descriptor],
      });
      assert.strictEqual(outcome.status, "failed");
      if (outcome.status !== "failed") return;
      assert.deepStrictEqual(outcome.acceptance.attachments, [descriptor]);
      assert.strictEqual(seen.length, 1);
      assert.deepStrictEqual(seen[0]!.prompt, [{ type: "text", text: "hello" }]);
      assert.ok(
        !Object.prototype.hasOwnProperty.call(seen[0], "attachments"),
        "descriptor-only fields never reach the agent request",
      );
    });

    it("records an omitted attachment list as an empty frozen array", async () => {
      const f = serviceFixture({
        agentOverrides: {
          prompt: async () => {
            throw new RequestError(-32602, "agent refused the prompt");
          },
        },
      });
      const started = await f.service.startConversation(ENTRY);
      assert.strictEqual(started.status, "started");
      if (started.status !== "started") return;
      const outcome = await f.service.acceptSubmission({
        chatId: started.chatId,
        text: "hello",
        actionId: "act-1",
        draftRevision: 1,
        identity: identity(started.chatId),
      });
      assert.strictEqual(outcome.status, "failed");
      if (outcome.status !== "failed") return;
      assert.deepStrictEqual(outcome.acceptance.attachments, []);
      assert.ok(Object.isFrozen(outcome.acceptance.attachments));
    });

    it("one real prompt failure is one error line across service and aggregate; a cancellation is debug only", async () => {
      const failing = serviceFixture({ agentOverrides: { prompt: async () => { throw new RequestError(-32602, "agent refused"); } } });
      const failedChat = await failing.service.startConversation(ENTRY);
      assert.strictEqual(failedChat.status, "started");
      if (failedChat.status !== "started") return;
      const failed = await failing.service.submitPrompt(failedChat.chatId, "go");
      assert.strictEqual(failed.status, "failed");
      assert.strictEqual(
        failing.log.entries.filter((entry) => entry.level === "error" && entry.line.includes("prompt failed")).length,
        1,
        JSON.stringify(failing.log.entries),
      );

      const cancelling = serviceFixture({ agentOverrides: { prompt: async () => { throw new RequestError(-32800, "cancelled"); } } });
      const cancelChat = await cancelling.service.startConversation(ENTRY);
      assert.strictEqual(cancelChat.status, "started");
      if (cancelChat.status !== "started") return;
      await cancelling.service.submitPrompt(cancelChat.chatId, "go");
      assert.strictEqual(cancelling.log.entries.some((entry) => entry.level === "error"), false, JSON.stringify(cancelling.log.entries));
    });

    it("a pre-request failure outcome is a superset of the HEAD keys and keeps the notice text", async () => {
      const f = serviceFixture({ maxPromptFrameBytes: 8 });
      const started = await f.service.startConversation(ENTRY);
      assert.strictEqual(started.status, "started");
      if (started.status !== "started") return;
      const outcome = await f.service.submitPrompt(started.chatId, "budget busting text");
      assert.strictEqual(outcome.status, "failed");
      if (outcome.status !== "failed") return;
      assert.deepStrictEqual(
        Object.keys(outcome).filter((key) => ["status", "chatId", "error"].includes(key)).sort(),
        ["chatId", "error", "status"],
        "HEAD keys are all present",
      );
      assert.strictEqual(outcome.failureKind, "pre-delivery");
      const message = (outcome.error as Error).message;
      const items = f.registry.get(started.chatId)!.chat.snapshot().items;
      assert.ok(
        items.some((item) => "text" in item && item.text === `prompt failed: ${message}`),
        "the appended notice text is unchanged",
      );
    });
  });
});
