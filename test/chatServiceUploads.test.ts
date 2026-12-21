// 55-05 (UP-06): the application-level release matrix for queued bytes.
// Exactly one owner crosses draft → submission → released: a sent submission
// fires onSubmissionSent once, a dropped queued item fires onSubmissionDropped
// once, and cancel, hold, refusal and replay fire neither. Same in-memory SDK
// pairs as queuedSubmission.test.ts — no real children.
import assert from "node:assert/strict";
import {
  client,
  methods,
  RequestError,
  type ClientConnection,
} from "@agentclientprotocol/sdk/unstable";
import type { CatalogEntry } from "../src/discovery/catalog.js";
import { createChatRegistry, type ChatRegistry } from "../src/chat/chatRegistry.js";
import { createChatService, type ChatService } from "../src/application/chatService.js";
import {
  createMockAgent,
  DEFAULT_INITIALIZE_RESPONSE,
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


type Pair = [chatId: string, actionId: string];

type Fixture = {
  service: ChatService;
  registry: ChatRegistry;
  sent: Pair[];
  dropped: Pair[];
  prompts: string[];
};

function createFixture(opts?: {
  agentOverrides?: MockAgentOverrides;
  /** Absent = no failed-work owner; the shipped busy refusal must stay. */
  port?: boolean;
}): Fixture {
  const sent: Pair[] = [];
  const dropped: Pair[] = [];
  const prompts: string[] = [];
  const registry = createChatRegistry();
  const deps: Record<string, unknown> = {
    registry,
    catalog: () => [ENTRY],
    consent: { has: () => true },
    resolveCwd: async () => ({ dir: "/w" }),
    createHostDeps: () =>
      ({
        spawnAgent: () => mockSpawnedAgent(),
        createConnection: (_c: unknown, hooks: { onUpdate(params: unknown): void }) => {
          const mock = createMockAgent({
            initialize: SESSION_CAPS,
            newSession: async () => ({ sessionId: "s1" }),
            prompt: async (params) => {
              prompts.push(String((params as { prompt: { type: string; text?: string }[] }).prompt
                .filter(block => block.type === "text")
                .map(block => block.text ?? "")
                .join("")));
              return (opts?.agentOverrides?.prompt?.(params)) ?? { stopReason: "end_turn" as const };
            },
          });
          const app = client({ name: "chat-service-uploads-test" }).onNotification(
            methods.client.session.update,
            (ctx) => hooks.onUpdate(ctx.params),
          );
          const conn: ClientConnection = app.connect(mock.app);
          return testV1Connection(conn);
        },
        initialize: (peer: AcpPeer) => peer.initialize(),
        isAuthIntent: () => false,
        isAuthRequired: () => false,
        log: noopLog,
      }) as never,
    onSubmissionSent: (chatId: string, actionId: string) => sent.push([chatId, actionId]),
    onSubmissionDropped: (chatId: string, actionId: string) => dropped.push([chatId, actionId]),
    log: noopLog,
  };
  if (opts?.port === true) deps.onSubmissionSettled = () => {};
  const service = createChatService(deps as never);
  service.attach({
    makeView: () => ({
      emit: () => {},
      onStateChange: () => {},
      onSessionInfo: () => {},
      onInteractionsChange: () => {},
      onQueuedChange: () => {},
    }),
    events: { chatRegistered: () => {}, loadOverlay: () => {} },
  });
  return { service, registry, sent, dropped, prompts };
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
  ...over,
});

const chatOf = (f: Fixture, chatId: string) => {
  const entry = f.registry.get(chatId);
  assert.ok(entry !== undefined, "chat is registered");
  return entry!.chat;
};

describe("55-05 application release matrix", () => {
  it("an accepted direct send fires onSubmissionSent exactly once", async () => {
    const f = createFixture();
    const chatId = await startedChat(f);
    const outcome = await accept(f, chatId, { actionId: "direct-1", text: "hello" });
    assert.strictEqual(outcome.status, "accepted-and-sent");
    assert.deepEqual(f.sent, [[chatId, "direct-1"]]);
    assert.deepEqual(f.dropped, []);
    await f.service.closeConversation(chatId);
  });

  it("Remove, Clear and disposal each fire onSubmissionDropped once per dropped item", async () => {
    const entered = deferred<void>();
    const release = deferred<void>();
    const f = createFixture({
      port: true,
      agentOverrides: { prompt: async () => { entered.resolve(); await release.promise; return { stopReason: "end_turn" as const }; } },
    });
    const chatId = await startedChat(f);
    const chat = chatOf(f, chatId);
    const first = accept(f, chatId, { actionId: "hold-1", text: "hold" });
    await entered.promise;
    f.sent.length = 0;

    await accept(f, chatId, { actionId: "remove-1", text: "remove me" });
    await accept(f, chatId, { actionId: "clear-1", text: "clear me" });
    const queued = chat.queuedProjection().items;
    assert.equal(queued.length, 2);

    assert.equal(chat.removeQueued(queued[0]!.id), true);
    assert.deepEqual(f.dropped, [[chatId, "remove-1"]]);
    chat.clearQueued();
    assert.deepEqual(f.dropped, [[chatId, "remove-1"], [chatId, "clear-1"]]);
    assert.deepEqual(f.sent, [], "a drop is never a sent release");

    // A disposed chat drops its remaining queued owners exactly once.
    await accept(f, chatId, { actionId: "dispose-1", text: "dispose me" });
    await f.service.closeConversation(chatId);
    assert.deepEqual(f.dropped, [[chatId, "remove-1"], [chatId, "clear-1"], [chatId, "dispose-1"]]);
    assert.equal(f.sent.some(pair => pair[1] === "dispose-1"), false, "disposal is a drop, never a sent release");
    release.resolve();
    await first.catch(() => undefined);
  });

  it("a cancelled turn, a hold re-insert and every refusal fire neither release hook", async () => {
    // Cancelled direct turn: the bytes move to failed work, not released.
    const cancelled = createFixture({
      port: true,
      agentOverrides: { prompt: async () => { throw new RequestError(-32800, "cancelled"); } },
    });
    const cancelledChat = await startedChat(cancelled);
    await accept(cancelled, cancelledChat, { actionId: "cancel-1", text: "cancelled" });
    await settle();
    // Phase 49/51: a cancelled attempt was delivered and settles sent once;
    // the release matrix only ever refuses a DROP for it.
    assert.deepEqual(cancelled.sent, [[cancelledChat, "cancel-1"]], "a cancelled turn settles sent once");
    assert.deepEqual(cancelled.dropped, [], "a cancelled turn is never a drop");
    await cancelled.service.closeConversation(cancelledChat);

    // HOLD: the queued delivery re-inserts, so its record stays accepted and
    // neither hook fires.
    const entered = deferred<void>();
    const release = deferred<void>();
    const held = createFixture({
      port: true,
      agentOverrides: {
        prompt: async () => {
          if (held.prompts.length === 1) { entered.resolve(); await release.promise; return { stopReason: "end_turn" as const }; }
          throw new RequestError(-32602, "chat is not ready");
        },
      },
    });
    const heldChat = await startedChat(held);
    const first = accept(held, heldChat, { actionId: "hold-first", text: "first" });
    await entered.promise;
    held.sent.length = 0;
    await accept(held, heldChat, { actionId: "hold-queued", text: "second" });
    release.resolve();
    await first;
    await settle();
    assert.equal(held.sent.some(pair => pair[1] === "hold-queued"), false, "a hold re-insert releases nothing");
    assert.deepEqual(held.sent.filter(pair => pair[1] === "hold-first"), [[heldChat, "hold-first"]], "the delivered direct attempt still settles sent once");
    assert.deepEqual(held.dropped, []);
    assert.equal(chatOf(held, heldChat).queuedProjection().count, 1, "the held item is still queued");
    assert.equal(held.service.acceptance().record(identity(heldChat), "hold-queued")?.outcome, "accepted");
    await held.service.closeConversation(heldChat);

    // Refusals: busy (no failed-work owner), empty text, malformed id, conflict.
    const busyEntered = deferred<void>();
    const busyRelease = deferred<void>();
    const busy = createFixture({
      agentOverrides: { prompt: async () => { busyEntered.resolve(); await busyRelease.promise; return { stopReason: "end_turn" as const }; } },
    });
    const busyChat = await startedChat(busy);
    const busyFirst = accept(busy, busyChat, { actionId: "busy-first", text: "hold" });
    await busyEntered.promise;
    busy.sent.length = 0;
    assert.strictEqual((await accept(busy, busyChat, { actionId: "busy-2", text: "later" })).status, "refused");
    assert.deepEqual(busy.sent, [], "a busy refusal releases nothing");
    assert.deepEqual(busy.dropped, []);
    busyRelease.resolve();
    await busyFirst;
    await busy.service.closeConversation(busyChat);

    const refused = createFixture();
    const refusedChat = await startedChat(refused);
    assert.strictEqual((await accept(refused, refusedChat, { actionId: "empty-1", text: "" })).status, "refused");
    assert.strictEqual((await accept(refused, refusedChat, { actionId: "", text: "x" })).status, "refused");
    assert.strictEqual((await accept(refused, refusedChat, { actionId: "conflict-1", text: "first" })).status, "accepted-and-sent");
    refused.sent.length = 0;
    const conflict = await accept(refused, refusedChat, { actionId: "conflict-1", text: "different" });
    assert.strictEqual(conflict.status, "refused");
    assert.deepEqual(refused.sent, [], "a refused acceptance releases nothing");
    assert.deepEqual(refused.dropped, []);
    await refused.service.closeConversation(refusedChat);
  });

  it("a replay of an accepted action id fires neither hook and prompts once", async () => {
    const entered = deferred<void>();
    const release = deferred<void>();
    const f = createFixture({
      port: true,
      agentOverrides: { prompt: async () => { entered.resolve(); await release.promise; return { stopReason: "end_turn" as const }; } },
    });
    const chatId = await startedChat(f);
    const first = accept(f, chatId, { actionId: "replay-hold", text: "hold" });
    await entered.promise;
    f.sent.length = 0;

    const queued = await accept(f, chatId, { actionId: "replay-1", text: "once", draftRevision: 2 });
    assert.strictEqual(queued.status, "queued");
    const replayed = await accept(f, chatId, { actionId: "replay-1", text: "once", draftRevision: 2 });
    assert.strictEqual(replayed.status, "replayed");
    assert.deepEqual(f.sent, [], "a replay releases nothing");
    assert.deepEqual(f.dropped, []);
    assert.equal(f.prompts.length, 1, "the replay never calls the agent again");
    assert.equal(f.service.acceptance().record(identity(chatId), "replay-1")?.outcome, "accepted");

    release.resolve();
    await first;
    await settle();
    assert.deepEqual(f.sent.filter(pair => pair[1] === "replay-1"), [[chatId, "replay-1"]], "the one delivery still settles sent once");
    assert.deepEqual(f.sent.filter(pair => pair[1] === "replay-1").length, 1, "a replay adds no release");
    assert.equal(f.prompts.length, 2, "exactly one prompt for the queued item");
    await f.service.closeConversation(chatId);
  });
});
