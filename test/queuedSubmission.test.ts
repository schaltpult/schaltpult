// 51-03 (QUEUE-01, QUEUE-02, QUEUE-03, FAIL-01): acceptance routes a busy
// browser submission into the chat-shared FIFO only when a failed-work owner
// port exists, settles every queued delivery under its own action id, and
// hands failed/uncertain settlements to that one port. Same in-memory SDK
// pairs as submissionAcceptance.test.ts — no real children.

import assert from "node:assert/strict";
import {
  client,
  methods,
  RequestError,
  type ClientConnection,
} from "@agentclientprotocol/sdk/unstable";
import type { CatalogEntry } from "../src/discovery/catalog.js";
import {
  createChatService,
  type ChatService,
} from "../src/application/chatService.js";
import type { AcceptSubmitOutcome } from "../src/application/submissionTypes.js";
import type { SubmissionAcceptanceRecord } from "../src/application/submissionAcceptance.js";
import { routeChatSubmission } from "../src/application/submissionRouting.js";
import { createChatRegistry, type ChatRegistry } from "../src/chat/chatRegistry.js";
import type { QueuedPromptProjection } from "../src/chat/promptQueue.js";
import {
  createMockAgent,
  DEFAULT_INITIALIZE_RESPONSE,
  type MockAgent,
  type MockAgentOverrides,
} from "./mocks/agent.js";
import { TEST_CLIENT_VERSION, testV1Connection } from "./support/testInitialize.js";
import { mockSpawnedAgent } from "./support/agentFixtures.js";
import { settle } from "./support/serverWaits.js";
import type { AcpPeer } from "../src/protocol/peer.js";
import { deferred } from "./support/deferred.js";
import { noopLog } from "../src/util/log.js";

const SESSION_CAPS = { ...DEFAULT_INITIALIZE_RESPONSE, agentCapabilities: { loadSession: true } };

const ENTRY: CatalogEntry = {
  name: "demo-agent",
  agentDefinition: { command: "mock" },
} as unknown as CatalogEntry;


/** The host-side port payload (51-03). Loose here so the RED run compiles
 * before the type exists; GREEN tightens nothing about the assertions. */
type Settlement = {
  chatId: string;
  agentName: string;
  actionId: string;
  ownerTabId: string;
  text: string;
  attachments: readonly unknown[];
  outcome: string;
  reason?: string;
  via: string;
};

type Fixture = {
  service: ChatService;
  registry: ChatRegistry;
  requests: { prompt: unknown[]; newSession: unknown[] };
  settlements: Settlement[];
  accepted: SubmissionAcceptanceRecord[];
  queuedChanges: QueuedPromptProjection[];
  logs: string[];
  /** Live accessor — the mock is created with the connection, after the fixture. */
  mock(): MockAgent;
};

function createFixture(opts?: {
  agentOverrides?: MockAgentOverrides;
  /** Absent = no failed-work owner; the shipped busy refusal must stay. */
  port?: boolean;
  /** Holds initialize until it resolves: the chat stays connecting. */
  initializeGate?: Promise<void>;
}): Fixture {
  const requests: { prompt: unknown[]; newSession: unknown[] } = { prompt: [], newSession: [] };
  const settlements: Settlement[] = [];
  const accepted: SubmissionAcceptanceRecord[] = [];
  const queuedChanges: QueuedPromptProjection[] = [];
  const logs: string[] = [];
  const registry = createChatRegistry();
  let mock!: MockAgent;
  const deps: Record<string, unknown> = {
    registry,
    catalog: () => [ENTRY],
    consent: { has: () => true },
    resolveCwd: async () => ({ dir: "/w" }),
    createHostDeps: () =>
      ({
        spawnAgent: () => mockSpawnedAgent(),
        createConnection: (_c: unknown, hooks: { onUpdate(params: unknown): void }) => {
          mock = createMockAgent({
            initialize: SESSION_CAPS,
            newSession: async (params) => {
              requests.newSession.push(params);
              return (opts?.agentOverrides?.newSession?.(params)) ?? { sessionId: "s1" };
            },
            prompt: async (params) => {
              requests.prompt.push(params);
              return (opts?.agentOverrides?.prompt?.(params)) ?? { stopReason: "end_turn" as const };
            },
          });
          const app = client({ name: "queued-submission-test" }).onNotification(
            methods.client.session.update,
            (ctx) => hooks.onUpdate(ctx.params),
          );
          const conn: ClientConnection = app.connect(mock.app);
          return testV1Connection(conn);
        },
        initialize: async (peer: AcpPeer) => {
          if (opts?.initializeGate !== undefined) await opts.initializeGate;
          return peer.initialize();
        },
        isAuthIntent: () => false,
        isAuthRequired: () => false,
        log: noopLog,
      }) as never,
    log: {
      error: (line: string) => logs.push(line),
      warn: (line: string) => logs.push(line),
      info: (line: string) => logs.push(line),
      debug: (line: string) => logs.push(line),
    },
  };
  if (opts?.port === true) {
    deps.onSubmissionSettled = (settlement: Settlement) => settlements.push(settlement);
  }
  const service = createChatService(deps as never);
  service.attach({
    makeView: () => ({
      emit: () => {},
      onStateChange: () => {},
      onSessionInfo: () => {},
      onInteractionsChange: () => {},
      onQueuedChange: (projection) => queuedChanges.push(projection),
    }),
    events: { chatRegistered: () => {}, loadOverlay: () => {} },
  });
  return { service, registry, requests, settlements, accepted, queuedChanges, logs, mock: () => mock };
}

async function startedChat(f: Fixture): Promise<string> {
  const outcome = await f.service.startConversation(ENTRY);
  assert.strictEqual(outcome.status, "started");
  return (outcome as { chatId: string }).chatId;
}

const identity = (chatId: string) => ({ runtimeId: "rt-1", projectId: "pj-1", tabId: "tab-1", chatId });

const accept = (
  f: Fixture,
  chatId: string,
  over: Partial<Parameters<ChatService["acceptSubmission"]>[0]> = {},
) => f.service.acceptSubmission({
  chatId,
  text: "hello",
  actionId: "act-1",
  draftRevision: 1,
  identity: identity(chatId),
  onAccepted: (record) => f.accepted.push(record),
  ...over,
});

const chatOf = (f: Fixture, chatId: string) => {
  const entry = f.registry.get(chatId);
  assert.ok(entry !== undefined, "chat is registered");
  return entry!.chat;
};

function promptTextOf(request: unknown): string {
  const blocks = (request as { prompt: { type: string; text?: string }[] }).prompt;
  return blocks.filter((b) => b.type === "text").map((b) => b.text ?? "").join("");
}

const recordOf = (outcome: AcceptSubmitOutcome): SubmissionAcceptanceRecord =>
  (outcome as { acceptance: SubmissionAcceptanceRecord }).acceptance;

// 51-03 adds these fields in GREEN; loose reads keep the RED run compiling.
const viewState = (item: unknown): string | undefined =>
  (item as { state?: string }).state;
const deltaOf = (projection: QueuedPromptProjection): string | undefined =>
  (projection as { lastDelta?: string }).lastDelta;

describe("51-03 queued submission route (QUEUE-01)", () => {
  it("a busy submission is accepted, queued, delivered after the running turn and settled sent", async () => {
    const entered = deferred<void>();
    const release = deferred<void>();
    const f = createFixture({
      port: true,
      agentOverrides: {
        prompt: async () => { entered.resolve(); await release.promise; return { stopReason: "end_turn" as const }; },
      },
    });
    const chatId = await startedChat(f);
    const chat = chatOf(f, chatId);
    const first = accept(f, chatId, { actionId: "t1", text: "first" });
    await entered.promise;
    f.accepted.length = 0;

    const queued = await accept(f, chatId, { actionId: "q1", text: "second" });
    assert.strictEqual(queued.status, "queued");
    assert.equal(f.accepted.length, 1, "onAccepted fired once for the queued submission");
    assert.equal(recordOf(queued).outcome, "accepted", "the capture stays accepted until delivery settles");
    assert.equal(chat.queuedProjection().count, 1, "the busy submission joined the shared FIFO");
    assert.equal(f.requests.prompt.length, 1, "nothing is delivered while the running turn owns the slot");

    release.resolve();
    assert.strictEqual((await first).status, "accepted-and-sent");
    await settle();

    assert.equal(f.requests.prompt.length, 2, "exactly one more prompt RPC for the queued item");
    assert.equal(promptTextOf(f.requests.prompt[1]), "second");
    assert.equal(
      f.service.acceptance().record(identity(chatId), "q1")?.outcome,
      "sent",
      "the queued item settled under its own action id",
    );
    assert.deepEqual(f.settlements, [], "a delivered queued item never reaches the failed-work port");
  });

  it("back-to-back same-tick sends enqueue in acceptance order", async () => {
    const entered = deferred<void>();
    const release = deferred<void>();
    const f = createFixture({
      port: true,
      agentOverrides: {
        prompt: async () => { entered.resolve(); await release.promise; return { stopReason: "end_turn" as const }; },
      },
    });
    const chatId = await startedChat(f);
    const first = accept(f, chatId, { actionId: "t1", text: "first" });
    await entered.promise;

    const one = accept(f, chatId, { actionId: "q1", text: "one" });
    const two = accept(f, chatId, { actionId: "q2", text: "two" });
    assert.strictEqual((await one).status, "queued");
    assert.strictEqual((await two).status, "queued");
    assert.equal(chatOf(f, chatId).queuedProjection().count, 2);

    release.resolve();
    await first;
    await settle();

    assert.deepEqual(
      f.requests.prompt.map(promptTextOf),
      ["first", "one", "two"],
      "the FIFO order equals acceptance order",
    );
  });

  it("without the owner port a busy send is still refused busy and queues nothing", async () => {
    const entered = deferred<void>();
    const release = deferred<void>();
    const f = createFixture({
      agentOverrides: {
        prompt: async () => { entered.resolve(); await release.promise; return { stopReason: "end_turn" as const }; },
      },
    });
    const chatId = await startedChat(f);
    const first = accept(f, chatId, { actionId: "t1", text: "first" });
    await entered.promise;

    const busy = await accept(f, chatId, { actionId: "q1", text: "while busy" });
    assert.strictEqual(busy.status, "refused");
    assert.equal((busy as { reason: string }).reason, "busy");
    assert.equal(chatOf(f, chatId).queuedProjection().count, 0, "a port-less service never queues");

    release.resolve();
    assert.strictEqual((await first).status, "accepted-and-sent");
    await settle();
    assert.equal(f.requests.prompt.length, 1, "the refused busy send never prompted");
  });

  it("replaying a queued action id never enqueues a second item", async () => {
    const entered = deferred<void>();
    const release = deferred<void>();
    const f = createFixture({
      port: true,
      agentOverrides: {
        prompt: async () => { entered.resolve(); await release.promise; return { stopReason: "end_turn" as const }; },
      },
    });
    const chatId = await startedChat(f);
    const first = accept(f, chatId, { actionId: "t1", text: "first" });
    await entered.promise;

    assert.strictEqual((await accept(f, chatId, { actionId: "q1", text: "second" })).status, "queued");
    const replay = await accept(f, chatId, { actionId: "q1", text: "second" });
    assert.strictEqual(replay.status, "replayed");
    assert.equal(chatOf(f, chatId).queuedProjection().count, 1, "a replay adds no second item");

    release.resolve();
    await first;
    await settle();
    assert.deepEqual(f.requests.prompt.map(promptTextOf), ["first", "second"]);
  });

  it("idle with a non-empty FIFO queues behind the waiting row (queue-steer §11.11)", async () => {
    const gates: Array<{ resolve(): void; promise: Promise<void> }> = [];
    const f = createFixture({
      port: true,
      agentOverrides: {
        prompt: async () => {
          const gate = deferred<void>();
          gates.push(gate);
          await gate.promise;
          return { stopReason: "end_turn" as const };
        },
      },
    });
    const chatId = await startedChat(f);
    const chat = chatOf(f, chatId);
    // Idle, but a waiting row exists before its drain microtask runs.
    chat.enqueuePrompt("waiting head");
    const second = accept(f, chatId, { actionId: "q2", text: "second" });
    const immediate = chat.queuedProjection();
    assert.equal(immediate.count, 2, "the idle submission joins the FIFO behind the waiting head");
    assert.deepEqual(immediate.items.map((item) => item.preview), ["waiting head", "second"]);
    assert.strictEqual((await second).status, "queued");

    for (let i = 0; i < 20 && f.requests.prompt.length < 1; i += 1) await settle();
    assert.equal(f.requests.prompt.length, 1, "only the waiting head drains");
    assert.equal(promptTextOf(f.requests.prompt[0]), "waiting head", "the head goes first");
    assert.equal(chat.queuedProjection().count, 1, "the new submission still waits");

    gates[0]!.resolve();
    for (let i = 0; i < 20 && f.requests.prompt.length < 2; i += 1) await settle();
    assert.equal(f.requests.prompt.length, 2);
    assert.equal(promptTextOf(f.requests.prompt[1]), "second");
    gates[1]?.resolve();
    await settle();
  });

  it("a submission while paused joins the back of the paused FIFO instead of sending (queue-steer §5.5)", async () => {
    const entered = deferred<void>();
    const release = deferred<void>();
    let call = 0;
    const f = createFixture({
      port: true,
      agentOverrides: {
        prompt: async () => {
          call += 1;
          if (call === 1) { entered.resolve(); await release.promise; return { stopReason: "cancelled" as const }; }
          return { stopReason: "end_turn" as const };
        },
      },
    });
    const chatId = await startedChat(f);
    const chat = chatOf(f, chatId);
    const first = accept(f, chatId, { actionId: "t1", text: "first" });
    await entered.promise;
    assert.strictEqual((await accept(f, chatId, { actionId: "q1", text: "q1" })).status, "queued");
    const identity = chat.turnIdentity();
    assert.equal(identity.status, "active");
    if (identity.status !== "active") return;
    assert.equal(await chat.cancelTurn({ generation: identity.generation, turnToken: identity.turnToken }), true);
    release.resolve();
    await first;
    await settle();
    const paused = chat.queuedProjection();
    assert.equal(paused.paused, true);
    assert.equal(paused.count, 1);
    assert.equal(chat.busyForSend(), true, "the paused FIFO still counts as busy for send");

    assert.strictEqual((await accept(f, chatId, { actionId: "q2", text: "q2" })).status, "queued");
    const after = chat.queuedProjection();
    assert.equal(after.count, 2);
    assert.equal(after.paused, true);
    assert.deepEqual(after.items.map((item) => item.preview), ["q1", "q2"]);
    assert.deepEqual(f.requests.prompt.map(promptTextOf), ["first"], "nothing sends while paused");

    assert.equal(chat.resumeQueue(), true);
    for (let i = 0; i < 20 && f.requests.prompt.length < 2; i += 1) await settle();
    assert.equal(promptTextOf(f.requests.prompt[1]!), "q1", "Send queued drains the head first");
  });
});

describe("51-03 failed and uncertain settlements (FAIL-01, D-01, D-02)", () => {
  const noticeTexts = (f: Fixture, chatId: string): string[] =>
    chatOf(f, chatId).snapshot().items
      .filter((item) => item.type === "notice")
      .map((item) => (item as { text: string }).text);

  it("a queued delivery the agent refuses settles failed, reaches the port once and leaves a transferred tombstone", async () => {
    const entered = deferred<void>();
    const release = deferred<void>();
    let call = 0;
    const f = createFixture({
      port: true,
      agentOverrides: {
        prompt: async () => {
          call += 1;
          if (call === 1) { entered.resolve(); await release.promise; return { stopReason: "end_turn" as const }; }
          throw new RequestError(-32602, "agent refused the prompt");
        },
      },
    });
    const chatId = await startedChat(f);
    const first = accept(f, chatId, { actionId: "t1", text: "first" });
    await entered.promise;
    assert.strictEqual((await accept(f, chatId, { actionId: "q1", text: "second" })).status, "queued");

    release.resolve();
    await first;
    await settle();

    assert.equal(f.settlements.length, 1, "the port took the payload exactly once");
    const settlement = f.settlements[0]!;
    assert.equal(settlement.outcome, "failed");
    assert.equal(settlement.via, "queued");
    assert.equal(settlement.actionId, "q1");
    assert.equal(settlement.ownerTabId, "tab-1");
    assert.equal(settlement.text, "second");
    assert.match(settlement.reason ?? "", /agent refused/);
    const id = identity(chatId);
    assert.equal(f.service.acceptance().record(id, "q1"), undefined, "the acceptance record no longer holds the text");
    const tombstone = f.service.acceptance().tombstone(id, "q1") as { transferred?: boolean } | undefined;
    assert.equal(tombstone?.transferred, true);
    assert.equal(noticeTexts(f, chatId).some((text) => text.includes("prompt failed")), false,
      "the failed-work row is the record, never a second transcript notice");
  });

  it("a queued delivery whose agent connection closes settles uncertain and is not listed as an uncertain tombstone", async () => {
    const entered = deferred<void>();
    const release = deferred<void>();
    let call = 0;
    const f = createFixture({
      port: true,
      agentOverrides: {
        prompt: async () => {
          call += 1;
          if (call === 1) { entered.resolve(); await release.promise; return { stopReason: "end_turn" as const }; }
          throw new RequestError(-32603, "connection lost");
        },
      },
    });
    const chatId = await startedChat(f);
    const first = accept(f, chatId, { actionId: "t1", text: "first" });
    await entered.promise;
    assert.strictEqual((await accept(f, chatId, { actionId: "q1", text: "second" })).status, "queued");

    release.resolve();
    await first;
    await settle();

    assert.equal(f.settlements.length, 1);
    assert.equal(f.settlements[0]!.outcome, "uncertain");
    assert.equal(f.settlements[0]!.via, "queued");
    assert.deepEqual(f.service.acceptance().uncertainTombstonesByOwner("tab-1"), [],
      "the failed store is the only holder of a transferred uncertain item");
  });

  it("direct idle sends settle failed and uncertain through the same port with via direct", async () => {
    const refused = createFixture({
      port: true,
      agentOverrides: { prompt: async () => { throw new RequestError(-32602, "agent refused"); } },
    });
    const refusedChat = await startedChat(refused);
    const failed = await accept(refused, refusedChat, { actionId: "d1" });
    assert.strictEqual(failed.status, "failed");
    assert.equal(refused.settlements.length, 1);
    assert.equal(refused.settlements[0]!.via, "direct");
    assert.equal(refused.settlements[0]!.outcome, "failed");
    assert.equal(refused.service.acceptance().record(identity(refusedChat), "d1"), undefined);

    const uncertain = createFixture({
      port: true,
      agentOverrides: { prompt: async () => { throw new RequestError(-32603, "connection lost"); } },
    });
    const uncertainChat = await startedChat(uncertain);
    const maybe = await accept(uncertain, uncertainChat, { actionId: "d2" });
    assert.strictEqual(maybe.status, "uncertain");
    assert.equal(uncertain.settlements.length, 1);
    assert.equal(uncertain.settlements[0]!.via, "direct");
    assert.equal(uncertain.settlements[0]!.outcome, "uncertain");
  });

  it("a held queued delivery stays silent and keeps its accepted record", async () => {
    const entered = deferred<void>();
    const release = deferred<void>();
    let call = 0;
    const f = createFixture({
      port: true,
      agentOverrides: {
        prompt: async () => {
          call += 1;
          if (call === 1) { entered.resolve(); await release.promise; return { stopReason: "end_turn" as const }; }
          throw new RequestError(-32602, "chat is not ready");
        },
      },
    });
    const chatId = await startedChat(f);
    const first = accept(f, chatId, { actionId: "t1", text: "first" });
    await entered.promise;
    assert.strictEqual((await accept(f, chatId, { actionId: "q1", text: "second" })).status, "queued");

    release.resolve();
    await first;
    await settle(4);

    assert.deepEqual(f.settlements, [], "a hold is not a settlement");
    assert.equal(chatOf(f, chatId).queuedProjection().count, 1, "the held item is still there");
    assert.equal(f.service.acceptance().record(identity(chatId), "q1")?.outcome, "accepted");
    assert.equal(noticeTexts(f, chatId).some((text) => text.includes("prompt failed")), false, "no failure notice on a hold");
    assert.deepEqual(f.queuedChanges.some((projection) => deltaOf(projection) === "failed"), false);
    await f.service.closeConversation(chatId);
  });

  it("an owner-carrying head is projected as delivering until its turn is active", async () => {
    const entered = deferred<void>();
    const release = deferred<void>();
    const second = deferred<void>();
    const secondRelease = deferred<void>();
    let call = 0;
    const f = createFixture({
      port: true,
      agentOverrides: {
        prompt: async () => {
          call += 1;
          if (call === 1) { entered.resolve(); await release.promise; return { stopReason: "end_turn" as const }; }
          second.resolve();
          await secondRelease.promise;
          return { stopReason: "end_turn" as const };
        },
      },
    });
    const chatId = await startedChat(f);
    const first = accept(f, chatId, { actionId: "t1", text: "first" });
    await entered.promise;
    assert.strictEqual((await accept(f, chatId, { actionId: "q1", text: "second" })).status, "queued");

    release.resolve();
    await first;
    await second.promise;

    const delivering = f.queuedChanges.filter((projection) =>
      projection.items.some((item) => viewState(item) === "delivering"));
    assert.equal(delivering.length, 1, "the handoff is projected exactly once");
    assert.equal(delivering[0]!.count, 0, "the delivering row is not a queued row");
    assert.equal(delivering[0]!.items[0]!.preview, "second");

    secondRelease.resolve();
    await settle();
    const latest = f.queuedChanges[f.queuedChanges.length - 1]!;
    assert.equal(latest.items.some((item) => viewState(item) === "delivering"), false, "the row is gone after promptSent");
    assert.equal(latest.count, 0);
  });

  it("an owner-carrying settle publishes one failed or uncertain delta; ownerless items never gain either", async () => {
    const entered = deferred<void>();
    const release = deferred<void>();
    let call = 0;
    const f = createFixture({
      port: true,
      agentOverrides: {
        prompt: async () => {
          call += 1;
          if (call === 1) { entered.resolve(); await release.promise; return { stopReason: "end_turn" as const }; }
          throw new RequestError(-32602, "agent refused");
        },
      },
    });
    const chatId = await startedChat(f);
    const first = accept(f, chatId, { actionId: "t1", text: "first" });
    await entered.promise;
    await accept(f, chatId, { actionId: "q1", text: "second" });
    release.resolve();
    await first;
    await settle();

    assert.equal(f.queuedChanges.filter((projection) => deltaOf(projection) === "failed").length, 1);
    assert.equal(f.queuedChanges.some((projection) => deltaOf(projection) === "uncertain"), false);

    const plain = createFixture({
      agentOverrides: { prompt: async () => { throw new RequestError(-32602, "agent refused"); } },
    });
    const plainChat = await startedChat(plain);
    chatOf(plain, plainChat).enqueuePrompt("ownerless");
    await settle();
    assert.equal(plain.queuedChanges.some((projection) => projection.items.some((item) => viewState(item) !== undefined)), false,
      "ownerless projections carry no delivering state");
    assert.equal(plain.queuedChanges.some((projection) =>
      deltaOf(projection) === "failed" || deltaOf(projection) === "uncertain"), false,
    "ownerless settles keep the shipped deltas");
  });

  it("a user cancel of a delivered queued turn settles sent and never calls the port", async () => {
    const entered = deferred<void>();
    const release = deferred<void>();
    const second = deferred<void>();
    const secondRelease = deferred<void>();
    let call = 0;
    const f = createFixture({
      port: true,
      agentOverrides: {
        prompt: async () => {
          call += 1;
          if (call === 1) { entered.resolve(); await release.promise; return { stopReason: "end_turn" as const }; }
          second.resolve();
          await secondRelease.promise;
          return { stopReason: "cancelled" as const };
        },
      },
    });
    const chatId = await startedChat(f);
    const chat = chatOf(f, chatId);
    const first = accept(f, chatId, { actionId: "t1", text: "first" });
    await entered.promise;
    await accept(f, chatId, { actionId: "q1", text: "second" });
    release.resolve();
    await first;
    await second.promise;

    const identityNow = chat.turnIdentity();
    assert.equal(identityNow.status, "active");
    assert.equal(await chat.cancelTurn(identityNow as { generation: number; turnToken: number }), true);
    secondRelease.resolve();
    await settle();

    assert.equal(f.service.acceptance().record(identity(chatId), "q1")?.outcome, "sent");
    assert.deepEqual(f.settlements, []);
  });
});

// 51-03 (QUEUE-02/QUEUE-03): acceptance order, identity and captured-cancel
// fencing at the aggregate/service layer. 51-RESEARCH Q4 says the fence is
// already correct — these are characterization cases unless one fails.
describe("51-03 QUEUE-02/QUEUE-03 aggregate evidence", () => {
  it("identical texts are two items with distinct wire ids and distinct action ids, delivered in order", async () => {
    const entered = deferred<void>();
    const release = deferred<void>();
    const f = createFixture({
      port: true,
      agentOverrides: {
        prompt: async () => { entered.resolve(); await release.promise; return { stopReason: "end_turn" as const }; },
      },
    });
    const chatId = await startedChat(f);
    const chat = chatOf(f, chatId);
    const first = accept(f, chatId, { actionId: "t1", text: "first" });
    await entered.promise;

    assert.strictEqual((await accept(f, chatId, { actionId: "a1", text: "same" })).status, "queued");
    assert.strictEqual((await accept(f, chatId, { actionId: "a2", text: "same" })).status, "queued");
    const items = chat.queuedProjection().items;
    assert.equal(items.length, 2);
    assert.notEqual(items[0]!.id, items[1]!.id, "the wire ids stay distinct");
    assert.ok(f.service.acceptance().record(identity(chatId), "a1"));
    assert.ok(f.service.acceptance().record(identity(chatId), "a2"));

    release.resolve();
    await first;
    await settle();
    assert.deepEqual(f.requests.prompt.map(promptTextOf), ["first", "same", "same"]);
  });

  it("removing the middle of three queued items keeps the other two in their original order", async () => {
    const entered = deferred<void>();
    const release = deferred<void>();
    const f = createFixture({
      port: true,
      agentOverrides: {
        prompt: async () => { entered.resolve(); await release.promise; return { stopReason: "end_turn" as const }; },
      },
    });
    const chatId = await startedChat(f);
    const chat = chatOf(f, chatId);
    const first = accept(f, chatId, { actionId: "t1", text: "first" });
    await entered.promise;

    for (const [actionId, text] of [["a", "A"], ["b", "B"], ["c", "C"]] as const) {
      assert.strictEqual((await accept(f, chatId, { actionId, text })).status, "queued");
    }
    const before = chat.queuedProjection().items.map((item) => item.id);
    assert.equal(chat.removeQueued(before[1]!), true);
    assert.deepEqual(chat.queuedProjection().items.map((item) => item.id), [before[0], before[2]]);

    release.resolve();
    await first;
    await settle();
    assert.deepEqual(f.requests.prompt.map(promptTextOf), ["first", "A", "C"]);
  });

  it("51 gap: remove and clear release a queued capture without failed work", async () => {
    const entered = deferred<void>();
    const release = deferred<void>();
    const f = createFixture({
      port: true,
      agentOverrides: {
        prompt: async () => { entered.resolve(); await release.promise; return { stopReason: "end_turn" as const }; },
      },
    });
    const chatId = await startedChat(f);
    const chat = chatOf(f, chatId);
    const first = accept(f, chatId, { actionId: "t1", text: "first" });
    await entered.promise;
    assert.strictEqual((await accept(f, chatId, { actionId: "a1", text: "A" })).status, "queued");
    assert.strictEqual((await accept(f, chatId, { actionId: "a2", text: "B" })).status, "queued");
    f.settlements.length = 0;

    assert.equal(chat.removeQueued(chat.queuedProjection().items[0]!.id), true);
    assert.equal(
      f.service.acceptance().record(identity(chatId), "a1"),
      undefined,
      "the removed capture is released",
    );
    assert.deepEqual(f.settlements, [], "a queue remove is not a failed-work settlement");

    chat.clearQueued();
    assert.equal(
      f.service.acceptance().record(identity(chatId), "a2"),
      undefined,
      "the cleared capture is released",
    );
    assert.deepEqual(f.settlements, [], "a queue clear is not a failed-work settlement");
    assert.equal(chat.queuedProjection().count, 0);

    release.resolve();
    await first;
    await settle();
    assert.deepEqual(f.requests.prompt.map(promptTextOf), ["first"], "nothing dropped is delivered");
  });

  it("R1: a captured T1 cancel cancels only T1 and pauses the queued item until resumed", async () => {
    const entered = deferred<void>();
    const release = deferred<void>();
    const f = createFixture({
      agentOverrides: {
        prompt: async () => { entered.resolve(); await release.promise; return { stopReason: "cancelled" as const }; },
      },
    });
    const chatId = await startedChat(f);
    const chat = chatOf(f, chatId);
    const first = chat.prompt("T1");
    await entered.promise;
    const captured = chat.turnIdentity();
    assert.equal(captured.status, "active");
    chat.enqueuePrompt("T2");

    assert.equal(await chat.cancelTurn(captured as { generation: number; turnToken: number }), true);
    await settle(2); // the cancel notification is a macrotask, not a microtask
    assert.equal(f.mock().received.cancel.length, 1, "exactly one session/cancel RPC");

    release.resolve();
    await first;
    await settle();
    assert.deepEqual(f.requests.prompt.map(promptTextOf), ["T1"], "the paused queue is untouched by the T1 cancel");
    assert.equal(chat.queuedProjection().paused, true);
    assert.equal(chat.queuedProjection().count, 1);
    assert.equal(chat.resumeQueue(), true, "Send queued releases the successor");
    await settle();
    assert.deepEqual(f.requests.prompt.map(promptTextOf), ["T1", "T2"], "the queued item still delivers once after resume");
  });

  it("R2: a captured T1 cancel after settlement returns false with zero cancel RPCs and leaves the queue intact", async () => {
    const entered = deferred<void>();
    const release = deferred<void>();
    const f = createFixture({
      agentOverrides: {
        prompt: async () => { entered.resolve(); await release.promise; return { stopReason: "end_turn" as const }; },
      },
    });
    const chatId = await startedChat(f);
    const chat = chatOf(f, chatId);
    const first = chat.prompt("T1");
    await entered.promise;
    const captured = chat.turnIdentity();
    release.resolve();
    await first;

    // Idle window: T2 is queued, T1 is already settled. cancelTurn's checks
    // run synchronously at call time, so the queue is observed before the
    // drain microtask can shift the item.
    chat.enqueuePrompt("T2");
    const before = chat.queuedProjection().count;
    const pending = chat.cancelTurn(captured as { generation: number; turnToken: number });
    assert.equal(chat.queuedProjection().count, before, "the queue is unchanged");
    assert.equal(await pending, false);
    await settle(2);
    assert.equal(f.mock().received.cancel.length, 0, "a retired token sends no cancel RPC");
    assert.equal(before, 1, "T2 was queued at the idle window");
    assert.deepEqual(f.requests.prompt.map(promptTextOf), ["T1", "T2"]);
  });

  it("post-promptSent: a T1 cancel after the successor minted its token is refused with zero cancel RPCs", async () => {
    const entered = deferred<void>();
    const release = deferred<void>();
    const second = deferred<void>();
    const secondRelease = deferred<void>();
    let call = 0;
    const f = createFixture({
      agentOverrides: {
        prompt: async () => {
          call += 1;
          if (call === 1) { entered.resolve(); await release.promise; return { stopReason: "end_turn" as const }; }
          second.resolve();
          await secondRelease.promise;
          return { stopReason: "end_turn" as const };
        },
      },
    });
    const chatId = await startedChat(f);
    const chat = chatOf(f, chatId);
    const first = chat.prompt("T1");
    await entered.promise;
    const captured = chat.turnIdentity();
    assert.equal(captured.status, "active");
    chat.enqueuePrompt("T2");

    release.resolve();
    await first;
    await second.promise;

    const successor = chat.turnIdentity();
    assert.equal(successor.status, "active");
    assert.equal(
      (successor as { turnToken: number }).turnToken,
      (captured as { turnToken: number }).turnToken + 1,
      "the successor turn minted its own token",
    );
    const pending = chat.cancelTurn(captured as { generation: number; turnToken: number });
    assert.deepEqual(chat.turnIdentity(), successor, "the successor turn is still running");
    assert.equal(await pending, false);
    await settle(2);
    assert.equal(f.mock().received.cancel.length, 0, "the delayed T1 cancel sent no RPC");

    secondRelease.resolve();
    await settle();
  });
});

describe("send-now on v1 while busy downgrades to queue (queue-steer §6.1)", () => {
  it("accepts the stale send-now intent into the FIFO and stores mode queue", async () => {
    const entered = deferred<void>();
    const release = deferred<void>();
    const f = createFixture({
      port: true,
      agentOverrides: {
        prompt: async () => { entered.resolve(); await release.promise; return { stopReason: "end_turn" as const }; },
      },
    });
    const chatId = await startedChat(f);
    const chat = chatOf(f, chatId);
    const first = accept(f, chatId, { actionId: "t1", text: "first" });
    await entered.promise;
    const downgraded = await accept(f, chatId, { actionId: "s1", text: "send now on v1", mode: "send-now" });
    assert.strictEqual(downgraded.status, "queued");
    const record = recordOf(downgraded);
    assert.equal(record.mode, "queue", "the stored submission records the v1 downgrade");
    assert.equal(chat.queuedProjection().count, 1, "it joins the FIFO and counts");
    assert.equal(f.requests.prompt.length, 1, "nothing is sent mid-turn on v1");

    release.resolve();
    await first;
    await settle();
    assert.equal(f.requests.prompt.length, 2);
    assert.equal(promptTextOf(f.requests.prompt[1]), "send now on v1");
    assert.equal(f.service.acceptance().record(identity(chatId), "s1")?.outcome, "sent");
  });
});

describe("queue until ready", () => {
  it("a submission while the chat connects routes to the queue and is delivered once ready", async () => {
    const gate = deferred<void>();
    const f = createFixture({ initializeGate: gate.promise });
    const started = f.service.startConversation(ENTRY);
    for (let i = 0; i < 50 && f.registry.all().length === 0; i += 1) await settle();
    const chatId = f.registry.all()[0]!.chatId;
    const chat = chatOf(f, chatId);
    for (let i = 0; i < 50 && chat.state().lifecycle.phase !== "connecting"; i += 1) await settle();
    assert.equal(chat.state().lifecycle.phase, "connecting");
    assert.equal(chat.busyForSend(), true, "a connecting chat is busy for send");
    // The VS Code composer routes with the queue always available.
    assert.equal(routeChatSubmission(chat, { queueAvailable: true }), "queue");
    chat.enqueuePrompt("early");
    for (let i = 0; i < 20; i += 1) await settle();
    assert.equal(f.requests.prompt.length, 0, "nothing is sent before the chat is ready");

    gate.resolve();
    const outcome = await started;
    assert.equal(outcome.status, "started");
    for (let i = 0; i < 200 && f.requests.prompt.length === 0; i += 1) await settle();
    assert.deepEqual(f.requests.prompt.map(promptTextOf), ["early"], "the queued prompt is delivered once ready");
    assert.equal(chat.busyForSend(), false, "ready and idle again after delivery");
  });
});
