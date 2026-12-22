// Session options flow: background `session/options` request on ready-without-
// session chats, response capture/races, and first-send initial `configOptions`
// with post-setup comparison and legacy-modes handling.

import assert from "node:assert/strict";
import { RequestError } from "@agentclientprotocol/sdk/unstable";
import { createChatAggregate } from "../src/chat/chatAggregate.js";
import type {
  ChatAggregate,
  ChatAggregateDeps,
  ChatConnection,
  ChatHooks,
} from "../src/chat/chatTypes.js";
import type { InitializeResult, PeerCapabilities } from "../src/connection/initializeTypes.js";
import type { AgentDefinition } from "../src/connection/spawnTypes.js";
import type { SessionOptionsView, SlashCommandView } from "../src/domain/acpProjection.js";
import type {
  AcpPeer,
  NewSessionParams,
  NewSessionResult,
  OpenSessionParams,
  PromptParams,
  PromptResult,
  SessionOptionsParams,
  SessionOptionsResult,
  SetConfigOptionParams,
} from "../src/protocol/peer.js";
import { deferred } from "./support/deferred.js";
import { fakeSpawned } from "./support/fakeSpawned.js";
import { createRecordingLog, type RecordingLog } from "./support/recordingLog.js";
import { flushTwice, loadHostPanel, startChat } from "./support/panelHostHarness.js";
import { settle, until } from "./support/ticks.js";

type Version = 1 | 2;

function capabilitiesFor(sessionOptions: boolean): PeerCapabilities {
  return {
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
    sessionOptions,
    authStatus: false,
    authLogout: false,
    additionalDirectories: true,
    mcpStdio: true,
    mcpHttp: true,
    heldPromptCancel: false,
  };
}

type ConfigSpec = { id: string; currentValue: string; values?: string[] };

function optionFor(version: Version, spec: ConfigSpec): Record<string, unknown> {
  const values = (spec.values ?? ["x", "y"]).map((value) => ({ value, name: `Value ${value}` }));
  return version === 2
    ? { configId: spec.id, name: spec.id, category: "model", type: "select", currentValue: spec.currentValue, options: values }
    : { id: spec.id, name: spec.id, category: "model", type: "select", currentValue: spec.currentValue, options: values };
}

function optionsPayload(
  version: Version,
  specs: ConfigSpec[],
  extra: Record<string, unknown> = {},
): SessionOptionsResult {
  return {
    configOptions: specs.map((spec) => optionFor(version, spec)),
    ...extra,
  };
}

function newSessionResponse(
  version: Version,
  specs: ConfigSpec[],
  extra: Record<string, unknown> = {},
): NewSessionResult {
  return {
    sessionId: "s1",
    ...optionsPayload(version, specs, extra),
  };
}

function legacyModes(currentModeId = "m1"): { modes: { currentModeId: string; availableModes: Array<{ id: string; name: string }> } } {
  return {
    modes: {
      currentModeId,
      availableModes: [{ id: "m1", name: "Plan" }, { id: "m2", name: "Code" }],
    },
  };
}

type FixtureOptions = {
  version?: Version;
  sessionOptionsCapability?: boolean;
  sessionOptionsImpl?: (params: SessionOptionsParams) => Promise<SessionOptionsResult> | SessionOptionsResult;
  newSessionImpl?: (params: NewSessionParams) => Promise<NewSessionResult> | NewSessionResult;
  setConfigOptionImpl?: (params: SetConfigOptionParams) => Promise<{ configOptions?: unknown }> | { configOptions?: unknown };
  setModeImpl?: (sessionId: string, modeId: string, signal: AbortSignal) => Promise<void> | void;
  openSessionImpl?: (params: OpenSessionParams) => Promise<unknown> | unknown;
  isAuthIntent?: (error: unknown) => boolean;
};

type Fixture = {
  chat: ChatAggregate;
  sessionOptionsCalls: SessionOptionsParams[];
  newSessionCalls: NewSessionParams[];
  setConfigOptionCalls: SetConfigOptionParams[];
  setModeCalls: Array<{ sessionId: string; modeId: string }>;
  promptCalls: PromptParams[];
  openSessionCalls: OpenSessionParams[];
  persisted: SessionOptionsView[];
  commands: SlashCommandView[][];
  optionErrors: Array<{ configId: string; reason: string }>;
  rpcErrors: unknown[];
  metas: () => number;
  states: Array<{ lifecycle: { phase: string } }>;
  log: RecordingLog;
  dispose: () => Promise<void>;
};

const open: ChatAggregate[] = [];
afterEach(async () => {
  while (open.length > 0) await open.pop()!.dispose();
});

function make(options: FixtureOptions = {}): Fixture {
  const version = options.version ?? 1;
  const log = createRecordingLog();
  const sessionOptionsCalls: SessionOptionsParams[] = [];
  const newSessionCalls: NewSessionParams[] = [];
  const setConfigOptionCalls: SetConfigOptionParams[] = [];
  const setModeCalls: Array<{ sessionId: string; modeId: string }> = [];
  const promptCalls: PromptParams[] = [];
  const openSessionCalls: OpenSessionParams[] = [];
  const persisted: SessionOptionsView[] = [];
  const commands: SlashCommandView[][] = [];
  const optionErrors: Array<{ configId: string; reason: string }> = [];
  const rpcErrors: unknown[] = [];
  const states: Array<{ lifecycle: { phase: string } }> = [];
  let metas = 0;
  let hooks!: ChatHooks;
  const peer: AcpPeer = {
    protocolVersion: version,
    signal: new AbortController().signal,
    closed: new Promise<void>(() => {}),
    initialize: async (): Promise<InitializeResult> => ({
      protocolVersion: version,
      agentInfo: { name: "fake", version: "1" },
      capabilities: capabilitiesFor(options.sessionOptionsCapability !== false),
      authMethods: [],
    }),
    newSession: async (params) => {
      newSessionCalls.push(params);
      return options.newSessionImpl?.(params) ?? { sessionId: "s1" };
    },
    sessionOptions: async (params) => {
      sessionOptionsCalls.push(params);
      return options.sessionOptionsImpl?.(params) ?? {};
    },
    openSession: async (params) => {
      openSessionCalls.push(params);
      return options.openSessionImpl?.(params) ?? {};
    },
    listSessions: async () => ({ sessions: [] }),
    closeSession: async () => {},
    forkSession: async () => "s1-fork",
    rewindSession: async () => {},
    setTitle: async (_sessionId, title) => title,
    prompt: async (params): Promise<PromptResult> => {
      promptCalls.push(params);
      return version === 2
        ? { accepted: { messageId: "m1" }, completion: "state" }
        : { accepted: {}, completion: "response", stopReason: "end_turn" };
    },
    cancel: async () => {},
    setConfigOption: async (params) => {
      setConfigOptionCalls.push(params);
      return options.setConfigOptionImpl?.(params) ?? {};
    },
    authenticate: async () => {},
    authStatus: async () => ({ state: "unknown" }),
    logout: async () => {},
    close: () => {},
  };
  if (version === 1 && options.setModeImpl !== undefined) {
    peer.setMode = async (sessionId, modeId, signal) => {
      setModeCalls.push({ sessionId, modeId });
      await options.setModeImpl!(sessionId, modeId, signal);
    };
  }
  const definition: AgentDefinition = { command: "fake", protocol: version === 2 ? "v2" : "v1" };
  const deps: ChatAggregateDeps = {
    spawnAgent: () => fakeSpawned(),
    createConnection: (_child, connectionHooks): ChatConnection => {
      hooks = connectionHooks;
      void hooks;
      return { peer, close: () => {} };
    },
    initialize: (connectionPeer) => connectionPeer.initialize(),
    isAuthIntent: options.isAuthIntent ?? (() => false),
    isAuthRequired: options.isAuthIntent ?? (() => false),
    log: log.log,
    emit: () => {},
    onStateChange: (state) => { states.push(state); },
    onSessionOptions: (view) => { persisted.push(view); },
    onSessionInfo: (info) => { if (info.meta) metas += 1; },
    onCommands: (list) => { commands.push(list); },
    onOptionError: (configId, reason) => { optionErrors.push({ configId, reason }); },
    onRpcError: (error) => { rpcErrors.push(error); },
  };
  const chat = createChatAggregate({ agentDefinition: definition, cwd: "/ws", chatId: "options-flow", deps });
  open.push(chat);
  return {
    chat,
    sessionOptionsCalls,
    newSessionCalls,
    setConfigOptionCalls,
    setModeCalls,
    promptCalls,
    openSessionCalls,
    persisted,
    commands,
    optionErrors,
    rpcErrors,
    metas: () => metas,
    states,
    log,
    dispose: () => chat.dispose(),
  };
}

function configs(view: SessionOptionsView | undefined) {
  return view?.source === "configOptions" ? view : undefined;
}

describe("session options background request", () => {
  it("a new chat ready without a session requests options once in the background (v1 and v2)", async () => {
    for (const version of [1, 2] as const) {
      const pending = deferred<SessionOptionsResult>();
      const f = make({ version, sessionOptionsImpl: () => pending.promise });
      await f.chat.start();
      assert.equal(f.sessionOptionsCalls.length, 1, "requested at readiness");
      const params = f.sessionOptionsCalls[0]!;
      assert.equal(params.cwd, "/ws");
      assert.equal("sessionId" in params, false);
      assert.equal("additionalDirectories" in params, false);
      assert.equal("mcpServers" in params, false);
      await settle();
      await settle();
      assert.equal(f.sessionOptionsCalls.length, 1, "never repeated on a timer or tick");
      pending.resolve(optionsPayload(version, [{ id: "model", currentValue: "x" }]));
      await settle();
      assert.ok(configs(f.chat.sessionOptions()), "the response landed");
    }
  });

  it("without the sessionOptions capability there is no options request and no configOptions on session/new (v1 and v2)", async () => {
    for (const version of [1, 2] as const) {
      const f = make({
        version,
        sessionOptionsCapability: false,
        newSessionImpl: () => newSessionResponse(version, [{ id: "model", currentValue: "x" }]),
      });
      await f.chat.start();
      await settle();
      assert.equal(f.sessionOptionsCalls.length, 0);
      await f.chat.setOption("model", "y");
      await f.chat.prompt("hi");
      assert.equal(f.sessionOptionsCalls.length, 0);
      assert.equal(f.newSessionCalls.length, 1);
      assert.equal(Object.hasOwn(f.newSessionCalls[0]!, "configOptions"), false);
      assert.deepEqual(
        f.setConfigOptionCalls.map((params) => [params.configId, params.value]),
        [["model", "y"]],
        "picks still apply through the existing RPC path",
      );
    }
  });

  it("a queued prompt suppresses the background options request", async () => {
    const f = make({ version: 1 });
    f.chat.enqueuePrompt("queued first");
    await f.chat.start();
    await until(() => f.newSessionCalls.length === 1, "the queued prompt to create the session");
    assert.equal(f.sessionOptionsCalls.length, 0);
    assert.equal(f.promptCalls.length, 1);
  });

  it("reconnect without a previous session requests options once for the new generation", async () => {
    const f = make({
      version: 1,
      sessionOptionsImpl: () => optionsPayload(1, [{ id: "model", currentValue: "x" }]),
    });
    await f.chat.start();
    await settle();
    assert.equal(f.sessionOptionsCalls.length, 1);
    await f.chat.reconnect();
    await settle();
    assert.equal(f.sessionOptionsCalls.length, 2);
    await settle();
    assert.equal(f.sessionOptionsCalls.length, 2, "still one per ready-without-session episode");
  });

  it("reconnect with a previous session restores without requesting options", async () => {
    const f = make({ version: 1 });
    await f.chat.start();
    await settle();
    await f.chat.prompt("hi");
    assert.equal(f.newSessionCalls.length, 1);
    const before = f.sessionOptionsCalls.length;
    await f.chat.reconnect();
    await settle();
    assert.equal(f.openSessionCalls.length, 1);
    assert.equal(f.sessionOptionsCalls.length, before);
  });

  it("sign-in succeeded before the first send requests options once on the same connection", async () => {
    const authError = new Error("auth-required");
    let signedIn = false;
    const f = make({
      version: 1,
      isAuthIntent: (error) => error === authError,
      sessionOptionsImpl: () => {
        if (!signedIn) throw authError;
        return optionsPayload(1, [{ id: "model", currentValue: "x" }]);
      },
      newSessionImpl: () => {
        if (!signedIn) throw authError;
        return newSessionResponse(1, [{ id: "model", currentValue: "x" }]);
      },
    });
    await f.chat.start();
    await settle();
    assert.equal(f.sessionOptionsCalls.length, 1);
    assert.equal(f.rpcErrors.length, 0, "a failed session/options never opens sign-in");
    assert.equal(f.states.at(-1)?.lifecycle.phase, "ready");
    await assert.rejects(() => f.chat.prompt("hi"), /auth-required/);
    assert.equal(f.states.at(-1)?.lifecycle.phase, "auth-required");
    assert.equal(f.rpcErrors.length, 1, "the prompt's auth error opened sign-in");
    signedIn = true;
    f.chat.applyAuthEvent({ type: "authInitiated" });
    f.chat.applyAuthEvent({ type: "authSucceeded", freshConnection: false });
    await settle();
    assert.equal(f.sessionOptionsCalls.length, 2, "one request after sign-in");
    await settle();
    assert.equal(f.sessionOptionsCalls.length, 2);
    assert.ok(configs(f.chat.sessionOptions()));
    await f.chat.prompt("after sign-in");
    assert.equal(f.promptCalls.length, 1, "the chat still works");
  });
});

describe("session options response handling", () => {
  it("v1 response carries modes; a still-valid mode pick stays visible and is never cached", async () => {
    const pending = deferred<SessionOptionsResult>();
    const f = make({ version: 1, sessionOptionsImpl: () => pending.promise });
    await f.chat.start();
    assert.deepEqual(await f.chat.setOption("mode", "m2"), { ok: true });
    pending.resolve(legacyModes("m1"));
    await settle();
    const view = f.chat.sessionOptions();
    assert.ok(view?.source === "modes");
    assert.equal(view.currentId, "m2");
    assert.deepEqual(f.persisted, [], "the optimistic pick is never persisted");
  });

  it("v1 response drops a mode pick whose value no longer exists from the view", async () => {
    const pending = deferred<SessionOptionsResult>();
    const f = make({ version: 1, sessionOptionsImpl: () => pending.promise });
    await f.chat.start();
    await f.chat.setOption("mode", "m9");
    pending.resolve(legacyModes("m1"));
    await settle();
    const view = f.chat.sessionOptions();
    assert.ok(view?.source === "modes");
    assert.equal(view.currentId, "m1");
    assert.equal(f.persisted.length, 0);
  });

  it("v2 response carries advisory availableCommands and persists when no pick is pending", async () => {
    const pending = deferred<SessionOptionsResult>();
    const f = make({ version: 2, sessionOptionsImpl: () => pending.promise });
    await f.chat.start();
    pending.resolve({
      ...optionsPayload(2, [{ id: "model", currentValue: "x" }]),
      availableCommands: [{ type: "command", name: "review", description: "Review" }],
    });
    await settle();
    const view = f.chat.sessionOptions();
    assert.equal(configs(view)?.options[0]?.currentValue, "x");
    assert.deepEqual(f.chat.availableCommands(), [{ name: "review", description: "Review" }]);
    assert.ok(f.commands.some((list) => list.length === 1 && list[0]?.name === "review"));
    assert.equal(f.persisted.length, 1);
    assert.deepEqual(f.persisted[0], view);
  });

  it("picks made before the response stay visible only while option and value exist, never cached (v1 and v2)", async () => {
    for (const version of [1, 2] as const) {
      const validPending = deferred<SessionOptionsResult>();
      const valid = make({ version, sessionOptionsImpl: () => validPending.promise });
      await valid.chat.start();
      await valid.chat.setOption("model", "y");
      validPending.resolve(optionsPayload(version, [{ id: "model", currentValue: "x", values: ["x", "y"] }]));
      await settle();
      assert.equal(configs(valid.chat.sessionOptions())?.options[0]?.currentValue, "y");
      assert.deepEqual(valid.persisted, []);

      const stalePending = deferred<SessionOptionsResult>();
      const stale = make({ version, sessionOptionsImpl: () => stalePending.promise });
      await stale.chat.start();
      await stale.chat.setOption("model", "gone");
      stalePending.resolve(optionsPayload(version, [{ id: "model", currentValue: "x", values: ["x", "y"] }]));
      await settle();
      assert.equal(configs(stale.chat.sessionOptions())?.options[0]?.currentValue, "x");
      assert.deepEqual(stale.persisted, []);
    }
  });

  it("a response arriving after the session exists is ignored (v1 and v2)", async () => {
    for (const version of [1, 2] as const) {
      const pending = deferred<SessionOptionsResult>();
      const f = make({
        version,
        sessionOptionsImpl: () => pending.promise,
        newSessionImpl: () => newSessionResponse(
          version,
          [{ id: "model", currentValue: "x" }],
          version === 2
            ? { availableCommands: [{ type: "command", name: "from-setup", description: "Setup" }] }
            : {},
        ),
      });
      await f.chat.start();
      await f.chat.prompt("hi");
      assert.equal(configs(f.chat.sessionOptions())?.options[0]?.currentValue, "x");
      const metasBefore = f.metas();
      const persistedBefore = f.persisted.length;
      const commandsBefore = JSON.stringify(f.chat.availableCommands());
      pending.resolve({
        ...optionsPayload(version, [{ id: "model", currentValue: "y", values: ["x", "y"] }]),
        ...(version === 2 ? { availableCommands: [{ type: "command", name: "late", description: "Late" }] } : legacyModes("m2")),
      });
      await settle();
      assert.equal(configs(f.chat.sessionOptions())?.options[0]?.currentValue, "x");
      assert.equal(f.metas(), metasBefore);
      assert.equal(f.persisted.length, persistedBefore);
      assert.equal(JSON.stringify(f.chat.availableCommands()), commandsBefore);
    }
  });

  it("a response for a retired generation is ignored", async () => {
    const first = deferred<SessionOptionsResult>();
    let calls = 0;
    const f = make({
      version: 1,
      sessionOptionsImpl: () => {
        calls += 1;
        return calls === 1
          ? first.promise
          : optionsPayload(1, [{ id: "model", currentValue: "y", values: ["x", "y"] }]);
      },
    });
    await f.chat.start();
    await f.chat.reconnect();
    await settle();
    assert.equal(f.sessionOptionsCalls.length, 2);
    assert.equal(configs(f.chat.sessionOptions())?.options[0]?.currentValue, "y");
    const metasBefore = f.metas();
    const persistedBefore = f.persisted.length;
    first.resolve(optionsPayload(1, [{ id: "model", currentValue: "x", values: ["x", "y"] }]));
    await settle();
    assert.equal(configs(f.chat.sessionOptions())?.options[0]?.currentValue, "y");
    assert.equal(f.metas(), metasBefore);
    assert.equal(f.persisted.length, persistedBefore);
  });

  it("a failed response is a debug log line only; the chat stays ready and usable", async () => {
    const authError = new Error("auth-required");
    const f = make({
      version: 1,
      isAuthIntent: (error) => error === authError,
      sessionOptionsImpl: () => { throw authError; },
    });
    await f.chat.start();
    await until(
      () => f.log.entries.some((entry) => entry.line.includes("session/options failed")),
      "the debug failure line",
    );
    assert.equal(f.states.at(-1)?.lifecycle.phase, "ready");
    assert.equal(f.chat.state().binding.state, "provisional");
    assert.equal(f.rpcErrors.length, 0, "never opens sign-in");
    assert.equal(f.optionErrors.length, 0);
    assert.equal(f.chat.sessionOptions(), undefined);
    const failureLines = f.log.entries.filter((entry) => entry.line.includes("session/options failed"));
    assert.equal(failureLines.length, 1);
    assert.equal(failureLines[0]?.level, "debug");
    assert.equal(
      f.log.entries.some((entry) => entry.level !== "debug" && entry.line.includes("session/options")),
      false,
    );
    await f.chat.prompt("still works");
    assert.equal(f.promptCalls.length, 1);
  });

  it("failed options keep the cached prefill in the panel (host trace)", async () => {
    const cached: SessionOptionsView = {
      source: "configOptions",
      options: [{
        id: "model",
        name: "Model",
        category: "model",
        currentValue: "x",
        values: [{ value: "x", label: "Value x" }, { value: "y", label: "Value y" }],
      }],
    };
    const h = loadHostPanel(
      () => ({
        initialize: {
          protocolVersion: 1,
          agentInfo: { name: "mock", version: "0" },
          authMethods: [],
          agentCapabilities: { sessionCapabilities: { options: {} } },
        },
        sessionOptions: () => { throw new RequestError(-32003, "not signed in"); },
      }),
      undefined,
      { cachedOptions: () => cached },
    );
    try {
      await startChat(h);
      await flushTwice();
      const view = [...h.posts].reverse().find((post) => post.t === "view" && post.view === "show-chat") as
        { sessionOptions?: SessionOptionsView | null } | undefined;
      assert.deepEqual(view?.sessionOptions, cached);
      assert.equal(h.posts.some((post) => post.t === "option-error"), false);
      assert.equal(
        h.logEntries.some((entry) => entry.level !== "debug" && entry.line.includes("session/options")),
        false,
      );
    } finally {
      h.dispose();
    }
  });
});

describe("session options initial values on session/new", () => {
  it("v1 first send sends picks as configOptions ordered by the agent and skips already-effective picks", async () => {
    const f = make({
      version: 1,
      sessionOptionsImpl: () => optionsPayload(1, [
        { id: "model", currentValue: "x", values: ["x", "y"] },
        { id: "reasoning", currentValue: "low", values: ["low", "high"] },
      ]),
      newSessionImpl: (params) => {
        const valueOf = (id: string, fallback: string) =>
          params.configOptions?.find((entry) => entry.configId === id)?.value ?? fallback;
        return newSessionResponse(1, [
          { id: "model", currentValue: valueOf("model", "x"), values: ["x", "y"] },
          { id: "reasoning", currentValue: valueOf("reasoning", "low"), values: ["low", "high"] },
        ]);
      },
    });
    await f.chat.start();
    await settle();
    await f.chat.setOption("reasoning", "high");
    await f.chat.setOption("model", "y");
    await f.chat.prompt("hi");
    assert.deepEqual(f.newSessionCalls[0]?.configOptions, [
      { configId: "model", value: "y" },
      { configId: "reasoning", value: "high" },
    ]);
    assert.equal(f.setConfigOptionCalls.length, 0, "values already in effect need no RPC");
    assert.equal(f.promptCalls.length, 1);
    const view = configs(f.chat.sessionOptions());
    assert.deepEqual(view?.options.map((option) => [option.id, option.currentValue]), [
      ["model", "y"],
      ["reasoning", "high"],
    ]);
  });

  it("v2 first send sends picks as configOptions ordered by the agent and skips already-effective picks", async () => {
    const f = make({
      version: 2,
      sessionOptionsImpl: () => optionsPayload(2, [
        { id: "model", currentValue: "x", values: ["x", "y"] },
        { id: "reasoning", currentValue: "low", values: ["low", "high"] },
      ]),
      newSessionImpl: (params) => {
        const valueOf = (id: string, fallback: string) =>
          params.configOptions?.find((entry) => entry.configId === id)?.value ?? fallback;
        return newSessionResponse(2, [
          { id: "model", currentValue: valueOf("model", "x"), values: ["x", "y"] },
          { id: "reasoning", currentValue: valueOf("reasoning", "low"), values: ["low", "high"] },
        ]);
      },
    });
    await f.chat.start();
    await settle();
    await f.chat.setOption("reasoning", "high");
    await f.chat.setOption("model", "y");
    await f.chat.prompt("hi");
    assert.deepEqual(f.newSessionCalls[0]?.configOptions, [
      { configId: "model", value: "y" },
      { configId: "reasoning", value: "high" },
    ]);
    assert.equal(f.setConfigOptionCalls.length, 0);
    assert.equal(f.promptCalls.length, 1);
    const view = configs(f.chat.sessionOptions());
    assert.deepEqual(view?.options.map((option) => [option.id, option.currentValue]), [
      ["model", "y"],
      ["reasoning", "high"],
    ]);
  });

  it("an agent-ignored initial pick goes through set_config_option with rollback and onOptionError (v1 and v2)", async () => {
    for (const version of [1, 2] as const) {
      const f = make({
        version,
        sessionOptionsImpl: () => optionsPayload(version, [{ id: "model", currentValue: "x", values: ["x", "y"] }]),
        newSessionImpl: () => newSessionResponse(version, [{ id: "model", currentValue: "x", values: ["x", "y"] }]),
        setConfigOptionImpl: () => { throw new RequestError(-32003, "agent refused"); },
      });
      await f.chat.start();
      await settle();
      await f.chat.setOption("model", "y");
      await f.chat.prompt("hi");
      assert.equal(f.newSessionCalls[0]?.configOptions?.length, 1);
      assert.deepEqual(
        f.setConfigOptionCalls.map((params) => [params.configId, params.value]),
        [["model", "y"]],
      );
      assert.deepEqual(f.optionErrors, [{ configId: "model", reason: "agent refused" }]);
      assert.equal(configs(f.chat.sessionOptions())?.options[0]?.currentValue, "x", "rolled back to authoritative");
      assert.equal(
        f.persisted.some((view) =>
          view.source === "configOptions"
          && view.options.some((option) => option.id === "model" && option.currentValue === "y")),
        false,
        "the optimistic pick is never persisted",
      );
      assert.equal(f.promptCalls.length, 1, "the prompt still goes out");
    }
  });

  it("sends every pick in pick order to an agent without the capability, even one already in effect", async () => {
    const specs = [{ id: "model", currentValue: "x" }, { id: "effort", currentValue: "x" }];
    const f = make({ sessionOptionsCapability: false, newSessionImpl: () => newSessionResponse(1, specs) });
    await f.chat.start();
    await f.chat.setOption("effort", "y");
    await f.chat.setOption("model", "x");
    await f.chat.prompt("hi");
    assert.deepEqual(
      f.setConfigOptionCalls.map((params) => [params.configId, params.value]),
      [["effort", "y"], ["model", "x"]],
    );
  });

  it("sends a pick again when an earlier pick of the same send reset it (v1 and v2)", async () => {
    for (const version of [1, 2] as const) {
      const payload = (model: string, effort: string) =>
        [{ id: "model", currentValue: model }, { id: "effort", currentValue: effort }];
      const f = make({
        version,
        sessionOptionsImpl: () => optionsPayload(version, payload("x", "x")),
        // The agent takes the effort but not the model.
        newSessionImpl: () => newSessionResponse(version, payload("x", "y")),
        // Setting the model resets the effort.
        setConfigOptionImpl: (params) =>
          optionsPayload(version, params.configId === "model" ? payload("y", "x") : payload("y", "y")),
      });
      await f.chat.start();
      await settle();
      await f.chat.setOption("model", "y");
      await f.chat.setOption("effort", "y");
      await f.chat.prompt("hi");
      assert.deepEqual(
        f.setConfigOptionCalls.map((params) => [params.configId, params.value]),
        [["model", "y"], ["effort", "y"]],
      );
      assert.deepEqual(configs(f.chat.sessionOptions())?.options.map((option) => option.currentValue), ["y", "y"]);
    }
  });

  it("a pick changed while session/new is in flight applies the latest value through set_config_option (v1 and v2)", async () => {
    for (const version of [1, 2] as const) {
      const gate = deferred<NewSessionResult>();
      const f = make({
        version,
        sessionOptionsImpl: () => optionsPayload(version, [{ id: "model", currentValue: "x", values: ["x", "y"] }]),
        newSessionImpl: () => gate.promise,
        setConfigOptionImpl: (params) => optionsPayload(version, [{
          id: "model",
          currentValue: String(params.value),
          values: ["x", "y"],
        }]),
      });
      await f.chat.start();
      await settle();
      await f.chat.setOption("model", "y");
      const prompting = f.chat.prompt("hi");
      await until(() => f.newSessionCalls.length === 1, "session/new to start");
      assert.deepEqual(f.newSessionCalls[0]?.configOptions, [{ configId: "model", value: "y" }]);
      await f.chat.setOption("model", "x");
      gate.resolve(newSessionResponse(version, [{ id: "model", currentValue: "y", values: ["x", "y"] }]));
      await prompting;
      assert.deepEqual(
        f.setConfigOptionCalls.map((params) => [params.configId, params.value]),
        [["model", "x"]],
        "the in-flight change is applied after setup",
      );
      assert.equal(f.promptCalls.length, 1);
      assert.equal(configs(f.chat.sessionOptions())?.options[0]?.currentValue, "x");
    }
  });

  it("v1 legacy modes picks are never sent as configOptions and apply through set_mode", async () => {
    const f = make({
      version: 1,
      sessionOptionsImpl: () => legacyModes("m1"),
      newSessionImpl: () => ({ sessionId: "s1", ...legacyModes("m1") }),
      setModeImpl: () => {},
    });
    await f.chat.start();
    await settle();
    assert.equal(f.chat.sessionOptions()?.source, "modes");
    await f.chat.setOption("mode", "m2");
    await f.chat.prompt("hi");
    assert.equal(Object.hasOwn(f.newSessionCalls[0]!, "configOptions"), false);
    assert.deepEqual(f.setModeCalls, [{ sessionId: "s1", modeId: "m2" }]);
    assert.equal(f.setConfigOptionCalls.length, 0);
    const view = f.chat.sessionOptions();
    assert.ok(view?.source === "modes");
    assert.equal(view.currentId, "m2");
  });

  it("v1 legacy mode already in effect after session/new needs no set_mode", async () => {
    const f = make({
      version: 1,
      sessionOptionsImpl: () => legacyModes("m1"),
      newSessionImpl: () => ({ sessionId: "s1", ...legacyModes("m1") }),
      setModeImpl: () => {},
    });
    await f.chat.start();
    await settle();
    await f.chat.setOption("mode", "m1");
    await f.chat.prompt("hi");
    assert.equal(Object.hasOwn(f.newSessionCalls[0]!, "configOptions"), false);
    assert.equal(f.setModeCalls.length, 0);
  });

  it("a failed session/new keeps picks pending for the retry", async () => {
    let fail = true;
    const f = make({
      version: 1,
      sessionOptionsImpl: () => optionsPayload(1, [{ id: "model", currentValue: "x", values: ["x", "y"] }]),
      newSessionImpl: (params) => {
        if (fail) throw new Error("new-session-boom");
        const value = params.configOptions?.find((entry) => entry.configId === "model")?.value ?? "x";
        return newSessionResponse(1, [{ id: "model", currentValue: value, values: ["x", "y"] }]);
      },
    });
    await f.chat.start();
    await settle();
    await f.chat.setOption("model", "y");
    await assert.rejects(() => f.chat.prompt("first"), /new-session-boom/);
    assert.equal(f.setConfigOptionCalls.length, 0);
    fail = false;
    await f.chat.prompt("retry");
    assert.equal(f.newSessionCalls.length, 2);
    assert.deepEqual(f.newSessionCalls[0]?.configOptions, [{ configId: "model", value: "y" }]);
    assert.deepEqual(f.newSessionCalls[1]?.configOptions, [{ configId: "model", value: "y" }]);
    assert.equal(f.setConfigOptionCalls.length, 0, "the retry's session/new applied the retained pick");
    assert.equal(f.promptCalls.length, 1);
  });
});
