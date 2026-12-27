// Scheduled messages on a real chat aggregate with an injected clock: when they
// are sent, when they join the queue, and when the host holds them. The rows of
// an earlier run come back without anything being sent.

import assert from "node:assert/strict";
import { deliverV1 } from "./support/v1Updates.js";
import { RequestError } from "@agentclientprotocol/sdk/unstable";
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
  sessionOptions: false, authStatus: false, authLogout: false, quota: false,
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
    quotaStatus: async () => ({ pools: [] }),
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
  return { chat, prompts, queued, update: (params) => deliverV1(hooks, params), order,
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
    f.chat.schedulePrompt({ text: "later" }, START + 10 * MINUTE);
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
    f.chat.schedulePrompt({ text: "later" }, START + MINUTE);
    f.chat.enqueuePrompt({ text: "queued" });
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
    f.chat.schedulePrompt({ text: "later" }, START + MINUTE);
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
    assert.equal(f.chat.sendWaiting(items[1]!.id), true);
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
    f.chat.schedulePrompt({ text: "later" }, START + MINUTE);
    await f.clock(MINUTE);
    assert.equal(f.prompts.length, 0);
    assert.deepEqual(rows(f), [["one", undefined, undefined], ["later", undefined, undefined]]);
    await f.chat.close();
  });

  it("can be cancelled", async () => {
    const f = makeFixture(version);
    await f.chat.start();
    f.chat.schedulePrompt({ text: "later" }, START + MINUTE);
    f.chat.removeQueued(f.chat.queuedProjection().items[0]!.id);
    await f.clock(2 * MINUTE);
    assert.equal(f.prompts.length, 0);
    assert.deepEqual(rows(f), []);
    await f.chat.close();
  });
});

const RESET = START + 60 * MINUTE;
const limitError = (resetsAt: string | undefined = new Date(RESET).toISOString()): RequestError =>
  new RequestError(-32003, "5-hour limit reached", resetsAt === undefined ? undefined : { poolId: "plan", resetsAt });

for (const version of [1, 2] as const) describe(`usage limit (v${version})`, () => {
  const texts = (f: Fixture): string[] => f.prompts.map(promptText);
  const notices = (f: Fixture): string[] => f.chat.snapshot().items.flatMap(item => item.type === "notice" ? [item.text] : []);

  /** The turn of prompt `index` stops at the limit after the agent began. */
  async function stopAtLimit(f: Fixture, index: number, resetsAt?: string | null, done = () => f.chat.queuedProjection().limit !== undefined): Promise<void> {
    const error = resetsAt === null ? new RequestError(-32003, "limit") : limitError(resetsAt);
    if (version === 1) {
      f.chat.appendNotice("the agent did something");
      f.prompts[index]!.deferred.reject(error);
    } else {
      f.prompts[index]!.deferred.resolve({ accepted: { messageId: `m${index}` }, completion: "state" });
      for (let i = 0; i < 5; i += 1) await settle();
      f.update({
        sessionId: "s1",
        update: { kind: "foregroundState", state: "idle", stopReason: "error", error: { code: error.code, message: error.message, data: error.data } },
      });
    }
    await until(done);
  }

  async function atLimit(resetsAt?: string | null): Promise<Fixture> {
    const f = makeFixture(version);
    await f.chat.start();
    const turn = f.chat.prompt("work");
    await until(() => f.prompts.length === 1);
    await stopAtLimit(f, 0, resetsAt);
    await turn;
    return f;
  }

  it("offers to go on after the reset, and does so before the queued messages", async () => {
    const f = makeFixture(version);
    await f.chat.start();
    const turn = f.chat.prompt("work");
    await until(() => f.prompts.length === 1);
    f.chat.enqueuePrompt({ text: "queued" });
    await stopAtLimit(f, 0);
    await turn;
    const { limit, paused } = f.chat.queuedProjection();
    assert.equal(paused, true, "the queue would run into the same limit");
    assert.equal(limit?.resetsAt, RESET);
    assert.ok(limit!.continueAt! >= RESET + MINUTE && limit!.continueAt! < RESET + 2 * MINUTE);
    assert.equal(notices(f).filter(text => text.includes("has reached a usage limit")).length, 1);
    assert.equal(f.chat.continueAfterLimit(), true);
    assert.equal(f.chat.queuedProjection().limit, undefined);
    assert.equal(f.chat.continueAfterLimit(), false, "a second tab changes nothing");
    await f.clock(60 * MINUTE);
    assert.deepEqual(texts(f), ["work"], "not before the reset");
    await f.clock(2 * MINUTE);
    assert.deepEqual(texts(f), ["work", "Continue where you left off."]);
    settleTurn(f, version, 1);
    await until(() => f.prompts.length === 3);
    assert.equal(texts(f)[2], "queued");
    settleTurn(f, version, 2);
    await f.chat.close();
  });

  it("offers again when the limit still holds, and keeps the queue waiting", async () => {
    const f = await atLimit();
    f.chat.continueAfterLimit();
    await f.clock(62 * MINUTE);
    assert.equal(f.prompts.length, 2);
    f.chat.enqueuePrompt({ text: "queued" });
    await stopAtLimit(f, 1, new Date(START + 180 * MINUTE).toISOString());
    for (let i = 0; i < 10; i += 1) await settle();
    assert.equal(f.chat.queuedProjection().limit?.resetsAt, START + 180 * MINUTE);
    assert.equal(f.prompts.length, 2, "nothing goes out by itself");
    await f.chat.close();
  });

  it("goes on by itself when the chat is set to, and asks again after three limits in a row", async () => {
    const f = makeFixture(version);
    await f.chat.start();
    f.chat.setAutoContinue("short");
    assert.equal(f.chat.queuedProjection().autoContinue, "short");
    const turn = f.chat.prompt("work");
    await until(() => f.prompts.length === 1);
    const waits = () => f.chat.queuedProjection().items.some(({ state }) => state === "scheduled");
    for (const hit of [0, 1]) {
      await stopAtLimit(f, hit, new Date(START + 60 * MINUTE * (hit + 1)).toISOString(), waits);
      assert.equal(f.chat.queuedProjection().limit, undefined, "no question");
      await f.clock(63 * MINUTE);
      await until(() => f.prompts.length === hit + 2);
    }
    await turn;
    await stopAtLimit(f, 2, new Date(START + 200 * MINUTE).toISOString());
    assert.equal(waits(), false, "the third one asks");
    f.chat.setAutoContinue("short");
    assert.equal(waits(), true, "setting it again takes the open offer");
    await f.chat.close();
  });

  it("goes on by itself after a weekly limit only with \"Any limit\"", async () => {
    const week = new Date(START + 7 * 24 * 60 * MINUTE).toISOString();
    const f = makeFixture(version);
    await f.chat.start();
    f.chat.setAutoContinue("short");
    const turn = f.chat.prompt("work");
    await until(() => f.prompts.length === 1);
    await stopAtLimit(f, 0, week);
    await turn;
    assert.equal(f.chat.queuedProjection().items.length, 0);
    f.chat.setAutoContinue("any");
    assert.equal(f.chat.queuedProjection().items.length, 1);
    assert.equal(f.chat.queuedProjection().limit, undefined);
    await f.chat.close();
  });

  it("needs a time from the user when the agent named none, or one that cannot be read", async () => {
    for (const reset of [null, "at some point"]) {
      const f = await atLimit(reset);
      assert.deepEqual(f.chat.queuedProjection().limit, {});
      assert.equal(f.chat.continueAfterLimit(), false);
      assert.equal(f.chat.continueAfterLimit(START + 5 * MINUTE), true);
      await f.clock(5 * MINUTE);
      assert.equal(texts(f)[1], "Continue where you left off.");
      await f.chat.close();
    }
  });

  it("goes away when dismissed, and when another message is sent", async () => {
    const f = await atLimit();
    assert.equal(f.chat.dismissLimit(), true);
    assert.equal(f.chat.dismissLimit(), false);
    assert.equal(f.chat.queuedProjection().limit, undefined);
    await f.chat.close();
    const g = await atLimit();
    void g.chat.prompt("something else");
    await until(() => g.prompts.length === 2);
    assert.equal(g.chat.queuedProjection().limit, undefined);
    settleTurn(g, version, 1);
    await g.chat.close();
  });

  it("goes on at once when the offer is taken long after the reset", async () => {
    const f = await atLimit();
    await f.clock(300 * MINUTE);
    assert.equal(f.chat.continueAfterLimit(), true);
    await f.clock(1_000);
    assert.equal(texts(f)[1], "Continue where you left off.");
    settleTurn(f, version, 1);
    await f.chat.close();
  });

  it("Send now on the waiting row also lets the queue go on", async () => {
    const f = makeFixture(version);
    await f.chat.start();
    void f.chat.prompt("work");
    await until(() => f.prompts.length === 1);
    f.chat.enqueuePrompt({ text: "queued" });
    await stopAtLimit(f, 0);
    f.chat.continueAfterLimit();
    const row = f.chat.queuedProjection().items.find(item => item.state === "scheduled")!;
    assert.equal(f.chat.sendWaiting(row.id), true);
    await until(() => f.prompts.length === 2);
    assert.equal(texts(f)[1], "Continue where you left off.");
    assert.equal(f.chat.queuedProjection().paused, undefined);
    settleTurn(f, version, 1);
    await until(() => f.prompts.length === 3);
    await f.chat.close();
  });

  it("sends the same message again when the agent never began", async () => {
    const f = makeFixture(version);
    await f.chat.start();
    const turn = f.chat.prompt("work").catch((error: unknown) => error);
    await until(() => f.prompts.length === 1);
    f.prompts[0]!.deferred.reject(limitError());
    const outcome = await turn;
    // v2 says that the message was not inserted; v1 only that the turn ended.
    assert.equal(outcome instanceof RequestError, version === 2);
    assert.equal(f.chat.continueAfterLimit(), true);
    await f.clock(62 * MINUTE);
    assert.deepEqual(texts(f), ["work", "work"]);
    await f.chat.close();
  });
});
