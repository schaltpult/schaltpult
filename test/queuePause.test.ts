// Queue-steer §5.5 / §11.17: a user Stop keeps the queued rows on v1 and v2
// and pauses the FIFO; a new submission joins the back while paused; Send
// queued (resume) drains one per settlement; Discard/empty ends the pause.

import assert from "node:assert/strict";
import { deliverV1 } from "./support/v1Updates.js";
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
};

function makeFixture(version: ProtocolVersion): Fixture {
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
    onQueuedChange: (projection) => queued.push(projection),
  };
  const chat = createChatAggregate({ agentDefinition: definition, cwd: "/ws", chatId: `chat-pause-v${version}`, deps });
  return { chat, prompts, queued, update: (params) => deliverV1(hooks, params) };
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

async function stopRunningTurn(f: Fixture, version: ProtocolVersion, runningPromptIndex = 0): Promise<void> {
  const identity = f.chat.turnIdentity();
  assert.equal(identity.status, "active");
  if (identity.status !== "active") return;
  assert.equal(await f.chat.cancelTurn({ generation: identity.generation, turnToken: identity.turnToken }), true);
  settleTurn(f, version, runningPromptIndex, "cancelled");
  await settle();
}

describe("queue pause after Stop (queue-steer §5.5 / §11.17)", () => {
  const stopKeepsBoth = (version: ProtocolVersion): void => {
    it(`v${version}: Stop keeps both queued rows, pauses, and sends nothing after settlement`, async () => {
      const f = makeFixture(version);
      await f.chat.start();
      const first = f.chat.prompt("turn one");
      await until(() => f.prompts.length === 1);
      f.chat.enqueuePrompt({ text: "q a" });
      f.chat.enqueuePrompt({ text: "q b" });
      assert.equal(f.chat.queuedProjection().count, 2);

      await stopRunningTurn(f, version);
      await first;
      for (let i = 0; i < 20; i += 1) await settle();
      const projection = f.chat.queuedProjection();
      assert.equal(projection.count, 2, "Stop kept both queued rows");
      assert.equal(projection.paused, true, "the FIFO is paused");
      assert.equal(projection.lastDelta, "paused");
      assert.deepEqual(projection.items.map((item) => item.preview), ["q a", "q b"]);
      assert.equal(f.prompts.length, 1, "nothing drains after the cancellation settles");
      await f.chat.close();
    });
  };

  const newMessageJoins = (version: ProtocolVersion): void => {
    it(`v${version}: a new message joins the back of the paused FIFO (3 queued) and sends nothing`, async () => {
      const f = makeFixture(version);
      await f.chat.start();
      const first = f.chat.prompt("turn one");
      await until(() => f.prompts.length === 1);
      f.chat.enqueuePrompt({ text: "q a" });
      f.chat.enqueuePrompt({ text: "q b" });
      await stopRunningTurn(f, version);
      await first;
      await settle();

      assert.equal(f.chat.busyForSend(), true, "a paused FIFO still counts as busy for send");
      f.chat.enqueuePrompt({ text: "q c" });
      for (let i = 0; i < 20; i += 1) await settle();
      const projection = f.chat.queuedProjection();
      assert.equal(projection.count, 3, "the new row joins the paused FIFO at the back");
      assert.equal(projection.paused, true, "the queue stays paused");
      assert.equal(f.chat.busyForSend(), true, "the paused FIFO remains busy for send");
      assert.equal(projection.lastDelta, "enqueued");
      assert.deepEqual(projection.items.map((item) => item.preview), ["q a", "q b", "q c"]);
      assert.equal(f.prompts.length, 1, "the paused new row is not sent");
      await f.chat.close();
    });
  };

  const sendQueuedResumes = (version: ProtocolVersion): void => {
    it(`v${version}: Send queued resumes and drains the head when idle, then one per settlement`, async () => {
      const f = makeFixture(version);
      await f.chat.start();
      const first = f.chat.prompt("turn one");
      await until(() => f.prompts.length === 1);
      f.chat.enqueuePrompt({ text: "q a" });
      f.chat.enqueuePrompt({ text: "q b" });
      await stopRunningTurn(f, version);
      await first;
      for (let i = 0; i < 20; i += 1) await settle();
      assert.equal(f.chat.queuedProjection().paused, true);

      assert.equal(f.chat.resumeQueue(), true);
      const resumed = f.chat.queuedProjection();
      assert.equal(resumed.paused, undefined, "Send queued clears the pause");
      assert.equal(resumed.lastDelta, "resumed");
      assert.equal(resumed.count, 2);
      assert.equal(f.chat.resumeQueue(), false, "a second resume is a no-op");

      await until(() => f.prompts.length === 2, "head drains after resume");
      assert.equal(promptText(f.prompts[1]!), "q a");
      assert.equal(f.chat.queuedProjection().count, 1);
      for (let i = 0; i < 10; i += 1) await settle();
      assert.equal(f.prompts.length, 2, "the next row waits for this turn to settle");

      settleTurn(f, version, 1, "end_turn");
      await until(() => f.prompts.length === 3, "second row drains at settlement");
      assert.equal(promptText(f.prompts[2]!), "q b");
      settleTurn(f, version, 2, "end_turn");
      await settle();
      assert.equal(f.chat.queuedProjection().count, 0);
      await f.chat.close();
    });
  };

  const resumeDuringActiveTurn = (version: ProtocolVersion): void => {
    it(`v${version}: resume during an active turn clears the pause and drains at settlement`, async () => {
      const f = makeFixture(version);
      await f.chat.start();
      const first = f.chat.prompt("turn one");
      await until(() => f.prompts.length === 1);
      f.chat.enqueuePrompt({ text: "q a" });
      f.chat.enqueuePrompt({ text: "q b" });
      const identity = f.chat.turnIdentity();
      assert.equal(identity.status, "active");
      if (identity.status !== "active") return;
      await f.chat.cancelTurn({ generation: identity.generation, turnToken: identity.turnToken });
      assert.equal(f.chat.queuedProjection().paused, true);
      assert.equal(f.chat.resumeQueue(), true, "resume while the cancelled turn is still active");
      const resumed = f.chat.queuedProjection();
      assert.equal(resumed.paused, undefined);
      assert.equal(resumed.count, 2);
      await settle();
      assert.equal(f.prompts.length, 1, "an active turn blocks the resumed drain");
      assert.equal(f.chat.queuedProjection().items.length, 2, "rows remain queued until settlement");

      settleTurn(f, version, 0, "cancelled");
      await first;
      await until(() => f.prompts.length === 2, "resumed head drains at settlement");
      assert.equal(promptText(f.prompts[1]!), "q a");
      settleTurn(f, version, 1, "end_turn");
      await settle();
      await f.chat.close();
    });
  };

  const discardAll = (version: ProtocolVersion): void => {
    it(`v${version}: Discard clears all rows and ends the pause`, async () => {
      const f = makeFixture(version);
      await f.chat.start();
      const first = f.chat.prompt("turn one");
      await until(() => f.prompts.length === 1);
      f.chat.enqueuePrompt({ text: "q a" });
      f.chat.enqueuePrompt({ text: "q b" });
      await stopRunningTurn(f, version);
      await first;
      await settle();
      assert.equal(f.chat.queuedProjection().paused, true);

      f.chat.clearQueued();
      const cleared = f.chat.queuedProjection();
      assert.equal(cleared.count, 0);
      assert.equal(cleared.items.length, 0);
      assert.equal(cleared.paused, undefined);
      assert.equal(cleared.lastDelta, "cleared");
      assert.equal(f.chat.resumeQueue(), false, "nothing left to resume");

      f.chat.enqueuePrompt({ text: "after discard" });
      await until(() => f.prompts.length === 2, "a later enqueue starts unpaused");
      assert.equal(promptText(f.prompts[1]!), "after discard");
      settleTurn(f, version, 1, "end_turn");
      await settle();
      await f.chat.close();
    });
  };

  const removeLast = (version: ProtocolVersion): void => {
    it(`v${version}: removing the last queued row ends the pause and a later enqueue drains`, async () => {
      const f = makeFixture(version);
      await f.chat.start();
      const first = f.chat.prompt("turn one");
      await until(() => f.prompts.length === 1);
      const queued = f.chat.enqueuePrompt({ text: "only queued" });
      await stopRunningTurn(f, version);
      await first;
      await settle();
      assert.equal(f.chat.queuedProjection().paused, true);
      assert.equal(f.chat.removeQueued(queued.items[0]!.id), true);
      const empty = f.chat.queuedProjection();
      assert.equal(empty.count, 0);
      assert.equal(empty.paused, undefined);
      assert.equal(empty.lastDelta, "removed");

      f.chat.enqueuePrompt({ text: "fresh" });
      await until(() => f.prompts.length === 2, "fresh enqueue is unpaused");
      assert.equal(promptText(f.prompts[1]!), "fresh");
      settleTurn(f, version, 1, "end_turn");
      await settle();
      await f.chat.close();
    });
  };

  stopKeepsBoth(1);
  sendQueuedResumes(1);
  stopKeepsBoth(2);
  newMessageJoins(2);
  sendQueuedResumes(2);
  resumeDuringActiveTurn(2);
  discardAll(2);
  removeLast(2);
});

describe("queue pause with send-now next rows (queue-steer §5.5/§11.17)", () => {
  it("v2: Stop keeps a next row above queued rows paused; Send queued sends it before the queued head", async () => {
    const f = makeFixture(2);
    await f.chat.start();
    const first = f.chat.prompt("turn one");
    await until(() => f.prompts.length === 1);
    f.chat.enqueuePrompt({ text: "q head" });
    f.chat.enqueueNextPrompt({ text: "n next", idempotencyKey: "key-next" });
    await stopRunningTurn(f, 2);
    await first;
    for (let i = 0; i < 20; i += 1) await settle();

    const paused = f.chat.queuedProjection();
    assert.equal(paused.paused, true, "Stop pauses the queue with a next row");
    assert.equal(paused.count, 1, "only the queued row counts");
    assert.deepEqual(paused.items.map((item) => [item.preview, item.state]), [
      ["n next", "next"],
      ["q head", undefined],
    ]);
    assert.equal(f.prompts.length, 1, "the paused next row does not send after the cancelled request settles");

    assert.equal(f.chat.resumeQueue(), true);
    await until(() => f.prompts.length === 2, "Send queued sends the next row first");
    assert.equal(promptText(f.prompts[1]!), "n next");
    assert.equal(f.prompts[1]!.idempotencyKey, "key-next");
    const afterNext = f.chat.queuedProjection();
    assert.equal(afterNext.count, 1, "the queued head still waits for a settlement");
    assert.equal(afterNext.paused, undefined);
    for (let i = 0; i < 10; i += 1) await settle();
    assert.equal(f.prompts.length, 2, "the queued head waits for the next row's turn to settle");

    settleTurn(f, 2, 1, "end_turn");
    await until(() => f.prompts.length === 3, "queued head drains after the next row settles");
    assert.equal(promptText(f.prompts[2]!), "q head");
    settleTurn(f, 2, 2, "end_turn");
    await settle();
    await f.chat.close();
  });

  it("v2: a next row alone is kept paused on Stop and Send queued sends it", async () => {
    const f = makeFixture(2);
    await f.chat.start();
    const first = f.chat.prompt("turn one");
    await until(() => f.prompts.length === 1);
    f.chat.enqueueNextPrompt({ text: "only next" });
    await stopRunningTurn(f, 2);
    await first;
    for (let i = 0; i < 20; i += 1) await settle();
    const paused = f.chat.queuedProjection();
    assert.equal(paused.paused, true);
    assert.equal(paused.count, 0, "a next row is not counted");
    assert.deepEqual(paused.items.map((item) => [item.preview, item.state]), [["only next", "next"]]);
    assert.equal(f.prompts.length, 1);

    assert.equal(f.chat.resumeQueue(), true);
    await until(() => f.prompts.length === 2);
    assert.equal(promptText(f.prompts[1]!), "only next");
    const handoff = f.chat.queuedProjection();
    assert.equal(handoff.count, 0);
    assert.deepEqual(handoff.items.map((item) => [item.preview, item.state]), [["only next", "sent"]]);
    settleTurn(f, 2, 1, "end_turn");
    await settle();
    await f.chat.close();
  });

  it("v2: Discard clears queued and next rows, ends the pause and names the discarded delta", async () => {
    const f = makeFixture(2);
    await f.chat.start();
    const first = f.chat.prompt("turn one");
    await until(() => f.prompts.length === 1);
    f.chat.enqueuePrompt({ text: "q head" });
    f.chat.enqueueNextPrompt({ text: "n next" });
    await stopRunningTurn(f, 2);
    await first;
    for (let i = 0; i < 20; i += 1) await settle();
    assert.equal(f.chat.queuedProjection().paused, true);

    f.chat.clearQueued(true);
    const cleared = f.chat.queuedProjection();
    assert.equal(cleared.count, 0);
    assert.equal(cleared.items.length, 0);
    assert.equal(cleared.paused, undefined);
    assert.equal(cleared.lastDelta, "discarded");
    assert.equal(f.chat.resumeQueue(), false);
    for (let i = 0; i < 10; i += 1) await settle();
    assert.equal(f.prompts.length, 1, "nothing sends after Discard");
    await f.chat.close();
  });
});
