// Extracted from ./sessionOptionsCharacterisation.test.ts by scripts/extract-r-tests.mjs — R-bucket tests only.
// Review, then: node scripts/test-tiers.mjs archive --bucket R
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

const v2Select = (currentValue: string) => ({
  configId: "mode",
  name: "Mode",
  type: "select",
  currentValue,
  options: [{ value: "ask", name: "Ask" }, { value: "code", name: "Code" }],
});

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
    prompt: async (params): Promise<PromptResult> => {
      prompts.push(params);
      return { accepted: {}, completion: "response", stopReason: "end_turn" };
    },
    cancel: async () => {},
    setConfigOption: async (params) => options.setConfigOption?.(params) ?? {},
    authenticate: async () => {},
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
    log: (line) => logs.push(line),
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

  it("applies a normalized v2 config_option_update and ignores a kept mode patch", async () => {
    const f = make({ version: 2, newSession: () => ({ sessionId: "s1", configOptions: [v2Select("ask")] }) });
    await f.chat.start();
    await f.chat.prompt("hello");
    assert.equal(f.chat.sessionOptions()?.source, "configOptions");

    f.hooks().onUpdate({
      sessionId: "s1",
      update: { kind: "options", configOptions: { kind: "set", value: [v2Select("code")] }, currentModeId: { kind: "keep" } },
    });
    const replaced = f.chat.sessionOptions();
    assert.ok(replaced?.source === "configOptions");
    assert.equal(replaced.options[0]?.currentValue, "code", "the normalized config options replace the view");

    const before = f.chat.sessionOptions();
    f.hooks().onUpdate({
      sessionId: "s1",
      update: { kind: "options", configOptions: { kind: "keep" }, currentModeId: { kind: "set", value: "legacy" } },
    });
    f.hooks().onUpdate({
      sessionId: "s1",
      update: { kind: "options", configOptions: { kind: "keep" }, currentModeId: { kind: "keep" } },
    });
    assert.deepEqual(f.chat.sessionOptions(), before, "configOptions stay authoritative over legacy mode patches");
  });

  it("applies a v2 set_config_option response array and folds locally without one", async () => {
    const f = make({
      version: 2,
      newSession: () => ({ sessionId: "s1", configOptions: [v2Select("ask")] }),
      setConfigOption: (params) => ({
        configOptions: [v2Select((params as { value: string }).value)],
      }),
    });
    await f.chat.start();
    await f.chat.prompt("hello");

    assert.deepEqual(await f.chat.setOption("mode", "code"), { ok: true });
    let view = f.chat.sessionOptions();
    assert.ok(view?.source === "configOptions");
    assert.equal(view.options[0]?.currentValue, "code", "the echoed v2 list replaces the view");

    f.peer.setConfigOption = async () => ({});
    assert.deepEqual(await f.chat.setOption("mode", "ask"), { ok: true });
    view = f.chat.sessionOptions();
    assert.ok(view?.source === "configOptions");
    assert.equal(view.options[0]?.currentValue, "ask", "without an echoed list the pick folds into the view");
    assert.equal(f.metaCount() >= 2, true, "each applied pick pushes the meta seam");
  });

  it("keeps the last authoritative view when set_config_option loses ownership mid-flight", async () => {
    const f = make({
      version: 1,
      newSession: () => ({
        sessionId: "s1",
        configOptions: [{
          id: "model", name: "Model", type: "select", currentValue: "x",
          options: [{ value: "x", name: "Small" }, { value: "y", name: "Large" }],
        }],
      }),
    });
    await f.chat.start();
    await f.chat.prompt("hello");

    const first = deferred<{ configOptions?: unknown }>();
    const started = deferred<void>();
    f.peer.setConfigOption = () => { started.resolve(); return first.promise; };
    const one = f.chat.setOption("model", "y");
    await started.promise;
    const two = f.chat.setOption("model", "x");
    await f.chat.dispose();
    first.resolve({});
    assert.deepEqual(await one, { ok: false, reason: "chat is not ready" });
    assert.deepEqual(await two, { ok: false, reason: "chat is not ready" });
  });

  it("falls back to the local fold when a sessionless pick meets a session with no options", async () => {
    const f = make({
      version: 1,
      newSession: () => ({ sessionId: "s1" }),
      setConfigOption: () => ({}),
    });
    await f.chat.start();
    assert.deepEqual(await f.chat.setOption("model", "y"), { ok: true }, "the pick is recorded before the session");
    await f.chat.prompt("hello");
    assert.equal(f.prompts.length, 1, "the prompt still goes out");
    assert.deepEqual(f.chat.sessionOptions(), { source: "none" }, "no echoed options keeps the no-options view");
  });

  it("refuses a non-mode pick in a legacy modes session", async () => {
    const f = make({ version: 1, newSession: () => ({ sessionId: "s1", modes: legacyModes() }) });
    await f.chat.start();
    await f.chat.prompt("hello");
    assert.deepEqual(
      await f.chat.setOption("model", "y"),
      { ok: false, reason: "legacy modes expose a single mode picker" },
    );
  });
});
