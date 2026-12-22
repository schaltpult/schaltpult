// Characterisation for CORE-7: row ids, queue ids and interaction order draw
// from ONE aggregate counter, so their numbers interleave across all three
// users. Recorded against the pre-extraction aggregate.

import assert from "node:assert/strict";
import type { ChildProcess } from "node:child_process";
import { createChatAggregate } from "../src/chat/chatAggregate.js";
import type { ChatAggregate, ChatAggregateDeps, ChatConnection, ChatHooks, OutEnvelope } from "../src/chat/chatTypes.js";
import type { InitializeResult, PeerCapabilities } from "../src/connection/initializeTypes.js";
import type { AcpPeer, NewSessionResult, PromptParams, PromptResult } from "../src/protocol/peer.js";
import type { AgentDefinition } from "../src/connection/spawnTypes.js";
import { fakeSpawned } from "./support/fakeSpawned.js";
import { deferred, type Deferred } from "./support/deferred.js";
import { until } from "./support/ticks.js";
import type { Log } from "../src/util/log.js";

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

const noopLog: Log = { error: () => {}, warn: () => {}, info: () => {}, debug: () => {} };

function makeFixture(): { chat: ChatAggregate; hooks: () => ChatHooks; prompts: Array<Deferred<PromptResult>> } {
  const prompts: Array<Deferred<PromptResult>> = [];
  let hooks!: ChatHooks;
  const peer: AcpPeer = {
    protocolVersion: 1,
    signal: new AbortController().signal,
    closed: new Promise<void>(() => {}),
    initialize: async (): Promise<InitializeResult> => ({
      protocolVersion: 1,
      agentInfo: { name: "fake", version: "1" },
      capabilities: CAPABILITIES,
      authMethods: [],
    }),
    newSession: async (): Promise<NewSessionResult> => ({ sessionId: "s1" }),
    openSession: async () => ({}),
    listSessions: async () => ({ sessions: [] }),
    closeSession: async () => {},
    forkSession: async () => "s1-fork",
    rewindSession: async () => {},
    setTitle: async (_sessionId, title) => title,
    prompt: (params: PromptParams): Promise<PromptResult> => {
      void params;
      const pending = deferred<PromptResult>();
      prompts.push(pending);
      return pending.promise;
    },
    cancel: async () => {},
    setConfigOption: async () => ({}),
    sessionOptions: async () => ({}),
    authenticate: async () => {},
    authStatus: async () => ({ state: "unknown" }),
    logout: async () => {},
    close: () => {},
  };
  const definition: AgentDefinition = { command: "fake", protocol: "v1" };
  const deps: ChatAggregateDeps = {
    spawnAgent: () => fakeSpawned(),
    createConnection: (_child: ChildProcess, connectionHooks: ChatHooks): ChatConnection => {
      hooks = connectionHooks;
      return { peer, close: () => {} };
    },
    initialize: (connectionPeer) => connectionPeer.initialize(),
    isAuthIntent: () => false,
    isAuthRequired: () => false,
    log: noopLog,
    emit: (_envelope: OutEnvelope) => {},
    onStateChange: () => {},
  };
  const chat = createChatAggregate({ agentDefinition: definition, cwd: "/ws", chatId: "counter-char", deps });
  return { chat, hooks: () => hooks, prompts };
}

describe("chat interaction counter characterisation (CORE-7)", () => {
  const open: ChatAggregate[] = [];
  afterEach(async () => {
    while (open.length > 0) await open.pop()!.dispose();
  });

  it("row ids, queue ids and interaction order share one counter", async () => {
    const f = makeFixture();
    open.push(f.chat);
    await f.chat.start();
    const turn = f.chat.prompt("first");
    await until(() => f.prompts.length === 1);

    const firstQueued = f.chat.enqueuePrompt("queued one");
    assert.deepEqual(firstQueued.items.map((item) => item.id), ["queued-1"]);

    f.hooks().registerInteraction({
      kind: "permission",
      requestId: "req-p",
      title: "run",
      toolKind: "other",
      rawInput: "",
      locations: [],
      options: [{ optionId: "allow", name: "Allow", kind: "allow_once" }],
    });
    f.hooks().registerInteraction({
      kind: "elicitation",
      requestId: "req-e",
      mode: "form",
      message: "question",
      fields: [],
      required: [],
    });

    f.chat.appendNotice("a row");

    const secondQueued = f.chat.enqueuePrompt("queued two");
    assert.deepEqual(secondQueued.items.map((item) => item.id), ["queued-1", "queued-5"]);

    assert.deepEqual(
      f.chat.pendingInteractions().map((card) => ({ id: card.interactionId, order: card.interactionOrder })),
      [
        { id: "interaction-2", order: 2 },
        { id: "interaction-3", order: 3 },
      ],
    );
    const notice = f.chat.snapshot().items.find((item) => item.type === "notice");
    assert.equal(notice?.id, "notice-4");

    f.prompts[0]!.resolve({ accepted: {}, completion: "response", stopReason: "end_turn" });
    await turn;
  });
});
