// V9 P: prompt delivery rules without a real agent — a hand-built AcpPeer makes
// the one-in-flight send order, the v2 mid-turn drain, the echo-at-insertion
// buffer (and its bound) and the idempotency key observable frame by frame.

import assert from "node:assert/strict";
import { RequestError } from "@agentclientprotocol/sdk/unstable";
import { createChatAggregate } from "../src/chat/chatAggregate.js";
import type {
  ChatAggregate,
  ChatAggregateDeps,
  ChatConnection,
  ChatHooks,
  OutEnvelope,
  PromptSendOptions,
} from "../src/chat/chatTypes.js";
import type { AcpPeer, NewSessionResult, PromptParams, PromptResult } from "../src/protocol/peer.js";
import type { ProtocolVersion } from "../src/domain/agentProtocol.js";
import type { PeerCapabilities } from "../src/connection/initializeTypes.js";
import type { InitializeResult } from "../src/connection/initializeTypes.js";
import type { AgentDefinition } from "../src/connection/spawnTypes.js";
import type { QueuedPromptProjection } from "../src/chat/promptQueue.js";
import type { TimelineItem } from "../src/timeline/types.js";
import { messageText } from "../src/messages/catalog.js";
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

type Fixture = {
  chat: ChatAggregate;
  prompts: Array<PromptParams & { deferred: Deferred<PromptResult> }>;
  queued: QueuedPromptProjection[];
  envelopes: OutEnvelope[];
  logs: string[];
  restored: string[];
  dropped: string[];
  settled: Array<{ actionId: string; outcome: string }>;
  cancels: string[];
  update(params: unknown): void;
  rows(): TimelineItem[];
};

function makeFixture(
  version: ProtocolVersion,
  capabilities: PeerCapabilities = CAPABILITIES,
  extraDeps: Partial<ChatAggregateDeps> = {},
): Fixture {
  const prompts: Fixture["prompts"] = [];
  const queued: QueuedPromptProjection[] = [];
  const envelopes: OutEnvelope[] = [];
  const logs: string[] = [];
  const restored: string[] = [];
  const dropped: string[] = [];
  const settled: Fixture["settled"] = [];
  const cancels: string[] = [];
  let hooks!: ChatHooks;
  let initialized = false;
  const peer: AcpPeer = {
    protocolVersion: version,
    signal: new AbortController().signal,
    closed: new Promise<void>(() => {}),
    initialize: async (): Promise<InitializeResult> => ({
      protocolVersion: version,
      agentInfo: { name: "fake", version: "1" },
      capabilities,
      authMethods: [],
    }),
    newSession: async (): Promise<NewSessionResult> => {
      initialized = true;
      return { sessionId: "s1" };
    },
    openSession: async () => ({}),
    listSessions: async () => ({ sessions: [] }),
    closeSession: async () => {},
    forkSession: async () => "s1-fork",
    rewindSession: async () => {},
    setTitle: async (_sessionId, title) => title,
    prompt: (params) => {
      const pending = deferred<PromptResult>();
      prompts.push({ ...params, deferred: pending });
      return pending.promise;
    },
    cancel: async (sessionId) => { cancels.push(sessionId); },
    setConfigOption: async () => ({}),
    sessionOptions: async () => ({}),
    authenticate: async () => {},
    authStatus: async () => ({ state: "unknown" }),
    logout: async () => {},
    close: () => {},
  };
  const definition: AgentDefinition = { command: "fake", protocol: version === 2 ? "v2" : "v1" };
  const chat = createChatAggregate({
    agentDefinition: definition,
    cwd: "/ws",
    chatId: "chat-drain",
    deps: {
      spawnAgent: () => fakeSpawned(),
      createConnection: (_child, chatHooks): ChatConnection => {
        hooks = chatHooks;
        return { peer, close: () => {} };
      },
      initialize: (connectionPeer) => connectionPeer.initialize(),
      isAuthIntent: () => false,
      isAuthRequired: () => false,
      log: collectLog((line) => logs.push(line)),
      emit: (envelope) => envelopes.push(envelope),
      onStateChange: () => {},
      onQueuedChange: (projection) => queued.push(projection),
      onQueuedDeliveryFailure: (failure) => restored.push(failure.text),
      onQueuedItemDropped: (actionId) => dropped.push(actionId),
      onQueuedDeliverySettled: (settlement) => settled.push(settlement),
      ...extraDeps,
    },
  });
  return {
    chat,
    prompts,
    queued,
    envelopes,
    logs,
    restored,
    dropped,
    settled,
    cancels,
    update: (params) => hooks.onUpdate(params),
    rows: () => {
      assert.ok(initialized, "the session exists before any update");
      return chat.snapshot().items;
    },
  };
}

const users = (f: Fixture) => f.rows().filter((item) => item.type === "user") as Array<{ text: string }>;

function startPrompt(f: Fixture, text: string, options?: PromptSendOptions) {
  return f.chat.prompt(text, undefined, options);
}

const promptText = (call: Fixture["prompts"][number]): string =>
  call.prompt
    .filter((block) => block.type === "text")
    .map((block) => (block as { text?: string }).text ?? "")
    .join("");

function settleTurn(f: Fixture, stopReason: "end_turn" | "cancelled" = "end_turn"): void {
  f.update({
    sessionId: "s1",
    update: { kind: "foregroundState", state: "idle", stopReason },
  });
}

describe("v2 prompt delivery rules (V9)", () => {
  it("sends the next queued prompt only after the turn settles on v2", async () => {
    const f = makeFixture(2);
    await f.chat.start();
    const first = startPrompt(f, "first");
    await until(() => f.prompts.length === 1);
    assert.equal(f.chat.state().turn.phase, "running", "v2 starts the turn optimistically");
    f.chat.enqueuePrompt("second", undefined, "action-2", "key-second");
    for (let i = 0; i < 20; i += 1) await settle();
    assert.equal(f.prompts.length, 1, "one session/prompt in flight per chat");
    assert.equal(f.chat.queuedProjection().count, 1, "the queued item waits in the FIFO");
    assert.equal(f.chat.queuedProjection().items[0]!.state, undefined, "no handoff row while the turn runs");
    f.prompts[0]!.deferred.resolve({ accepted: { messageId: "m1" }, completion: "state" });
    await first;
    for (let i = 0; i < 20; i += 1) await settle();
    assert.equal(f.prompts.length, 1, "the prompt response alone never drains the queue");
    settleTurn(f);
    await until(() => f.prompts.length === 2);
    assert.equal(f.prompts[1]!.idempotencyKey, "key-second", "the queued item's stored key is sent");
    assert.equal(f.chat.queuedProjection().count, 0, "the shifted handoff row is not a queued row");
    f.prompts[1]!.deferred.resolve({ accepted: { messageId: "m2" }, completion: "state" });
  });

  it("queue mode: two queued prompts wait until settlement, then the first handoff leaves count 1 (§11.1)", async () => {
    const f = makeFixture(2);
    await f.chat.start();
    const first = startPrompt(f, "turn");
    await until(() => f.prompts.length === 1);
    f.chat.enqueuePrompt("q1", undefined, "act-q1");
    f.chat.enqueuePrompt("q2", undefined, "act-q2");
    const queued = f.chat.queuedProjection();
    assert.equal(queued.count, 2, "both queued rows count");
    assert.equal(queued.items.length, 2);
    assert.deepEqual(queued.items.map((item) => item.state), [undefined, undefined], "no row claims Sending now");
    for (let i = 0; i < 20; i += 1) await settle();
    assert.equal(f.prompts.length, 1, "neither queued message is sent mid-turn");

    f.prompts[0]!.deferred.resolve({ accepted: { messageId: "m0" }, completion: "state" });
    await first;
    settleTurn(f);
    await until(() => f.prompts.length === 2, "first queued item drains at settlement");
    const after = f.chat.queuedProjection();
    assert.equal(after.count, 1, "the handoff row is not counted; the second queued row is");
    assert.equal(after.items.length, 2);
    assert.equal(after.items[0]!.preview, "q1");
    assert.ok(after.items[0]!.state === "sent" || after.items[0]!.state === "delivering", "first is the handoff row");
    assert.equal(after.items[1]!.preview, "q2");
    assert.equal(after.items[1]!.state, undefined);
    f.prompts[1]!.deferred.resolve({ accepted: { messageId: "m1" }, completion: "state" });
    settleTurn(f, "cancelled");
    await until(() => f.prompts.length === 3, "second queued item drains at the next settlement");
    f.prompts[2]!.deferred.resolve({ accepted: { messageId: "m2" }, completion: "state" });
    await settle();
  });

  it("keeps the v1 drain waiting for the turn to settle", async () => {
    const f = makeFixture(1);
    await f.chat.start();
    const first = startPrompt(f, "first");
    await until(() => f.prompts.length === 1);
    f.chat.enqueuePrompt("second");
    for (let i = 0; i < 20; i += 1) await settle();
    assert.equal(f.prompts.length, 1, "v1 holds the queue while the turn runs");
    f.prompts[0]!.deferred.resolve({ accepted: {}, completion: "response", stopReason: "end_turn" });
    await first;
    await until(() => f.prompts.length === 2, "condition", 50);
    f.prompts[1]!.deferred.resolve({ accepted: {}, completion: "response", stopReason: "end_turn" });
  });

  it("buffers an early user_message until the response names its id, then shows the bubble", async () => {
    const f = makeFixture(2);
    await f.chat.start();
    const prompting = startPrompt(f, "submitted");
    await until(() => f.prompts.length === 1);
    const message = {
      kind: "message",
      role: "user",
      messageId: "u1",
      content: { kind: "set", value: [{ type: "text", text: "agent echo" }] },
    };
    f.update({ sessionId: "s1", update: message });
    assert.equal(users(f).length, 0, "the v2 bubble waits for insertion");
    f.prompts[0]!.deferred.resolve({ accepted: { messageId: "u1" }, completion: "state" });
    await prompting;
    assert.deepEqual(users(f).map((row) => row.text), ["agent echo"]);
  });

  it("bounds the early-update buffer to 32 ids and logs the drop", async () => {
    const f = makeFixture(2);
    await f.chat.start();
    const prompting = startPrompt(f, "bound");
    await until(() => f.prompts.length === 1);
    for (let i = 1; i <= 33; i += 1) {
      f.update({
        sessionId: "s1",
        update: {
          kind: "message",
          role: "user",
          messageId: `u${i}`,
          content: { kind: "set", value: [{ type: "text", text: `text-${i}` }] },
        },
      });
    }
    assert.ok(f.logs.some((line) => line.includes("dropped buffered user_message updates for u1")));
    f.prompts[0]!.deferred.resolve({ accepted: { messageId: "u33" }, completion: "state" });
    await prompting;
    const texts = users(f).map((row) => row.text);
    assert.ok(texts.includes("text-33"), "the named id's update claims the echo");
    assert.equal(texts.some((text) => text === "text-1"), false, "the dropped id is never applied");
  });

  it("mints a fresh v2 key when none is supplied and never sends one on v1", async () => {
    const v2 = makeFixture(2);
    await v2.chat.start();
    const prompting = startPrompt(v2, "mint");
    await until(() => v2.prompts.length === 1);
    const key = v2.prompts[0]!.idempotencyKey;
    assert.equal(typeof key, "string");
    assert.ok(typeof key === "string" && key.length > 0 && key.length <= 255);
    v2.prompts[0]!.deferred.resolve({ accepted: { messageId: "m" }, completion: "state" });
    await prompting;

    const v1 = makeFixture(1);
    await v1.chat.start();
    const first = startPrompt(v1, "no key");
    await until(() => v1.prompts.length === 1);
    assert.equal(v1.prompts[0]!.idempotencyKey, undefined, "v1 wire stays free of the field");
    v1.prompts[0]!.deferred.resolve({ accepted: {}, completion: "response", stopReason: "end_turn" });
    await first;
  });

  it("keeps another message's report when the submission is rejected", async () => {
    const f = makeFixture(2);
    await f.chat.start();
    const prompting = startPrompt(f, "rejected");
    await until(() => f.prompts.length === 1);
    f.update({
      sessionId: "s1",
      update: {
        kind: "message",
        role: "user",
        messageId: "other",
        content: { kind: "set", value: [{ type: "text", text: "from elsewhere" }] },
      },
    });
    f.prompts[0]!.deferred.reject(new RequestError(-32603, "nope"));
    await assert.rejects(prompting);
    assert.deepEqual(users(f).map((row) => row.text), ["from elsewhere"]);
  });

  for (const inserted of [false, true]) {
    it(`Stop keeps the queue paused and handles the ownerless in-flight prompt as before when it is ${inserted ? "inserted" : "cancelled"}`, async () => {
      const f = makeFixture(2);
      await f.chat.start();
      const first = startPrompt(f, "running");
      await until(() => f.prompts.length === 1);
      f.prompts[0]!.deferred.resolve({ accepted: { messageId: "m0" }, completion: "state" });
      await first;
      settleTurn(f);
      await settle();
      f.chat.enqueuePrompt("in flight");
      await until(() => f.prompts.length === 2);
      f.chat.enqueuePrompt("still queued");
      const identity = f.chat.turnIdentity();
      assert.equal(identity.status, "active");
      if (identity.status !== "active") return;
      await f.chat.cancelTurn(identity);
      if (inserted) f.prompts[1]!.deferred.resolve({ accepted: { messageId: "m1" }, completion: "state" });
      else f.prompts[1]!.deferred.reject(new RequestError(-32800, "cancelled"));
      if (!inserted) await until(() => f.restored.length > 0);
      for (let i = 0; i < 20; i += 1) await settle();
      assert.deepEqual(f.restored, inserted ? [] : ["in flight"],
        "the cancelled ownerless prompt restores its draft; an inserted prompt restores nothing");
      const projection = f.chat.queuedProjection();
      assert.equal(projection.count, 1, "the queued row survives Stop");
      assert.equal(projection.paused, true, "the queue is paused");
      assert.equal(projection.items[0]!.preview, "still queued");
    });
  }

  it("clears an ownerless sent row when the held prompt is rejected", async () => {
    const f = makeFixture(2);
    await f.chat.start();
    const first = startPrompt(f, "first");
    await until(() => f.prompts.length === 1);
    f.prompts[0]!.deferred.resolve({ accepted: { messageId: "m1" }, completion: "state" });
    await first;
    settleTurn(f);
    await settle();
    f.chat.enqueuePrompt("held");
    await until(() => f.prompts.length === 2);
    await until(() => f.queued.at(-1)!.items[0]?.state === "sent");

    f.prompts[1]!.deferred.reject(new RequestError(-32603, "nope"));
    await until(() => f.queued.at(-1)!.items.length === 0);
    assert.equal(f.chat.queuedProjection().count, 0, "the failed handoff row leaves the projection");
  });

  it("clears an ownerless sent row when the prompt exceeds the frame budget", async () => {
    const text = "x".repeat(600);
    const f = makeFixture(2, CAPABILITIES, { maxPromptFrameBytes: 500 });
    await f.chat.start();
    const first = startPrompt(f, "first");
    await until(() => f.prompts.length === 1);
    f.prompts[0]!.deferred.resolve({ accepted: { messageId: "m1" }, completion: "state" });
    await first;
    settleTurn(f);
    await settle();

    f.chat.enqueuePrompt(text);
    await until(() => f.restored.length > 0 && f.chat.queuedProjection().count === 0);
    assert.equal(f.prompts.length, 1, "the oversized prompt never reaches the wire");
    assert.deepEqual(f.restored, [text], "the text is handed back for recovery");
  });

  describe("held-prompt cancel (dev.schaltpult/heldPromptCancel)", () => {
    const cancelCapabilities: PeerCapabilities = { ...CAPABILITIES, heldPromptCancel: true };

    async function deliverSecond(f: Fixture): Promise<string> {
      const first = startPrompt(f, "first");
      await until(() => f.prompts.length === 1);
      f.prompts[0]!.deferred.resolve({ accepted: { messageId: "m1" }, completion: "state" });
      await first;
      settleTurn(f);
      await settle();
      const id = f.chat.enqueuePrompt("second", undefined, "action-2", "key-second").items[0]!.id;
      await until(() => f.prompts.length === 2);
      return id;
    }

    it("cancels the held request by its delivery signal and drops the row silently", async () => {
      const f = makeFixture(2, cancelCapabilities);
      await f.chat.start();
      const id = await deliverSecond(f);
      const view = f.queued.at(-1)!.items[0]!;
      assert.equal(view.state, "sent");
      assert.equal(view.cancelable, true);

      assert.equal(f.chat.removeQueued(id), true);
      assert.equal(f.prompts[1]!.signal?.aborted, true, "the per-request signal aborts");

      f.prompts[1]!.deferred.reject(new RequestError(-32800, "cancelled"));
      await until(() => f.queued.at(-1)!.items.length === 0);
      assert.deepEqual(f.restored, [], "no failed-work row");
      assert.deepEqual(f.settled, [], "no delivery settlement");
      assert.deepEqual(f.dropped, ["action-2"], "the acceptance is released as a drop");
      assert.deepEqual(f.cancels, [], "a row cancel never sends session/cancel");
      assert.equal(f.queued.at(-1)!.lastDelta, "removed");
    });

    it("keeps an insertion that wins the race with its cancel", async () => {
      const f = makeFixture(2, cancelCapabilities);
      await f.chat.start();
      const id = await deliverSecond(f);

      assert.equal(f.chat.removeQueued(id), true);
      f.prompts[1]!.deferred.resolve({ accepted: { messageId: "m2" }, completion: "state" });
      await until(() => users(f).length === 2);
      assert.deepEqual(users(f).map((row) => row.text), ["first", "second"]);
      assert.deepEqual(f.restored, []);
      assert.deepEqual(f.dropped, []);
      assert.deepEqual(f.settled, [{ actionId: "action-2", outcome: "sent" }]);
      assert.equal(f.queued.at(-1)!.items.length, 0);
    });

    it("offers no cancel and refuses a delivering remove without the advertised capability", async () => {
      const f = makeFixture(2);
      await f.chat.start();
      const id = await deliverSecond(f);
      const view = f.queued.at(-1)!.items[0]!;
      assert.equal(view.state, "sent");
      assert.equal(view.cancelable, undefined);

      assert.equal(f.chat.removeQueued(id), false);
      assert.equal(f.prompts[1]!.signal?.aborted, false);
      f.prompts[1]!.deferred.resolve({ accepted: { messageId: "m2" }, completion: "state" });
      await until(() => users(f).length === 2);
    });

    it("settles a non-cancel failure after a row cancel as failed work", async () => {
      const f = makeFixture(2, cancelCapabilities);
      await f.chat.start();
      const id = await deliverSecond(f);

      assert.equal(f.chat.removeQueued(id), true);
      f.prompts[1]!.deferred.reject(new RequestError(-32603, "internal"));
      await until(() => f.queued.at(-1)!.items.length === 0);
      assert.deepEqual(f.dropped, [], "not a silent drop");
      assert.equal(f.settled.length, 1);
      assert.equal(f.settled[0]!.actionId, "action-2");
      assert.equal(f.settled[0]!.outcome, "uncertain");
    });

    it("Stop clears the sent row's cancel and keeps its -32800 as failed work", async () => {
      const f = makeFixture(2, cancelCapabilities);
      await f.chat.start();
      const id = await deliverSecond(f);
      assert.equal(f.queued.at(-1)!.items[0]!.cancelable, true);

      const identity = f.chat.turnIdentity();
      assert.equal(identity.status, "active");
      if (identity.status !== "active") return;
      assert.equal(await f.chat.cancelTurn({ generation: identity.generation, turnToken: identity.turnToken }), true);
      assert.equal(f.queued.at(-1)!.items[0]!.cancelable, undefined, "Stop owns the in-flight prompt");
      assert.equal(f.chat.removeQueued(id), false);

      f.prompts[1]!.deferred.reject(new RequestError(-32800, "cancelled"));
      await until(() => f.queued.at(-1)!.items.length === 0);
      assert.deepEqual(f.dropped, []);
      assert.equal(f.settled.length, 1);
      assert.equal(f.settled[0]!.actionId, "action-2");
      assert.equal(f.settled[0]!.outcome, "failed");
    });

    it("cancels a delivering row before the wire without sending its prompt", async () => {
      let release!: () => void;
      const gate = new Promise<void>((resolve) => { release = resolve; });
      const f = makeFixture(2, cancelCapabilities, {
        resolveAttachmentPath: async (path) => {
          if (path.endsWith("hold.txt")) await gate;
          return path;
        },
        readAttachmentBytes: async () => new Uint8Array([1]),
      });
      await f.chat.start();
      const first = startPrompt(f, "first");
      await until(() => f.prompts.length === 1);
      f.prompts[0]!.deferred.resolve({ accepted: { messageId: "m1" }, completion: "state" });
      await first;
      settleTurn(f);
      await settle();

      const id = f.chat.enqueuePrompt("second", [{
        id: "a1",
        name: "hold.txt",
        uri: "file:///ws/hold.txt",
        fsPath: "/ws/hold.txt",
        size: 1,
        mimeType: "text/plain",
        embed: true,
      }], "action-2", "key-second").items[0]!.id;
      await until(() => f.queued.at(-1)!.items[0]?.state === "delivering");
      assert.equal(f.queued.at(-1)!.items[0]!.cancelable, true);
      assert.equal(f.prompts.length, 1, "the prompt has not reached the wire");

      assert.equal(f.chat.removeQueued(id), true);
      release();
      await until(() => f.dropped.includes("action-2"));
      assert.equal(f.prompts.length, 1, "the cancelled prompt was never sent");
      assert.deepEqual(f.settled, []);
      assert.deepEqual(f.restored, []);
    });

    it("a delivering row cancelled before the wire leaves the turn idle and lets the next queued prompt drain", async () => {
      let release!: () => void;
      const gate = new Promise<void>((resolve) => { release = resolve; });
      const f = makeFixture(2, cancelCapabilities, {
        resolveAttachmentPath: async (path) => {
          if (path.endsWith("hold.txt")) await gate;
          return path;
        },
        readAttachmentBytes: async () => new Uint8Array([1]),
      });
      await f.chat.start();
      const first = startPrompt(f, "first");
      await until(() => f.prompts.length === 1);
      f.prompts[0]!.deferred.resolve({ accepted: { messageId: "m1" }, completion: "state" });
      await first;
      settleTurn(f);
      await settle();

      const id = f.chat.enqueuePrompt("second", [{
        id: "a1",
        name: "hold.txt",
        uri: "file:///ws/hold.txt",
        fsPath: "/ws/hold.txt",
        size: 1,
        mimeType: "text/plain",
        embed: true,
      }], "action-2", "key-second").items[0]!.id;
      await until(() => f.queued.at(-1)!.items[0]?.state === "delivering");
      assert.equal(f.chat.removeQueued(id), true);
      release();
      await until(() => f.dropped.includes("action-2"));
      assert.equal(f.prompts.length, 1, "the cancelled prompt was never sent");
      assert.equal(f.chat.state().turn.phase, "idle", "a prompt cancelled before the wire never starts a turn");
      assert.deepEqual(f.settled, []);
      assert.deepEqual(f.restored, []);

      f.chat.enqueuePrompt("third");
      await until(() => f.prompts.length === 2, "the next queued prompt is delivered");
      const nextText = f.prompts[1]!.prompt
        .filter((block) => block.type === "text")
        .map((block) => (block as { text?: string }).text ?? "")
        .join("");
      assert.equal(nextText, "third");
      f.prompts[1]!.deferred.resolve({ accepted: { messageId: "m3" }, completion: "state" });
      await settle();
    });
  });

  it("fail-drop: a drained item that fails before insertion lets the next attempt immediately", async () => {
    const f = makeFixture(2);
    await f.chat.start();
    const first = startPrompt(f, "turn");
    await until(() => f.prompts.length === 1);
    f.chat.enqueuePrompt("will-fail");
    f.chat.enqueuePrompt("will-go");
    f.prompts[0]!.deferred.resolve({ accepted: { messageId: "m0" }, completion: "state" });
    await first;
    settleTurn(f);
    await until(() => f.prompts.length === 2);
    const failed = f.prompts[1]!;
    failed.deferred.reject(new RequestError(-32602, "agent rejected before insertion"));
    await until(() => f.prompts.length === 3, "next item attempted");
    const nextText = f.prompts[2]!.prompt
      .filter((block) => block.type === "text")
      .map((block) => (block as { text?: string }).text ?? "")
      .join("");
    assert.equal(nextText, "will-go");
    const next = users(f).map((row) => row.text);
    assert.deepEqual(next, ["turn"], "neither failed nor next queued item has a user bubble yet");
    f.prompts[2]!.deferred.resolve({ accepted: { messageId: "m2" }, completion: "state" });
    await settle();
    assert.equal(f.chat.queuedProjection().count, 0);
  });
});

describe("send-now routing and next rows (queue-steer §5.2/§6/§7.1)", () => {
  it("an idle direct send has no handoff row; a mid-turn send-now shows the handoff row and leaves the queued row waiting", async () => {
    const f = makeFixture(2);
    await f.chat.start();
    const idle = startPrompt(f, "idle send");
    await until(() => f.prompts.length === 1);
    assert.equal(f.chat.queuedProjection().count, 0);
    assert.equal(f.chat.queuedProjection().items.length, 0, "an idle send-now creates no row");
    f.prompts[0]!.deferred.resolve({ accepted: { messageId: "m0" }, completion: "state" });
    await idle;

    f.chat.enqueuePrompt("queued behind", undefined, "act-q");
    const sendNow = startPrompt(f, "send now");
    await until(() => f.prompts.length === 2);
    const during = f.chat.queuedProjection();
    assert.equal(during.count, 1, "the queued row is the only counted row");
    assert.deepEqual(during.items.map((item) => [item.preview, item.state]), [
      ["send now", "sent"],
      ["queued behind", undefined],
    ]);
    assert.equal(f.chat.removeQueued(during.items[0]!.id), false, "the handoff row is not removable");
    f.prompts[1]!.deferred.resolve({ accepted: { messageId: "m1" }, completion: "state" });
    await sendNow;
    for (let i = 0; i < 10; i += 1) await settle();
    assert.deepEqual(f.chat.queuedProjection().items.map((item) => [item.preview, item.state]), [["queued behind", undefined]]);
    assert.equal(f.prompts.length, 2, "the queued row stays until the turn settles");
    settleTurn(f);
    await until(() => f.prompts.length === 3, "queued row drains at settlement");
    assert.equal(promptText(f.prompts[2]!), "queued behind");
    f.prompts[2]!.deferred.resolve({ accepted: { messageId: "m2" }, completion: "state" });
    await settle();
  });

  it("next rows are projected above queued rows, uncounted, and drain in order as the slot frees before any queued row", async () => {
    const f = makeFixture(2);
    await f.chat.start();
    const first = startPrompt(f, "turn");
    await until(() => f.prompts.length === 1);
    f.prompts[0]!.deferred.resolve({ accepted: { messageId: "m0" }, completion: "state" });
    await first;

    f.chat.enqueuePrompt("queued head", undefined, "act-q");
    const queuedNext = f.chat.enqueueNextPrompt("next one", undefined, { actionId: "act-n1", idempotencyKey: "key-n1" });
    const nextId = queuedNext.items.find((item) => item.state === "next")!.id;
    assert.deepEqual(queuedNext.items.map((item) => [item.preview, item.state]), [
      ["next one", "next"],
      ["queued head", undefined],
    ]);
    await until(() => f.prompts.length === 2, "next row drains while the turn is still active");
    assert.equal(promptText(f.prompts[1]!), "next one");
    assert.equal(f.prompts[1]!.idempotencyKey, "key-n1");
    let proj = f.chat.queuedProjection();
    assert.deepEqual(proj.items.map((item) => [item.preview, item.state]), [
      ["next one", "sent"],
      ["queued head", undefined],
    ]);
    assert.equal(proj.count, 1);
    assert.equal(f.chat.queuedPromptText(nextId).found, true, "full-text lookup covers the handoff row");

    const secondNext = f.chat.enqueueNextPrompt("next two", undefined, { actionId: "act-n2" });
    const secondId = secondNext.items.find((item) => item.state === "next")!.id;
    assert.equal(f.chat.queuedPromptText(secondId).found, true, "full-text lookup covers next rows");
    proj = f.chat.queuedProjection();
    assert.deepEqual(proj.items.map((item) => [item.preview, item.state]), [
      ["next one", "sent"],
      ["next two", "next"],
      ["queued head", undefined],
    ]);
    assert.equal(proj.count, 1, "next rows never count");
    assert.equal(f.prompts.length, 2, "one request in flight");

    f.prompts[1]!.deferred.resolve({ accepted: { messageId: "m1" }, completion: "state" });
    await until(() => f.prompts.length === 3, "second next row drains when the slot frees");
    assert.equal(promptText(f.prompts[2]!), "next two");
    proj = f.chat.queuedProjection();
    assert.deepEqual(proj.items.map((item) => [item.preview, item.state]), [
      ["next two", "sent"],
      ["queued head", undefined],
    ]);
    f.prompts[2]!.deferred.resolve({ accepted: { messageId: "m2" }, completion: "state" });
    for (let i = 0; i < 10; i += 1) await settle();
    assert.equal(f.prompts.length, 3, "the queued row still waits for an idle settlement");
    settleTurn(f);
    await until(() => f.prompts.length === 4);
    assert.equal(promptText(f.prompts[3]!), "queued head");
    f.prompts[3]!.deferred.resolve({ accepted: { messageId: "m3" }, completion: "state" });
    await settle();
  });

  it("removing a next row announces next-removed, drops its acceptance, and refuses the handoff row", async () => {
    const f = makeFixture(2);
    await f.chat.start();
    const first = startPrompt(f, "turn");
    await until(() => f.prompts.length === 1);
    const next = f.chat.enqueueNextPrompt("waiting next", undefined, { actionId: "act-next" });
    const id = next.items.find((item) => item.state === "next")!.id;
    assert.equal(f.chat.removeQueued(id), true);
    assert.deepEqual(f.dropped, ["act-next"], "the acceptance capture is released");
    assert.equal(f.queued.at(-1)!.lastDelta, "next-removed");
    assert.equal(f.chat.queuedProjection().count, 0);
    f.prompts[0]!.deferred.resolve({ accepted: { messageId: "m0" }, completion: "state" });
    await first;
    settleTurn(f);
    f.chat.enqueuePrompt("queued only", undefined, "act-q");
    await until(() => f.prompts.length === 2);
    const handoffId = f.chat.queuedProjection().items[0]!.id;
    assert.equal(f.chat.removeQueued(handoffId), false, "handoff rows refuse remove");
    f.prompts[1]!.deferred.resolve({ accepted: { messageId: "m1" }, completion: "state" });
    settleTurn(f);
    for (let i = 0; i < 10; i += 1) await settle();
  });

  it("marks a held prompt's insertion active while idle — response before the running update", async () => {
    const f = makeFixture(2);
    await f.chat.start();
    const first = startPrompt(f, "turn");
    await until(() => f.prompts.length === 1);
    f.prompts[0]!.deferred.resolve({ accepted: { messageId: "m0" }, completion: "state" });
    await first;

    const held = startPrompt(f, "held send-now");
    await until(() => f.prompts.length === 2);
    f.chat.enqueuePrompt("queued waits", undefined, "act-q");
    settleTurn(f);
    await settle();
    assert.equal(f.chat.state().turn.phase, "idle");
    f.prompts[1]!.deferred.resolve({ accepted: { messageId: "m1" }, completion: "state" });
    await held;
    for (let i = 0; i < 10; i += 1) await settle();
    assert.equal(f.chat.state().turn.phase, "running", "insertion while idle reactivates the turn");
    assert.equal(f.prompts.length, 2, "the queued row must not drain between insertion and the next idle update");
    assert.equal(f.chat.queuedProjection().count, 1);
    assert.equal(f.chat.queuedProjection().items.some((item) => item.state === "sent"), false,
      "the queued row never claims the handoff state");

    f.update({ sessionId: "s1", update: { kind: "foregroundState", state: "running" } });
    assert.equal(f.chat.state().turn.phase, "running", "a duplicate running update changes nothing");
    assert.equal(f.prompts.length, 2);
    settleTurn(f);
    await until(() => f.prompts.length === 3, "queued row drains only after the next idle update");
    assert.equal(promptText(f.prompts[2]!), "queued waits");
    f.prompts[2]!.deferred.resolve({ accepted: { messageId: "m2" }, completion: "state" });
    await settle();
  });

  it("marks insertion active while idle — running update before the response changes nothing", async () => {
    const f = makeFixture(2);
    await f.chat.start();
    const first = startPrompt(f, "turn");
    await until(() => f.prompts.length === 1);
    f.prompts[0]!.deferred.resolve({ accepted: { messageId: "m0" }, completion: "state" });
    await first;

    const held = startPrompt(f, "held send-now");
    await until(() => f.prompts.length === 2);
    f.chat.enqueuePrompt("queued waits", undefined, "act-q");
    settleTurn(f);
    await settle();
    f.update({ sessionId: "s1", update: { kind: "foregroundState", state: "running" } });
    assert.equal(f.chat.state().turn.phase, "running");
    f.prompts[1]!.deferred.resolve({ accepted: { messageId: "m1" }, completion: "state" });
    await held;
    for (let i = 0; i < 10; i += 1) await settle();
    assert.equal(f.chat.state().turn.phase, "running");
    assert.equal(f.prompts.length, 2, "the queued row still waits for an idle update");
    settleTurn(f);
    await until(() => f.prompts.length === 3);
    assert.equal(promptText(f.prompts[2]!), "queued waits");
    f.prompts[2]!.deferred.resolve({ accepted: { messageId: "m2" }, completion: "state" });
    await settle();
  });

  it("marks insertion active when the user_message update arrives before the response", async () => {
    const f = makeFixture(2);
    await f.chat.start();
    const first = startPrompt(f, "turn");
    await until(() => f.prompts.length === 1);
    f.prompts[0]!.deferred.resolve({ accepted: { messageId: "m0" }, completion: "state" });
    await first;

    const held = startPrompt(f, "held send-now");
    await until(() => f.prompts.length === 2);
    f.chat.enqueuePrompt("queued waits", undefined, "act-q");
    settleTurn(f);
    await settle();
    f.update({
      sessionId: "s1",
      update: {
        kind: "message",
        role: "user",
        messageId: "u-held",
        content: { kind: "set", value: [{ type: "text", text: "held send-now" }] },
      },
    });
    assert.equal(f.chat.state().turn.phase, "running", "the early user_message update is insertion");
    f.prompts[1]!.deferred.resolve({ accepted: { messageId: "u-held" }, completion: "state" });
    await held;
    for (let i = 0; i < 10; i += 1) await settle();
    assert.equal(f.prompts.length, 2, "no queued item drains after the early insertion update");
    settleTurn(f);
    await until(() => f.prompts.length === 3);
    assert.equal(promptText(f.prompts[2]!), "queued waits");
    f.prompts[2]!.deferred.resolve({ accepted: { messageId: "m2" }, completion: "state" });
    await settle();
  });

  it("sendNowOffered is live v2 and busy for send; requestInFlight tracks the operation slot", async () => {
    const v2 = makeFixture(2);
    await v2.chat.start();
    assert.equal(v2.chat.sendNowOffered(), false, "idle v2 offers nothing");
    assert.equal(v2.chat.requestInFlight(), false);
    const first = startPrompt(v2, "turn");
    await until(() => v2.prompts.length === 1);
    assert.equal(v2.chat.requestInFlight(), true);
    assert.equal(v2.chat.sendNowOffered(), true, "running v2 offers Send now");
    v2.prompts[0]!.deferred.resolve({ accepted: { messageId: "m0" }, completion: "state" });
    await first;
    assert.equal(v2.chat.requestInFlight(), false);
    assert.equal(v2.chat.sendNowOffered(), true, "turn still active");
    v2.chat.enqueuePrompt("queued");
    settleTurn(v2);
    await until(() => v2.prompts.length === 2);

    const v1 = makeFixture(1);
    await v1.chat.start();
    const running = startPrompt(v1, "turn");
    await until(() => v1.prompts.length === 1);
    assert.equal(v1.chat.sendNowOffered(), false, "v1 never offers Send now");
    v1.prompts[0]!.deferred.resolve({ accepted: {}, completion: "response", stopReason: "end_turn" });
    await running;
  });
});

describe("next-row settlement observers and failures (queue-steer §6.3)", () => {
  it("a next row settles sent, failed, or dropped once and never restores the draft on failure", async () => {
    const f = makeFixture(2);
    await f.chat.start();
    const first = startPrompt(f, "turn");
    await until(() => f.prompts.length === 1);
    f.prompts[0]!.deferred.resolve({ accepted: { messageId: "m0" }, completion: "state" });
    await first;

    const settlements: Array<{ outcome: string; reason?: string }> = [];
    f.chat.enqueueNextPrompt("next sent", undefined, {
      idempotencyKey: "key-next",
      settleAfterAcceptance: true,
      onSettled: (outcome, detail) => settlements.push({ outcome, ...(detail?.reason !== undefined ? { reason: detail.reason } : {}) }),
    });
    await until(() => f.prompts.length === 2);
    f.prompts[1]!.deferred.resolve({ accepted: { messageId: "m1" }, completion: "state" });
    for (let i = 0; i < 10; i += 1) await settle();
    assert.deepEqual(settlements, [{ outcome: "sent" }]);

    const failed: Array<{ outcome: string; reason?: string }> = [];
    f.chat.enqueueNextPrompt("next failed", undefined, {
      onSettled: (outcome, detail) => failed.push({ outcome, ...(detail?.reason !== undefined ? { reason: detail.reason } : {}) }),
    });
    await until(() => f.prompts.length === 3);
    f.prompts[2]!.deferred.reject(new RequestError(-32602, "agent refused"));
    for (let i = 0; i < 10; i += 1) await settle();
    assert.equal(failed.length, 1);
    assert.equal(failed[0]!.outcome, "failed");
    assert.match(failed[0]!.reason ?? "", /agent refused/);
    assert.deepEqual(f.restored, [], "a retried next row failure keeps the failed-work row instead of restoring a draft");

    const dropped: string[] = [];
    const pending = f.chat.enqueueNextPrompt("next removed", undefined, {
      onSettled: (outcome) => dropped.push(outcome),
    });
    const id = pending.items.find((item) => item.state === "next")!.id;
    assert.equal(f.chat.removeQueued(id), true);
    assert.deepEqual(dropped, ["dropped"]);
    await f.chat.close();
  });
});

describe("dispose clears next rows with the catalog sentence (queue-steer §9)", () => {
  it("clears queued and next rows with separate notices", async () => {
    const f = makeFixture(2);
    await f.chat.start();
    const first = startPrompt(f, "turn");
    await until(() => f.prompts.length === 1);
    f.chat.enqueuePrompt("queued row");
    f.chat.enqueueNextPrompt("next row");
    await f.chat.dispose();
    const notices = f.rows().filter((item) => item.type === "notice").map((item) => (item as { text: string }).text);
    assert.ok(notices.includes("Queued messages cleared: this chat was closed."));
    assert.ok(notices.includes("Cleared 1 message that was about to send."), "the next row has its own sentence");
    const projection = f.chat.queuedProjection();
    assert.equal(projection.count, 0);
    assert.equal(projection.items.length, 0);
    void first;
  });
});

describe("next-row retry settlement flag propagation (queue-steer §6.3)", () => {
  it("settleAfterAcceptance lets an accepted duplicate-key next row settle the optimistic turn", async () => {
    const f = makeFixture(2);
    await f.chat.start();
    f.chat.enqueueNextPrompt("retry duplicate", undefined, { settleAfterAcceptance: true });
    await until(() => f.prompts.length === 1);
    assert.equal(f.chat.state().turn.phase, "running");
    f.prompts[0]!.deferred.resolve({ accepted: { messageId: "m-dup" }, completion: "state" });
    for (let i = 0; i < 10; i += 1) await settle();
    assert.equal(f.chat.state().turn.phase, "idle",
      "a duplicate-key acceptance that starts no work settles the optimistic turn");
    assert.equal(f.chat.queuedProjection().count, 0);
  });
});


const compactQueueNotifications = (projections: QueuedPromptProjection[]): string[] =>
  projections.map((projection) =>
    [
      String(projection.count),
      projection.lastDelta ?? "-",
      projection.paused === true ? "paused" : "-",
      projection.items.map((item) =>
        `${item.preview}:${item.state ?? "-"}${item.cancelable === true ? ":c" : ""}`).join(","),
    ].join("|"));

describe("onQueuedChange notification order (characterisation)", () => {
  async function settleIdle(f: Fixture): Promise<void> {
    const first = startPrompt(f, "turn");
    await until(() => f.prompts.length === 1);
    f.prompts[0]!.deferred.resolve({ accepted: { messageId: "m0" }, completion: "state" });
    await first;
    settleTurn(f);
    await settle();
    await settle();
  }

  it("records v2 enqueue and idle drain notifications in order", async () => {
    const f = makeFixture(2);
    await f.chat.start();
    await settleIdle(f);
    f.queued.length = 0;
    f.chat.enqueuePrompt("a", undefined, "act-a");
    await until(() => f.prompts.length === 2);
    f.prompts[1]!.deferred.resolve({ accepted: { messageId: "m1" }, completion: "state" });
    await settle();
    await settle();
    assert.deepEqual(compactQueueNotifications(f.queued), [
      "1|enqueued|-|a:-",
      "0|delivered|-|",
      "0|delivered|-|a:delivering",
      "0|delivered|-|a:sent",
      "0|delivered|-|",
    ]);
  });

  it("records enqueueNextPrompt and drain notifications in order", async () => {
    const f = makeFixture(2);
    await f.chat.start();
    await settleIdle(f);
    f.queued.length = 0;
    f.chat.enqueueNextPrompt("n", undefined, { actionId: "act-n" });
    await until(() => f.prompts.length === 2);
    f.prompts[1]!.deferred.resolve({ accepted: { messageId: "m1" }, completion: "state" });
    await settle();
    await settle();
    assert.deepEqual(compactQueueNotifications(f.queued), [
      "0|-|-|n:next",
      "0|-|-|",
      "0|-|-|n:delivering",
      "0|-|-|n:sent",
      "0|-|-|",
    ]);
  });

  it("records the v2 mid-turn direct handoff notifications in order", async () => {
    const f = makeFixture(2);
    await f.chat.start();
    const first = startPrompt(f, "turn");
    await until(() => f.prompts.length === 1);
    f.prompts[0]!.deferred.resolve({ accepted: { messageId: "m0" }, completion: "state" });
    await first;
    await settle();
    f.queued.length = 0;
    const held = startPrompt(f, "held send-now");
    await until(() => f.prompts.length === 2);
    assert.deepEqual(compactQueueNotifications(f.queued), [
      "0|-|-|held send-now:delivering",
      "0|-|-|held send-now:sent",
    ]);
    f.prompts[1]!.deferred.resolve({ accepted: { messageId: "m1" }, completion: "state" });
    await held;
    await settle();
    assert.deepEqual(compactQueueNotifications(f.queued), [
      "0|-|-|held send-now:delivering",
      "0|-|-|held send-now:sent",
      "0|-|-|",
    ]);
  });

  it("records the held-prompt cancel notification in order with a silent drop", async () => {
    const f = makeFixture(2, { ...CAPABILITIES, heldPromptCancel: true });
    await f.chat.start();
    await settleIdle(f);
    f.queued.length = 0;
    const projection = f.chat.enqueuePrompt("withdraw", undefined, "action-w");
    await until(() => f.prompts.length === 2);
    assert.deepEqual(compactQueueNotifications(f.queued), [
      "1|enqueued|-|withdraw:-",
      "0|delivered|-|",
      "0|delivered|-|withdraw:delivering:c",
      "0|delivered|-|withdraw:sent:c",
    ]);
    f.queued.length = 0;
    assert.equal(f.chat.removeQueued(projection.items[0]!.id), true);
    f.prompts[1]!.deferred.reject(new RequestError(-32800, "cancelled"));
    await settle();
    await settle();
    await settle();
    assert.deepEqual(compactQueueNotifications(f.queued), ["0|removed|-|"]);
    assert.deepEqual(f.dropped, ["action-w"]);
    assert.deepEqual(f.settled, []);
    assert.deepEqual(f.restored, []);
  });

  it("records Stop pause and resume notifications in order", async () => {
    const f = makeFixture(2);
    await f.chat.start();
    const first = startPrompt(f, "running");
    await until(() => f.prompts.length === 1);
    f.chat.enqueuePrompt("qa", undefined, "act-qa");
    f.chat.enqueuePrompt("qb", undefined, "act-qb");
    f.queued.length = 0;
    const identity = f.chat.turnIdentity();
    assert.equal(identity.status, "active");
    if (identity.status !== "active") return;
    assert.equal(await f.chat.cancelTurn({ generation: identity.generation, turnToken: identity.turnToken }), true);
    f.prompts[0]!.deferred.resolve({ accepted: { messageId: "m0" }, completion: "state" });
    await first;
    settleTurn(f, "cancelled");
    await settle();
    await settle();
    await settle();
    assert.deepEqual(compactQueueNotifications(f.queued), ["2|paused|paused|qa:-,qb:-"]);
    f.queued.length = 0;
    assert.equal(f.chat.resumeQueue(), true);
    await until(() => f.prompts.length === 2);
    f.prompts[1]!.deferred.resolve({ accepted: { messageId: "m1" }, completion: "state" });
    await settle();
    await settle();
    assert.deepEqual(compactQueueNotifications(f.queued), [
      "2|resumed|-|qa:-,qb:-",
      "1|delivered|-|qb:-",
      "1|delivered|-|qa:delivering,qb:-",
      "1|delivered|-|qa:sent,qb:-",
      "1|delivered|-|qb:-",
    ]);
  });
});

describe("teardown queue clearing cells", () => {
  for (const cancel of [false, true] as const) {
    for (const queued of [false, true] as const) {
      for (const next of [false, true] as const) {
        it(`${cancel ? "close" : "dispose"} with queued=${queued} next=${next}`, async () => {
          const f = makeFixture(2);
          if (queued) f.chat.enqueuePrompt("q", undefined, "act-q");
          if (next) f.chat.enqueueNextPrompt("n", undefined, { actionId: "act-n" });
          f.queued.length = 0;
          if (cancel) await f.chat.close();
          else await f.chat.dispose();
          await settle();
          const notices = f.chat.snapshot().items
            .filter((item) => item.type === "notice")
            .map((item) => (item as { text: string }).text);
          const expectedNotices: string[] = [];
          if (!cancel) {
            if (queued) expectedNotices.push(messageText("queue.cleared-closed"));
            if (next) expectedNotices.push(messageText("queue.cleared-next", { count: 1 }));
          }
          assert.deepEqual(notices, expectedNotices);
          const expectedDropped = [
            ...(queued ? ["act-q"] : []),
            ...(next ? ["act-n"] : []),
          ];
          assert.deepEqual(f.dropped, expectedDropped);
          const expectedNotifications = !cancel && (queued || next)
            ? [`0|${next ? "discarded" : "cleared"}|-|`]
            : [];
          assert.deepEqual(compactQueueNotifications(f.queued), expectedNotifications);
          assert.equal(f.chat.queuedProjection().count, 0);
        });
      }
    }
  }
});
