// 40-11-02: acceptance edge coverage at the ChatService seam (40-11). Same
// in-memory SDK pairs as chatCreatingSession.test.ts — no real children, so
// nothing can hold mocha open. Every case asserts the immutable-capture
// contract: refusals produce no records/effects, replays never re-prompt,
// identical texts stay distinct, precision boundaries refuse.

import assert from "node:assert/strict";
import { deliverV1 } from "./support/v1Updates.js";
import { client, methods, type ClientConnection } from "@agentclientprotocol/sdk/unstable";
import type { CatalogEntry } from "../src/discovery/catalog.js";
import { createChatService, type ChatService } from "../src/application/chatService.js";
import type { ChatHooks } from "../src/chat/chatTypes.js";
import type { AcceptSubmitOutcome } from "../src/application/submissionTypes.js";
import { createChatRegistry } from "../src/chat/chatRegistry.js";
import { createMockAgent, DEFAULT_INITIALIZE_RESPONSE, type MockAgentOverrides } from "./mocks/agent.js";
import { TEST_CLIENT_VERSION, testV1Connection } from "./support/testInitialize.js";
import { mockSpawnedAgent, catalogEntry } from "./support/agentFixtures.js";
import type { AcpPeer } from "../src/protocol/peer.js";
import { deferred } from "./support/deferred.js";
import { noopLog } from "../src/util/log.js";

const SESSION_CAPS = { ...DEFAULT_INITIALIZE_RESPONSE, agentCapabilities: { loadSession: true } };

const ENTRY: CatalogEntry = catalogEntry("demo-agent");


type Fixture = {
  service: ChatService;
  requests: { prompt: unknown[]; newSession: unknown[] };
};

function serviceFixture(opts?: { agentOverrides?: MockAgentOverrides }): Fixture {
  const requests: { prompt: unknown[]; newSession: unknown[] } = { prompt: [], newSession: [] };
  const service = createChatService({
    registry: createChatRegistry(),
    catalog: () => [ENTRY],
    consent: { has: () => true },
    resolveCwd: async () => ({ dir: "/w" }),
    createHostDeps: () =>
      ({
        spawnAgent: () => mockSpawnedAgent(),
        createConnection: (_c: unknown, hooks: ChatHooks) => {
          const mock = createMockAgent({
            initialize: SESSION_CAPS,
            newSession: async params => { requests.newSession.push(params); return (opts?.agentOverrides?.newSession?.(params)) ?? { sessionId: "s1" }; },
            prompt: async params => { requests.prompt.push(params); return (opts?.agentOverrides?.prompt?.(params)) ?? { stopReason: "end_turn" as const }; },
          });
          const app = client({ name: "submission-acceptance-test" }).onNotification(
            methods.client.session.update,
            (ctx) => deliverV1(hooks, ctx.params),
          );
          const conn: ClientConnection = app.connect(mock.app);
          return testV1Connection(conn);
        },
        initialize: (peer: AcpPeer) => peer.initialize(),
        isAuthIntent: () => false,
        isAuthRequired: () => false,
        log: noopLog,
      }),
    log: noopLog,
  });
  service.attach({
    makeView: () => ({
      emit: () => {},
      onStateChange: () => {},
      onSessionInfo: () => {},
      onInteractionsChange: () => {},
    }),
    events: { chatRegistered: () => {}, loadOverlay: () => {} },
  });
  return { service, requests };
}

async function startedChat(f: Fixture): Promise<string> {
  const outcome = await f.service.startConversation(ENTRY);
  assert.strictEqual(outcome.status, "started");
  return (outcome as { chatId: string }).chatId;
}

const identity = (chatId: string) => ({ runtimeId: "rt-1", projectId: "pj-1", tabId: "tab-1", chatId });

const submit = (f: Fixture, chatId: string, over: Partial<Parameters<ChatService["acceptSubmission"]>[0]> = {}) =>
  f.service.acceptSubmission({ chatId, text: "hello", actionId: "act-1", draftRevision: 1, identity: identity(chatId), ...over });

function promptTextOf(request: unknown): string {
  const blocks = (request as { prompt: { type: string; text?: string }[] }).prompt;
  return blocks.filter(b => b.type === "text").map(b => b.text ?? "").join("");
}

describe("submissionAcceptance (40-11)", () => {
  it("first acceptance is captured and settled sent; the record is immutable", async () => {
    const f = serviceFixture();
    const chatId = await startedChat(f);
    const outcome = await submit(f, chatId);
    assert.strictEqual(outcome.status, "accepted-and-sent");
    const record = (outcome as Extract<AcceptSubmitOutcome, { status: "accepted-and-sent" }>).acceptance;
    assert.equal(record.text, "hello");
    assert.equal(record.draftRevision, 1);
    assert.equal(record.outcome, "sent");
    assert.equal(record.identity.runtimeId, "rt-1");
    assert.equal(record.identity.chatId, chatId);
  });

  it("action-id reuse with the SAME payload replays the record without a second prompt", async () => {
    const f = serviceFixture();
    const chatId = await startedChat(f);
    const first = await submit(f, chatId);
    const second = await submit(f, chatId);
    assert.strictEqual(first.status, "accepted-and-sent");
    assert.strictEqual(second.status, "replayed");
    const replayed = (second as Extract<AcceptSubmitOutcome, { status: "replayed" }>).acceptance;
    assert.equal(replayed.outcome, "sent");
    assert.equal(f.requests.prompt.length, 1, "no second prompt RPC");
  });

  it("action-id reuse with a DIFFERENT payload refuses without effects", async () => {
    const f = serviceFixture();
    const chatId = await startedChat(f);
    await submit(f, chatId);
    const clash = await submit(f, chatId, { text: "different" });
    assert.strictEqual(clash.status, "refused");
    assert.equal((clash as { reason: string }).reason, "action-conflict");
    assert.equal(f.requests.prompt.length, 1);
  });

  it("distinct identical-text actions stay distinct — two prompts", async () => {
    const f = serviceFixture();
    const chatId = await startedChat(f);
    const a = await submit(f, chatId, { actionId: "a" });
    const b = await submit(f, chatId, { actionId: "b" });
    assert.strictEqual(a.status, "accepted-and-sent");
    assert.strictEqual(b.status, "accepted-and-sent");
    assert.equal(f.requests.prompt.length, 2);
  });

  it("empty, malformed and oversized text refuse without consuming the draft or prompting", async () => {
    const f = serviceFixture();
    const chatId = await startedChat(f);
    const cases: [unknown, string][] = [
      ["", "empty-text"],
      [undefined, "malformed-text"],
      [123, "malformed-text"],
      ["x".repeat(100_001), "text-too-large"],
    ];
    for (const [text, reason] of cases) {
      const refused = await submit(f, chatId, { text: text as string });
      assert.strictEqual(refused.status, "refused", `text=${String(text).slice(0, 8)}`);
      assert.equal((refused as { reason: string }).reason, reason);
    }
    assert.equal(f.requests.newSession.length, 0, "refusals spawn no session");
    assert.equal(f.requests.prompt.length, 0, "refusals prompt nothing");
    // the draft was never consumed: a valid send still carries the same text
    const later = await submit(f, chatId, { text: "still here" });
    assert.strictEqual(later.status, "accepted-and-sent");
  });

  it("busy refusal retains input: no record effects while a turn runs", async () => {
    const entered = deferred<void>();
    const release = deferred<void>();
    const f = serviceFixture({
      agentOverrides: {
        prompt: async () => { entered.resolve(); await release.promise; return { stopReason: "end_turn" }; },
      },
    });
    const chatId = await startedChat(f);
    const first = submit(f, chatId, { actionId: "first" });
    await entered.promise;
    const busy = await submit(f, chatId, { actionId: "second", text: "while busy" });
    assert.strictEqual(busy.status, "refused");
    assert.equal((busy as { reason: string }).reason, "busy");
    release.resolve();
    assert.strictEqual((await first).status, "accepted-and-sent");
    assert.equal(f.requests.prompt.length, 1, "the busy send never prompted");
    // input retained: the same text is deliverable once the turn settled
    const retry = await submit(f, chatId, { actionId: "second-retry", text: "while busy" });
    assert.strictEqual(retry.status, "accepted-and-sent");
  });

  it("pre-accept interruption (chat closed) refuses with zero effects", async () => {
    const f = serviceFixture({
      agentOverrides: {
        prompt: async () => { throw new Error("must never be called"); },
      },
    });
    const chatId = await startedChat(f);
    await f.service.closeConversation(chatId);
    const refused = await submit(f, chatId, { actionId: "late" });
    assert.strictEqual(refused.status, "unknown-chat");
    assert.equal(f.requests.prompt.length, 0, "closed chat accepts nothing");
  });

  it("post-accept delivery failure without proof settles uncertain; replaying the same action never re-prompts", async () => {
    const f = serviceFixture({
      agentOverrides: {
        prompt: async () => { throw new Error("agent exploded"); },
      },
    });
    const chatId = await startedChat(f);
    const failed = await submit(f, chatId, { actionId: "doomed" });
    assert.strictEqual(failed.status, "uncertain");
    const failedRecord = (failed as Extract<AcceptSubmitOutcome, { status: "uncertain" }>).acceptance;
    assert.equal(failedRecord.outcome, "uncertain");
    assert.equal(failedRecord.text, "hello", "capture immutable through failure");
    // replay returns the recorded outcome — never a second prompt
    const replay = await f.service.acceptSubmission({
      chatId, text: "hello", actionId: "doomed", draftRevision: 1, identity: identity(chatId),
    });
    assert.strictEqual(replay.status, "replayed");
    assert.equal((replay as Extract<AcceptSubmitOutcome, { status: "replayed" }>).acceptance.outcome, "uncertain");
    assert.equal(f.requests.prompt.length, 1, "failure replay never re-prompts");
  });

  it("out-of-range draft revisions and malformed action ids refuse without effects", async () => {
    const f = serviceFixture();
    const chatId = await startedChat(f);
    for (const revision of [-1, 1.5, Number.MAX_SAFE_INTEGER + 1]) {
      const refused = await submit(f, chatId, { draftRevision: revision });
      assert.strictEqual(refused.status, "refused");
      assert.equal((refused as { reason: string }).reason, "draft-revision-out-of-range");
    }
    for (const actionId of ["", "x".repeat(129), 42 as unknown as string]) {
      const refused = await submit(f, chatId, { actionId });
      assert.strictEqual(refused.status, "refused");
      assert.equal((refused as { reason: string }).reason, "malformed-action-id");
    }
    assert.equal(f.requests.prompt.length, 0);
  });

  it("Unicode text stays exact through the acceptance→ACP serialization path", async () => {
    const f = serviceFixture();
    const chatId = await startedChat(f);
    const unicode = "héllo 🎉 é​́ combine 漢字 🇦🇹";
    const outcome = await submit(f, chatId, { text: unicode, actionId: "unicode" });
    assert.strictEqual(outcome.status, "accepted-and-sent");
    assert.equal(promptTextOf(f.requests.prompt[0]), unicode);
  });

  it("an acknowledged action never re-prompts (49-04)", async () => {
    const f = serviceFixture();
    const chatId = await startedChat(f);
    await submit(f, chatId, { actionId: "acked" });
    const store = f.service.acceptance();
    const id = identity(chatId);
    assert.equal(store.record(id, "acked")!.outcome, "sent");
    assert.deepEqual(store.ack(id, "acked"), { kind: "acked" });

    const replay = await submit(f, chatId, { actionId: "acked" });
    assert.strictEqual(replay.status, "replayed-acked");
    assert.equal(f.requests.prompt.length, 1, "an acknowledged action never re-prompts");
  });
});
