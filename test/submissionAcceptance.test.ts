// 40-11-02: acceptance edge coverage at the ChatService seam (40-11). Same
// in-memory SDK pairs as chatCreatingSession.test.ts — no real children, so
// nothing can hold mocha open. Every case asserts the immutable-capture
// contract: refusals produce no records/effects, replays never re-prompt,
// identical texts stay distinct, precision boundaries refuse.

import assert from "node:assert/strict";
import { deliverV1 } from "./support/v1Updates.js";
import { createHash } from "node:crypto";
import { client, methods, type ClientConnection } from "@agentclientprotocol/sdk/unstable";
import type { CatalogEntry } from "../src/discovery/catalog.js";
import { createChatService, type ChatService } from "../src/application/chatService.js";
import type { AcceptSubmitOutcome } from "../src/application/submissionTypes.js";
import {
  createSubmissionAcceptance,
  type AcceptanceVerdict,
  type SubmissionAcceptanceRecord,
  type SubmissionIdentity,
} from "../src/application/submissionAcceptance.js";
import { createChatRegistry } from "../src/chat/chatRegistry.js";
import { createMockAgent, DEFAULT_INITIALIZE_RESPONSE, type MockAgentOverrides } from "./mocks/agent.js";
import { TEST_CLIENT_VERSION, testV1Connection } from "./support/testInitialize.js";
import { mockSpawnedAgent } from "./support/agentFixtures.js";
import type { AcpPeer } from "../src/protocol/peer.js";
import { deferred } from "./support/deferred.js";
import { noopLog } from "../src/util/log.js";

const SESSION_CAPS = { ...DEFAULT_INITIALIZE_RESPONSE, agentCapabilities: { loadSession: true } };

const ENTRY: CatalogEntry = {
  name: "demo-agent",
  agentDefinition: { command: "mock" },
} as unknown as CatalogEntry;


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
        createConnection: (_c: unknown, hooks: { onUpdate(params: unknown): void }) => {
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
      }) as never,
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

// 49-04 (D-12/D-14/D-17): the store itself, no ChatService. Descriptors are
// captured without bytes; uncertain is terminal; omitted attachments are [].
const STORE_IDENTITY: SubmissionIdentity = {
  runtimeId: "rt-1",
  projectId: "pj-1",
  chatId: "chat-1",
  tabId: "tab-1",
};

function memoryStore() {
  return createSubmissionAcceptance({ busy: () => false, log: noopLog });
}

function acceptedRecord(verdict: AcceptanceVerdict): SubmissionAcceptanceRecord {
  assert.strictEqual(verdict.status, "accepted");
  return (verdict as Extract<AcceptanceVerdict, { status: "accepted" }>).record;
}

describe("submissionAcceptance store (49-04)", () => {
  it("captures attachment descriptors frozen and settles uncertain terminally", () => {
    const store = memoryStore();
    const record = acceptedRecord(store.accept({
      identity: STORE_IDENTITY,
      actionId: "a1",
      text: "hello",
      draftRevision: 1,
      attachments: [{ id: "f1", name: "x.png", kind: "image", size: 3 }],
    }));
    assert.deepEqual(record.attachments, [{ id: "f1", name: "x.png", kind: "image", size: 3 }]);
    assert.equal(record.outcome, "accepted");
    assert.equal(Object.isFrozen(record.attachments), true, "descriptor array is frozen");
    assert.equal(Object.isFrozen(record.attachments[0]), true, "each descriptor is frozen");

    const uncertain = store.settle(record, "uncertain");
    assert.equal(uncertain.outcome, "uncertain");
    assert.equal(store.settle(uncertain, "sent").outcome, "uncertain", "uncertain never transitions out");
  });

  it("resolves an in-flight replay before the busy gate", () => {
    let busy = false;
    const store = createSubmissionAcceptance({ busy: () => busy, log: noopLog });
    const request = { identity: STORE_IDENTITY, actionId: "a3", text: "hello", draftRevision: 1 };
    const first = acceptedRecord(store.accept(request));
    busy = true;
    const replay = store.accept(request);
    assert.strictEqual(replay.status, "replayed");
    assert.strictEqual((replay as Extract<AcceptanceVerdict, { status: "replayed" }>).record, first);
  });

  it("returns live records in acceptance order, not lexical action-id order", () => {
    const store = memoryStore();
    const originalNow = Date.now;
    Date.now = () => 1_000;
    try {
      store.accept({ identity: STORE_IDENTITY, actionId: "zzz", text: "first", draftRevision: 1 });
      store.accept({ identity: STORE_IDENTITY, actionId: "aaa", text: "second", draftRevision: 1 });
    } finally {
      Date.now = originalNow;
    }
    assert.deepEqual(store.byOwner("tab-1").map(record => record.actionId), ["zzz", "aaa"]);
  });

  it("refuses whitespace-only text and malformed descriptors recordless", () => {
    const store = memoryStore();
    const blank = store.accept({ identity: STORE_IDENTITY, actionId: "blank", text: "  \n\t ", draftRevision: 1 });
    assert.strictEqual(blank.status, "refused");
    assert.equal((blank as Extract<AcceptanceVerdict, { status: "refused" }>).reason, "empty-text");

    // 55-02: an attachments-only send is legal; whitespace-only text with no
    // attachment descriptor stays empty-text.
    const attachmentsOnly = store.accept({
      identity: STORE_IDENTITY,
      actionId: "attachments-only",
      text: "",
      draftRevision: 1,
      attachments: [{ id: "f", name: "notes.txt", kind: "file" }],
    });
    assert.strictEqual(attachmentsOnly.status, "accepted");
    assert.deepEqual(
      (attachmentsOnly as Extract<AcceptanceVerdict, { status: "accepted" }>).record.attachments,
      [{ id: "f", name: "notes.txt", kind: "file" }],
    );
    const whitespaceWithAttachment = store.accept({
      identity: STORE_IDENTITY,
      actionId: "whitespace-with-attachment",
      text: "  \n",
      draftRevision: 1,
      attachments: [{ id: "g", name: "notes.txt", kind: "file" }],
    });
    assert.strictEqual(whitespaceWithAttachment.status, "accepted");
    const whitespaceNoAttachment = store.accept({
      identity: STORE_IDENTITY,
      actionId: "whitespace-no-attachment",
      text: "  \n",
      draftRevision: 1,
    });
    assert.strictEqual(whitespaceNoAttachment.status, "refused");
    assert.equal((whitespaceNoAttachment as Extract<AcceptanceVerdict, { status: "refused" }>).reason, "empty-text");

    const malformed: unknown[] = [
      [{ id: "", name: "x", kind: "image" }],
      [{ id: "x".repeat(129), name: "x", kind: "image" }],
      [{ id: "f", name: "", kind: "image" }],
      [{ id: "f", name: "x".repeat(513), kind: "image" }],
      [{ id: "f", name: "x", kind: "" }],
      [{ id: "f", name: "x", kind: "image", size: -1 }],
      [{ id: "f", name: "x", kind: "image", size: 1.5 }],
      Array.from({ length: 33 }, (_, i) => ({ id: `f${i}`, name: `n${i}`, kind: "image" })),
    ];
    for (const attachments of malformed) {
      const refused = store.accept({
        identity: STORE_IDENTITY,
        actionId: "bad",
        text: "hello",
        draftRevision: 1,
        attachments: attachments as never,
      });
      assert.strictEqual(refused.status, "refused");
      assert.equal((refused as Extract<AcceptanceVerdict, { status: "refused" }>).reason, "malformed-attachments");
    }
    assert.equal(store.record(STORE_IDENTITY, "bad"), undefined, "refusals create no record");
    assert.equal(store.record(STORE_IDENTITY, "blank"), undefined);
  });
});

// 49-04 (D-15/D-16): ack replaces the live record with a digest tombstone that
// still blocks reacceptance; owner release tombstones settled work and defers
// in-flight work to its settle.
const sha256 = (value: string) => createHash("sha256").update(Buffer.from(value, "utf8")).digest("hex");

describe("submissionAcceptance ack and release (49-04)", () => {
  it("acknowledging a settled record leaves only a digest tombstone", () => {
    const store = memoryStore();
    const record = acceptedRecord(store.accept({
      identity: STORE_IDENTITY,
      actionId: "a1",
      text: "hello",
      draftRevision: 1,
      attachments: [{ id: "f1", name: "x.png", kind: "image", size: 3 }],
    }));
    store.settle(record, "sent");

    assert.deepEqual(store.ack(STORE_IDENTITY, "a1"), { kind: "acked" });
    assert.equal(store.record(STORE_IDENTITY, "a1"), undefined);
    const tombstone = store.tombstone(STORE_IDENTITY, "a1");
    assert.ok(tombstone);
    assert.equal(tombstone.outcome, "sent");
    assert.equal(tombstone.actionId, "a1");
    assert.equal(tombstone.digest, sha256("hello"));
    assert.equal("text" in tombstone, false, "no payload text");
    assert.equal("attachments" in tombstone, false, "no descriptors");

    const second = store.ack(STORE_IDENTITY, "a1");
    assert.deepEqual(second, { kind: "acked" }, "ack is idempotent");
    assert.equal(store.tombstone(STORE_IDENTITY, "a1")!.digest, sha256("hello"));
  });

  it("refuses to acknowledge an in-flight record and reports unknown ids", () => {
    const store = memoryStore();
    acceptedRecord(store.accept({ identity: STORE_IDENTITY, actionId: "live", text: "hello", draftRevision: 1 }));
    assert.deepEqual(store.ack(STORE_IDENTITY, "live"), { kind: "in-flight" });
    assert.ok(store.record(STORE_IDENTITY, "live"), "in-flight payload is retained");
    assert.deepEqual(store.ack(STORE_IDENTITY, "nope"), { kind: "unknown" });
    assert.equal(store.tombstone(STORE_IDENTITY, "nope"), undefined);
  });

  it("drops an accepted record without writing a tombstone (51 gap)", () => {
    const store = memoryStore();
    const record = acceptedRecord(store.accept({
      identity: STORE_IDENTITY,
      actionId: "dropped",
      text: "hello",
      draftRevision: 1,
    }));

    assert.equal(store.drop(record), true);
    assert.equal(store.record(STORE_IDENTITY, "dropped"), undefined, "the capture is released");
    assert.equal(store.tombstone(STORE_IDENTITY, "dropped"), undefined, "a drop is not a sent/failed claim");
    assert.deepEqual(store.ack(STORE_IDENTITY, "dropped"), { kind: "unknown" });
    assert.deepEqual(store.byOwner(STORE_IDENTITY.tabId), []);
    assert.equal(store.drop(record), false, "a repeated drop is inert");
  });

  it("rejects a tombstoned action payload and replays the tombstone for the same payload", () => {
    const store = memoryStore();
    const record = acceptedRecord(store.accept({
      identity: STORE_IDENTITY,
      actionId: "a1",
      text: "hello",
      draftRevision: 1,
      attachments: [{ id: "f1", name: "x.png", kind: "image", size: 3 }],
    }));
    store.settle(record, "sent");
    store.ack(STORE_IDENTITY, "a1");

    const replay = store.accept({
      identity: STORE_IDENTITY,
      actionId: "a1",
      text: "hello",
      draftRevision: 1,
      attachments: [{ id: "f1", name: "x.png", kind: "image", size: 3 }],
    });
    assert.strictEqual(replay.status, "replayed-tombstone");
    assert.equal((replay as Extract<AcceptanceVerdict, { status: "replayed-tombstone" }>).tombstone.digest, sha256("hello"));
    assert.equal(store.record(STORE_IDENTITY, "a1"), undefined, "no second record");

    const textClash = store.accept({ identity: STORE_IDENTITY, actionId: "a1", text: "different", draftRevision: 1 });
    assert.strictEqual(textClash.status, "refused");
    assert.equal((textClash as Extract<AcceptanceVerdict, { status: "refused" }>).reason, "action-conflict");

    const descriptorClash = store.accept({
      identity: STORE_IDENTITY,
      actionId: "a1",
      text: "hello",
      draftRevision: 1,
      attachments: [{ id: "f2", name: "y.png", kind: "image", size: 3 }],
    });
    assert.strictEqual(descriptorClash.status, "refused", "descriptor drift is a conflict too");
  });

  it("releases an owner: settled records tombstone at once, in-flight ones on settle", () => {
    const store = memoryStore();
    const owner = STORE_IDENTITY;
    const other = { ...STORE_IDENTITY, tabId: "tab-2" };
    const sent = acceptedRecord(store.accept({ identity: owner, actionId: "a", text: "one", draftRevision: 1 }));
    store.settle(sent, "sent");
    const failed = acceptedRecord(store.accept({ identity: owner, actionId: "b", text: "two!", draftRevision: 1 }));
    store.settle(failed, "failed", "boom", "busy");
    const inFlight = acceptedRecord(store.accept({ identity: owner, actionId: "c", text: "three", draftRevision: 1 }));
    const untouched = acceptedRecord(store.accept({ identity: other, actionId: "d", text: "four", draftRevision: 1 }));

    assert.equal(store.pendingTextChars("tab-1"), "one".length + "two!".length + "three".length);
    assert.equal(store.releaseOwner("tab-1"), 2);
    assert.equal(store.record(owner, "a"), undefined);
    assert.equal(store.record(owner, "b"), undefined);
    assert.equal(store.tombstone(owner, "a")!.outcome, "sent");
    assert.equal(store.tombstone(owner, "b")!.outcome, "failed");
    assert.strictEqual(store.record(owner, "c"), inFlight, "in-flight survives until it settles");

    store.settle(inFlight, "sent");
    assert.equal(store.record(owner, "c"), undefined, "tombstoned when it settled");
    assert.equal(store.tombstone(owner, "c")!.outcome, "sent");
    assert.equal(store.pendingTextChars("tab-1"), 0);

    assert.strictEqual(store.record(other, "d"), untouched, "another owner is untouched");
    assert.equal(store.tombstone(other, "d"), undefined);
    assert.equal(store.releaseOwner("tab-1"), 0, "nothing left to release");
  });
});
