// Scheduled messages on a real chat aggregate with an injected clock: when they
// are sent, when they join the queue, and when the host holds them. The rows of
// an earlier run come back without anything being sent.

import assert from "node:assert/strict";
import { createChatAggregate } from "../src/chat/chatAggregate.js";
import type {
  ChatAggregate,
  ChatAggregateDeps,
  ChatConnection,
  ChatHooks,
  OutEnvelope,
} from "../src/chat/chatTypes.js";
import type { AcpPeer, NewSessionResult, PromptParams, PromptResult } from "../src/protocol/peer.js";
import type { ProtocolVersion } from "../src/domain/agentProtocol.js";
import type { PeerCapabilities } from "../src/connection/initializeTypes.js";
import type { InitializeResult } from "../src/connection/initializeTypes.js";
import type { AgentDefinition } from "../src/connection/spawnTypes.js";
import type { QueuedPromptProjection } from "../src/chat/promptQueue.js";
import { fakeSpawned } from "./support/fakeSpawned.js";
import { deferred, type Deferred } from "./support/deferred.js";
import { settle, until } from "./support/ticks.js";
import type { Log } from "../src/util/log.js";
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

type PromptCall = PromptParams & { deferred: Deferred<PromptResult> };

type Fixture = {
  chat: ChatAggregate;
  prompts: PromptCall[];
  queued: QueuedPromptProjection[];
  update(params: unknown): void;
  /** Move the wall clock, then let what waits for it run. */
  clock(ms: number): Promise<void>;
  order: string[];
};

const START = 1_800_000_000_000;
const MINUTE = 60_000;

function makeFixture(version: ProtocolVersion): Fixture {
  let now = START;
  let wake: { at: number; run(): void } | undefined;
  const order: string[] = [];
  const prompts: PromptCall[] = [];
  const queued: QueuedPromptProjection[] = [];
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
    newSession: async (): Promise<NewSessionResult> => ({ sessionId: "s1" }),
    openSession: async () => ({}),
    listSessions: async () => ({ sessions: [] }),
    closeSession: async () => {},
    forkSession: async () => "s1-fork",
    rewindSession: async () => {},
    setTitle: async (_sessionId, title) => title,
    prompt: (params) => {
      const pending = deferred<PromptResult>();
      order.push("prompt");
      prompts.push({ ...params, deferred: pending });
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
  const definition: AgentDefinition = { command: "fake", protocol: version === 2 ? "v2" : "v1" };
  const deps: ChatAggregateDeps = {
    spawnAgent: () => fakeSpawned(),
    createConnection: (_child, chatHooks): ChatConnection => {
      hooks = chatHooks;
      return { peer, close: () => {} };
    },
    initialize: (connectionPeer) => connectionPeer.initialize(),
    isAuthIntent: () => false,
    isAuthRequired: () => false,
    log: collectLog(() => {}),
    emit: (_envelope: OutEnvelope) => {},
    onStateChange: () => {},
    now: () => now,
    wakeAfter: (ms, run) => {
      const entry = { at: now + ms, run };
      wake = entry;
      return () => { if (wake === entry) wake = undefined; };
    },
    beforeHandOver: async (text) => { order.push(`saved copy without ${text}`); await settle(); },
    onQueuedChange: (projection) => queued.push(projection),
  };
  const chat = createChatAggregate({ agentDefinition: definition, cwd: "/ws", chatId: `chat-later-v${version}`, deps });
  return { chat, prompts, queued, update: (params) => hooks.onUpdate(params), order,
    async clock(ms) {
      now += ms;
      while (wake !== undefined && wake.at <= now) {
        const due = wake;
        wake = undefined;
        due.run();
      }
      for (let i = 0; i < 10; i += 1) await settle();
    },
  };
}

const promptText = (call: PromptCall): string =>
  call.prompt
    .filter((block) => block.type === "text")
    .map((block) => (block as { text?: string }).text ?? "")
    .join("");

function settleTurn(f: Fixture, version: ProtocolVersion, promptIndex: number, outcome: "end_turn" | "cancelled" = "end_turn"): void {
  const call = f.prompts[promptIndex];
  assert.ok(call, `prompt ${promptIndex} exists`);
  if (version === 1) {
    call.deferred.resolve({ accepted: {}, completion: "response", stopReason: outcome });
  } else {
    call.deferred.resolve({ accepted: { messageId: `m${promptIndex}` }, completion: "state" });
    f.update({
      sessionId: "s1",
      update: { kind: "foregroundState", state: "idle", stopReason: outcome },
    });
  }
}


for (const version of [1, 2] as const) describe(`scheduled messages (v${version})`, () => {
  const rows = (f: Fixture) => f.chat.queuedProjection().items.map(({ preview, state, held }) => [preview, state, held]);

  it("sends a due message to an idle chat as a prompt, and takes it out of the saved copy first", async () => {
    const f = makeFixture(version);
    await f.chat.start();
    f.chat.schedulePrompt("later", undefined, START + 10 * MINUTE);
    assert.equal(f.chat.queuedProjection().count, 0, "it does not count as queued");
    assert.deepEqual(f.chat.unsentRows(), [{ text: "later", sendAt: START + 10 * MINUTE }]);
    await f.clock(9 * MINUTE);
    assert.equal(f.prompts.length, 0);
    await f.clock(MINUTE);
    assert.deepEqual(f.prompts.map(promptText), ["later"]);
    assert.deepEqual(f.order, ["saved copy without later", "prompt"]);
    assert.deepEqual(f.chat.unsentRows(), []);
    settleTurn(f, version, 0);
    await f.chat.close();
  });

  it("does not hold up the queue, and becomes a queued row when the chat is busy", async () => {
    const f = makeFixture(version);
    await f.chat.start();
    const turn = f.chat.prompt("turn");
    await until(() => f.prompts.length === 1);
    f.chat.schedulePrompt("later", undefined, START + MINUTE);
    f.chat.enqueuePrompt("queued");
    await f.clock(MINUTE);
    assert.deepEqual(rows(f), [["queued", undefined, undefined], ["later", undefined, undefined]]);
    settleTurn(f, version, 0);
    await turn;
    await until(() => f.prompts.length === 2);
    settleTurn(f, version, 1);
    await until(() => f.prompts.length === 3);
    assert.deepEqual(f.prompts.map(promptText), ["turn", "queued", "later"]);
    settleTurn(f, version, 2);
    await f.chat.close();
  });

  it("holds a message that is more than 15 minutes late until it gets a new time", async () => {
    const f = makeFixture(version);
    await f.chat.start();
    f.chat.schedulePrompt("later", undefined, START + MINUTE);
    await f.clock(17 * MINUTE);
    assert.equal(f.prompts.length, 0);
    assert.deepEqual(rows(f), [["later", "scheduled", "late"]]);
    assert.equal(f.chat.queuedProjection().lastDelta, "schedule-late");
    const { id } = f.chat.queuedProjection().items[0]!;
    assert.equal(f.chat.updateScheduled(id, { text: "changed" }), true);
    assert.deepEqual(rows(f), [["changed", "scheduled", "late"]], "another text is not a new time");
    f.chat.updateScheduled(id, { sendAt: START + 20 * MINUTE });
    await f.clock(3 * MINUTE);
    assert.deepEqual(f.prompts.map(promptText), ["changed"]);
    settleTurn(f, version, 0);
    await f.chat.close();
  });

  it("rows of an earlier run come back paused and held, and only the user sends them", async () => {
    const f = makeFixture(version);
    await f.chat.start();
    f.chat.restoreUnsent([{ text: "one", missing: 2 }, { text: "later", sendAt: START + MINUTE }]);
    await f.clock(2 * MINUTE);
    assert.equal(f.prompts.length, 0);
    const { items, paused } = f.chat.queuedProjection();
    assert.equal(paused, true);
    assert.deepEqual(rows(f), [["one", undefined, undefined], ["later", "scheduled", "restart"]]);
    assert.equal(items[0]!.missingAttachments, 2);
    assert.equal(f.chat.sendScheduled(items[1]!.id), true);
    await until(() => f.prompts.length === 1);
    assert.equal(promptText(f.prompts[0]!), "later");
    settleTurn(f, version, 0);
    for (let i = 0; i < 10; i += 1) await settle();
    assert.deepEqual(rows(f), [["one", undefined, undefined]], "the paused row still waits");
    f.chat.resumeQueue();
    await until(() => f.prompts.length === 2);
    assert.equal(promptText(f.prompts[1]!), "one");
    settleTurn(f, version, 1);
    await f.chat.close();
  });

  it("a due message joins a paused queue and waits there", async () => {
    const f = makeFixture(version);
    await f.chat.start();
    f.chat.restoreUnsent([{ text: "one" }]);
    f.chat.schedulePrompt("later", undefined, START + MINUTE);
    await f.clock(MINUTE);
    assert.equal(f.prompts.length, 0);
    assert.deepEqual(rows(f), [["one", undefined, undefined], ["later", undefined, undefined]]);
    await f.chat.close();
  });

  it("can be cancelled", async () => {
    const f = makeFixture(version);
    await f.chat.start();
    f.chat.schedulePrompt("later", undefined, START + MINUTE);
    f.chat.removeQueued(f.chat.queuedProjection().items[0]!.id);
    await f.clock(2 * MINUTE);
    assert.equal(f.prompts.length, 0);
    assert.deepEqual(rows(f), []);
    await f.chat.close();
  });
});
