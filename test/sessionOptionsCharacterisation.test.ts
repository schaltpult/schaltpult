// 8D3 (R-1) characterisation: the pre-move session-option/command cache arms
// that the existing aggregate/option/command tests and the 8A golden never
// execute. Recorded against the UNCHANGED aggregate before the
// sessionOptionsCache move; the assertions pin observable facts only (views,
// results, wire calls), so the same file must stay green after the move.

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
import type { SessionOptionsView } from "../src/domain/acpProjection.js";
import type { AcpPeer, NewSessionResult, PromptParams, PromptResult } from "../src/protocol/peer.js";
import type { PeerCapabilities } from "../src/connection/initializeTypes.js";
import type { AgentDefinition } from "../src/connection/spawnTypes.js";
import { fakeSpawned } from "./support/fakeSpawned.js";
import { deferred } from "./support/deferred.js";
import { type Log } from "../src/util/log.js";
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
  version?: 1 | 2;
  newSession?: () => NewSessionResult;
  setConfigOption?: (params: unknown) => Promise<{ configOptions?: unknown }> | { configOptions?: unknown };
};

type Fixture = {
  chat: ChatAggregate;
  hooks(): ChatHooks;
  peer: AcpPeer;
  prompts: PromptParams[];
  views: SessionOptionsView[];
  metaCount(): number;
  logs: string[];
};

const legacyModes = () => ({
  currentModeId: "m1",
  availableModes: [{ id: "m1", name: "Plan" }, { id: "m2", name: "Code" }],
});

function makeFixture(options: FixtureOptions = {}): Fixture {
  const version = options.version ?? 1;
  const prompts: PromptParams[] = [];
  const views: SessionOptionsView[] = [];
  const logs: string[] = [];
  let metas = 0;
  let hooks!: ChatHooks;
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
    newSession: async (): Promise<NewSessionResult> =>
      options.newSession?.() ?? { sessionId: "s1" },
    openSession: async () => ({}),
    listSessions: async () => ({ sessions: [] }),
    closeSession: async () => {},
    forkSession: async () => "s1-fork",
    rewindSession: async () => {},
    setTitle: async (_sessionId, title) => title,
    prompt: async (params): Promise<PromptResult> => {
      prompts.push(params);
      return { accepted: {}, completion: "response", stopReason: "end_turn" };
    },
    cancel: async () => {},
    setConfigOption: async (params) => options.setConfigOption?.(params) ?? {},
    sessionOptions: async () => ({}),
    authenticate: async () => {},
    authStatus: async () => ({ state: "unknown" }),
    logout: async () => {},
    close: () => {},
  };
  const definition: AgentDefinition = { command: "fake", protocol: version === 2 ? "v2" : "v1" };
  const deps: ChatAggregateDeps = {
    spawnAgent: () => fakeSpawned(),
    createConnection: (_child: ChildProcess, connectionHooks: ChatHooks): ChatConnection => {
      hooks = connectionHooks;
      return { peer, close: () => {} };
    },
    initialize: (connectionPeer) => connectionPeer.initialize(),
    isAuthIntent: () => false,
    isAuthRequired: () => false,
    log: collectLog(line => logs.push(line)),
    emit: (_envelope: OutEnvelope) => {},
    onStateChange: () => {},
    onSessionOptions: (view) => views.push(view),
    onSessionInfo: (info) => { if (info.meta) metas += 1; },
  };
  const chat = createChatAggregate({ agentDefinition: definition, cwd: "/ws", chatId: "options-char", deps });
  return { chat, hooks: () => hooks, peer, prompts, views, metaCount: () => metas, logs };
}

describe("session option cache characterisation (8D3)", () => {
  const open: ChatAggregate[] = [];
  const make = (options?: FixtureOptions): Fixture => {
    const fixture = makeFixture(options);
    open.push(fixture.chat);
    return fixture;
  };
  afterEach(async () => {
    while (open.length > 0) await open.pop()!.dispose();
  });

  it("refuses the legacy mode pick when the connection advertises no setMode", async () => {
    const f = make({ version: 1, newSession: () => ({ sessionId: "s1", modes: legacyModes() }) });
    await f.chat.start();
    await f.chat.prompt("hello");
    assert.equal(f.chat.sessionOptions()?.source, "modes");

    const result = await f.chat.setOption("mode", "m2");
    assert.deepEqual(result, { ok: false, reason: "modes are not supported by this connection" });
    const view = f.chat.sessionOptions();
    assert.ok(view?.source === "modes");
    assert.equal(view.currentId, "m1", "a refused pick never moves the mode");
  });

  it("keeps the mode view when set_mode loses ownership mid-flight", async () => {
    const f = make({ version: 1, newSession: () => ({ sessionId: "s1", modes: legacyModes() }) });
    await f.chat.start();
    await f.chat.prompt("hello");

    const pick = deferred<void>();
    const started = deferred<void>();
    f.peer.setMode = () => { started.resolve(); return pick.promise; };
    const pending = f.chat.setOption("mode", "m2");
    await started.promise;
    await f.chat.dispose();
    pick.resolve();
    assert.deepEqual(await pending, { ok: false, reason: "chat is not ready" });
    const view = f.chat.sessionOptions();
    assert.ok(view?.source === "modes");
    assert.equal(view.currentId, "m1", "the unconfirmed mode pick rolls back");
  });

  it("refuses every pick while no generation exists", async () => {
    const f = make();
    assert.deepEqual(await f.chat.setOption("model", "y"), { ok: false, reason: "chat is not ready" });
  });
});
