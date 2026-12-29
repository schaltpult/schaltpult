// 17-01 Task 1 (QUEUE-01/04/05): the host-owned prompt queue in the chat
// aggregate — FIFO order, one-per-settle delivery (normal AND cancelled
// settle), waiting-never-flushes, hold-vs-fail-drop classification, reconnect
// survival, re-entrancy (deferred drain), creatingSession enqueue + the
// history seam. Harness analog: test/chatAggregate.test.ts makeFixture.


import assert from "node:assert";
import { RequestError, type LoadSessionResponse, type NewSessionResponse, type PromptResponse } from "@agentclientprotocol/sdk/unstable";
import type { ChatAggregate, OutEnvelope } from "../src/chat/chatTypes.js";
import { isAuthRequired } from "../src/util/errors.js";
import { createMockAgent, DEFAULT_INITIALIZE_RESPONSE } from "./mocks/agent.js";
import { createPromptQueue, nextPromptIds, queuedPromptIds, type QueuedPromptProjection } from "../src/chat/promptQueue.js";
import { fakeSpawned } from "./support/fakeSpawned.js";
import { deferred } from "./support/deferred.js";
import { silentOwner } from "./support/submissionOwner.js";
import { sinkLog } from "./support/recordingLog.js";
import { aggregateFixture } from "./support/aggregateFixture.js";
import { settle, settleTicks } from "./support/ticks.js";
import { descriptor } from "./support/attachmentDraft.js";


type Fixture = {
  chat: ChatAggregate;
  spawned: ReturnType<typeof fakeSpawned>;
  mock: ReturnType<typeof createMockAgent>;
  envelopes: OutEnvelope[];
  queuedChanges: QueuedPromptProjection[];
  deliveries: Array<{ text: string; firstPrompt: boolean; sessionId: string }>;
  logs: string[];
};

function makeFixture(
  mock = createMockAgent(),
  hooks: { onQueuedChange?: (projection: QueuedPromptProjection) => void } = {},
): Fixture {
  const logs: string[] = [];
  const f = aggregateFixture({
    mock,
    chatId: "chat-1",
    connectionLabel: "test",
    isAuthRequired,
    log: sinkLog((line: string) => logs.push(line)),
    ...(hooks.onQueuedChange === undefined ? {} : { onQueuedChange: hooks.onQueuedChange }),
  });
  return {
    chat: f.chat,
    spawned: f.spawned,
    mock,
    envelopes: f.envelopes,
    queuedChanges: f.queuedChanges,
    deliveries: f.deliveries,
    logs,
  };
}

/** The deferred drain rides microtasks; a few macrotask rounds flush them all. */
const FLUSH_TICKS = 6;

const userTexts = (f: Fixture) =>
  f.chat.snapshot().items.filter((i) => i.type === "user").map((i) => (i as { text: string }).text);
const noticeTexts = (f: Fixture) =>
  f.chat.snapshot().items.filter((i) => i.type === "notice").map((i) => (i as { text: string }).text);

describe("promptQueue (aggregate)", () => {
  it("projection: enqueue returns an ordered projection with ≤280-char previews and attachment counts; remove/clear mutate and notify", async () => {
    const f = makeFixture();
    await f.chat.start();
    const p1 = f.chat.enqueuePrompt({ text: `${"x".repeat(300)}tail`, attachments: [
      descriptor("a1", "one.txt"),
      descriptor("a2", "two.txt"),
    ] });
    assert.equal(p1.count, 1);
    assert.equal(p1.items[0].preview.length, 280, "preview capped at 280 chars");
    assert.equal(p1.items[0].truncated, true);
    assert.ok(!p1.items[0].preview.includes("tail"), "tail absent from projection");
    assert.equal(p1.items[0].attachments, 2);
    const p2 = f.chat.enqueuePrompt({ text: "second" });
    assert.deepEqual(p2.items.map((i) => i.attachments), [2, 0]);
    assert.equal(p2.count, 2);
    assert.ok(f.chat.removeQueued(p1.items[0].id), "remove by host id");
    assert.equal(f.chat.queuedProjection().count, 1);
    f.chat.clearQueued();
    assert.equal(f.chat.queuedProjection().count, 0);
    assert.ok(f.queuedChanges.length >= 4, "onQueuedChange fired per mutation");
    await f.chat.close();
  });

  it("excerpt contract: short and multi-line text stay exact and untruncated; >280 marks truncated with the exact prefix", async () => {
    const f = makeFixture();
    await f.chat.start();
    const short = f.chat.enqueuePrompt({ text: "short text" });
    assert.equal(short.items[0].preview, "short text");
    assert.equal(short.items[0].truncated, false);
    const multi = f.chat.enqueuePrompt({ text: "line one\nline two" });
    assert.equal(multi.items[1].preview, "line one\nline two", "no whitespace normalization");
    assert.equal(multi.items[1].truncated, false);
    const long = `${"a".repeat(280)}SECRET_TAIL`;
    const capped = f.chat.enqueuePrompt({ text: long });
    assert.equal(capped.items[2].preview, "a".repeat(280));
    assert.equal(capped.items[2].truncated, true);
    assert.ok(!JSON.stringify(capped).includes("SECRET_TAIL"), "full tail stays host-only");
    // A surrogate pair at the cap boundary is never split.
    const boundary = `${"b".repeat(279)}😀tail`;
    const pair = f.chat.enqueuePrompt({ text: boundary });
    assert.equal(pair.items[3].preview, "b".repeat(279), "surrogate pair omitted whole");
    assert.equal(pair.items[3].truncated, true);
    // Full text stays host-only but is readable for one id.
    const id = capped.items[2].id;
    assert.deepEqual(f.chat.queuedPromptText(id), { found: true, text: long });
    assert.equal(f.chat.removeQueued(id), true);
    assert.deepEqual(f.chat.queuedPromptText(id), { found: false }, "removed id is absent");
    assert.deepEqual(f.chat.queuedPromptText("forged"), { found: false });
    await f.chat.close();
  });

  it("FIFO: exactly one queued item is delivered per turn settle, in order (50-item depth, nothing dropped)", async () => {
    const responses: Array<(r: PromptResponse) => void> = [];
    const mock = createMockAgent({
      prompt: () => new Promise<PromptResponse>((res) => { responses.push(res); }),
    });
    const f = makeFixture(mock);
    await f.chat.start();
    const first = f.chat.prompt("turn-0");
    await settle();
    assert.equal(f.chat.state().turn.phase, "running");
    for (let i = 1; i <= 50; i++) f.chat.enqueuePrompt({ text: `q${i}` });
    assert.equal(f.chat.queuedProjection().count, 50, "unbounded FIFO keeps every item");
    responses[0]({ stopReason: "end_turn" }); // settle turn-0
    await first;
    await settleTicks(FLUSH_TICKS);
    assert.deepEqual(userTexts(f), ["turn-0", "q1"], "ONE head item per settle — q2 waits for q1's own settle");
    assert.equal(f.chat.queuedProjection().count, 49);
    responses[1]({ stopReason: "end_turn" }); // q1's turn settles
    await settleTicks(FLUSH_TICKS);
    assert.deepEqual(userTexts(f), ["turn-0", "q1", "q2"]);
    assert.equal(f.chat.queuedProjection().count, 48);
    await f.chat.close();
  });

  it("waiting does NOT flush: a pending permission request never delivers the queue", async () => {
    const responses: Array<(r: PromptResponse) => void> = [];
    const mock = createMockAgent({
      prompt: () => new Promise<PromptResponse>((res) => { responses.push(res); }),
    });
    const f = makeFixture(mock);
    await f.chat.start();
    const first = f.chat.prompt("needs-permission");
    await settle();
    const permission = f.mock.requestPermission({
      sessionId: "s1",
      toolCall: { toolCallId: "t1", title: "run tests", kind: "other" },
      options: [{ optionId: "allow", name: "Allow", kind: "allow_once" }],
    });
    await settle();
    assert.equal(f.chat.state().turn.phase, "waiting");
    f.chat.enqueuePrompt({ text: "held-behind-permission" });
    await settleTicks(FLUSH_TICKS);
    assert.equal(mock.received.prompt.length, 1, "waiting never sends a second session/prompt");
    assert.equal(f.chat.queuedProjection().count, 1);
    void permission; // settles cancelled at teardown
    responses[0]({ stopReason: "end_turn" });
    await first;
    await settleTicks(FLUSH_TICKS);
    assert.deepEqual(userTexts(f), ["needs-permission", "held-behind-permission"], "delivery resumes on the settle, not on waiting");
    await f.chat.close();
  });

  it("hold-vs-fail-drop: crash mid-queue HOLDS — zero 'prompt failed' rows, queue count unchanged, delivered after reconnect", async () => {
    const responses: Array<(r: PromptResponse) => void> = [];
    const mock = createMockAgent({
      initialize: {
        ...DEFAULT_INITIALIZE_RESPONSE,
        agentCapabilities: { sessionCapabilities: { resume: {} } },
      },
      prompt: () => new Promise<PromptResponse>((res) => { responses.push(res); }),
      resumeSession: () => ({}),
    });
    const f = makeFixture(mock);
    await f.chat.start();
    const first = f.chat.prompt("turn");
    await settle();
    f.chat.enqueuePrompt({ text: "survives-crash-1" });
    f.chat.enqueuePrompt({ text: "survives-crash-2" });
    f.spawned.emitCrash({ code: 1, signal: null, stderr: "boom" });
    await settle();
    assert.equal(f.chat.state().lifecycle.phase, "crashed");
    await settleTicks(FLUSH_TICKS);
    assert.equal(noticeTexts(f).filter((t) => t.includes("prompt failed")).length, 0,
      "a not-ready chat never fail-drops queued items");
    assert.equal(f.chat.queuedProjection().count, 2, "queue intact while crashed (reconnect survival precondition)");

    await f.chat.reconnect(); // owner swap — the queue must survive it
    await settleTicks(FLUSH_TICKS);
    assert.equal(f.chat.state().lifecycle.phase, "ready");
    await settleTicks(10);
    assert.equal(f.chat.queuedProjection().count, 1, "head delivered once the connection is ready again");
    assert.deepEqual(userTexts(f).slice(0, 2), ["turn", "survives-crash-1"]);
    assert.equal(noticeTexts(f).filter((t) => t.includes("prompt failed")).length, 0, "still no fail-drop after a held delivery");
    await f.chat.close();
  });

  it("hold-vs-fail-drop: ready-but-RPC-fails drops EXACTLY ONE item with the existing notice; the next item attempts immediately", async () => {
    let call = 0;
    const responses: Array<(r: PromptResponse) => void> = [];
    const mock = createMockAgent({
      prompt: () => {
        call += 1;
        if (call === 1) return new Promise<PromptResponse>((res) => { responses.push(res); });
        // NOT -32000 (auth-required is a hold/binding path, not a fail-drop).
        // -32602 is the definite class; a -32603 is uncertain and keeps its echo.
        if (call === 2) throw new RequestError(-32602, "agent exploded");
        return { stopReason: "end_turn" };
      },
    });
    const f = makeFixture(mock);
    await f.chat.start();
    const first = f.chat.prompt("turn");
    await settle();
    f.chat.enqueuePrompt({ text: "will-fail" });
    f.chat.enqueuePrompt({ text: "will-go" });
    responses[0]({ stopReason: "end_turn" });
    await first;
    await settleTicks(FLUSH_TICKS);
    // 4A: an agent's answer is a catalog headline with the agent's own text as the row's detail.
    const failures = f.chat.snapshot().items
      .filter((i) => i.type === "notice" && i.text === "The agent rejected the request.") as Array<{ subLine?: string }>;
    assert.equal(failures.length, 1, "exactly one fail-drop notice");
    assert.equal(failures[0]!.subLine, "agent exploded");
    assert.deepEqual(userTexts(f), ["turn", "will-go"], "the definitely failed echo is withdrawn and the NEXT item attempted immediately");
    assert.equal(f.chat.queuedProjection().count, 0);
    await f.chat.close();
  });

  it("hold-vs-fail-drop (17-REVIEW CR-01): reconnect WITHOUT load/resume advertisement holds — zero fail-drops, queue intact", async () => {
    const mock = createMockAgent({ prompt: () => ({ stopReason: "end_turn" }) });
    const f = makeFixture(mock); // default capabilities advertise neither
    await f.chat.start();
    await f.chat.prompt("turn"); // session s1 established
    f.chat.enqueuePrompt({ text: "queued-1" });
    f.chat.enqueuePrompt({ text: "queued-2" });
    f.spawned.emitCrash({ code: 1, signal: null, stderr: "boom" });
    await settle();
    await f.chat.reconnect(); // failed-open "unsupported", prevSessionId retained
    await settleTicks(10);
    assert.equal(noticeTexts(f).filter((t) => t.includes("prompt failed")).length, 0,
      "an unrestorable session never fail-drops queued items (Pitfall 1)");
    assert.equal(f.chat.queuedProjection().count, 2, "queue held — a fresh session must be an explicit user act");
    await f.chat.close();
  });

  it("hold-vs-fail-drop (17-REVIEW CR-01): auth-failed restore keeps sessionId bound — the drain still holds", async () => {
    const mock = createMockAgent({
      initialize: {
        ...DEFAULT_INITIALIZE_RESPONSE,
        agentCapabilities: { sessionCapabilities: { resume: {} } },
      },
      prompt: () => ({ stopReason: "end_turn" }),
      resumeSession: () => { throw new RequestError(-32000, "authentication required"); },
    });
    const f = makeFixture(mock);
    await f.chat.start();
    await f.chat.prompt("turn");
    f.chat.enqueuePrompt({ text: "queued-1" });
    f.spawned.emitCrash({ code: 1, signal: null, stderr: "boom" });
    await settle();
    await f.chat.reconnect(); // restore fails auth-required — sessionId retained
    await settleTicks(10);
    // the auth flow then fails: failed-open, sessionId STILL bound — the old
    // drain gate passed here and fail-dropped into an unrestored session.
    f.chat.applyAuthEvent({ type: "authFailed" });
    f.chat.enqueuePrompt({ text: "queued-2" }); // arms the drain
    await settleTicks(10);
    assert.equal(noticeTexts(f).filter((t) => t.includes("prompt failed")).length, 0,
      "a retained sessionId never authorizes a drain through a failed binding");
    assert.equal(f.chat.queuedProjection().count, 2, "queue held");
    assert.equal(mock.received.prompt.length, 1, "no session/prompt was sent against the unrestored session");
    await f.chat.close();
  });

  it("enqueuePrompt before start() delivers once establish() completes (17-REVIEW LO-03)", async () => {
    const f = makeFixture(createMockAgent({ prompt: () => ({ stopReason: "end_turn" }) }));
    f.chat.enqueuePrompt({ text: "queued-pre-start" });
    await f.chat.start();
    await settleTicks(FLUSH_TICKS);
    assert.deepEqual(userTexts(f), ["queued-pre-start"],
      "establish() arms the drain — a pre-start queue does not wait for an unrelated settle");
    assert.equal(f.chat.queuedProjection().count, 0);
    await f.chat.close();
  });

  it("re-entrancy: settle-hook delivery never produces a 'a first send is already in progress' notice", async () => {
    const responses: Array<(r: PromptResponse) => void> = [];
    const mock = createMockAgent({
      prompt: () => new Promise<PromptResponse>((res) => { responses.push(res); }),
    });
    const f = makeFixture(mock);
    await f.chat.start();
    const first = f.chat.prompt("outer");
    await settle();
    f.chat.enqueuePrompt({ text: "r1" });
    f.chat.enqueuePrompt({ text: "r2" });
    f.chat.enqueuePrompt({ text: "r3" });
    for (let i = 0; i < 3; i++) {
      responses[i]({ stopReason: "end_turn" });
      await settleTicks(FLUSH_TICKS);
    }
    await first;
    const allText = [...noticeTexts(f), ...f.logs].join("\n");
    assert.ok(!allText.includes("a first send is already in progress"),
      "deferred drain must never re-enter prompt() while the operation slot is held");
    assert.deepEqual(userTexts(f), ["outer", "r1", "r2", "r3"], "every queued item eventually delivered");
    await f.chat.close();
  });

  it("creatingSession enqueue: a prompt queued during the first-send window delivers after the first settle and fires the history seam", async () => {
    let resolveNew!: (r: NewSessionResponse) => void;
    const mock = createMockAgent({
      newSession: () => new Promise<NewSessionResponse>((res) => { resolveNew = res; }),
      prompt: () => ({ stopReason: "end_turn" }),
    });
    const f = makeFixture(mock);
    await f.chat.start();
    const first = f.chat.prompt("first");
    await settle(); // creatingSession window: turn idle, operation held
    assert.equal(f.chat.state().sessionId, undefined);
    f.chat.enqueuePrompt({ text: "queued-before-session" });
    assert.equal(f.chat.queuedProjection().count, 1);
    resolveNew({ sessionId: "s1" });
    await first;
    await settleTicks(FLUSH_TICKS);
    assert.deepEqual(userTexts(f), ["first", "queued-before-session"],
      "a queue formed before the first session existed still delivers");
    assert.deepEqual(f.deliveries, [{ text: "queued-before-session", firstPrompt: false, sessionId: "s1" }],
      "history seam (onQueuedDelivery) fired for the queued delivery");
    await f.chat.close();
  });

  it("a queued prompt drains after sign-in on the same connection, and nothing is sent twice", async () => {
    const mock = createMockAgent({
      auth: { methods: [{ id: "login", name: "Login" }], gated: ["session/new"], gateClearsOn: "authenticate" },
    });
    const f = makeFixture(mock);
    await f.chat.start();
    const first = f.chat.prompt("first");
    f.chat.enqueuePrompt({ text: "q1" });
    f.chat.enqueuePrompt({ text: "q2" });
    await assert.rejects(first, (error: unknown) => isAuthRequired(error));
    await settleTicks(FLUSH_TICKS);
    assert.equal(mock.received.prompt.length, 0);
    assert.equal(f.chat.queuedProjection().count, 2, "the queue is held at the auth gate");
    await f.chat.authenticate("login");
    f.chat.applyAuthEvent({ type: "authInitiated" });
    f.chat.applyAuthEvent({ type: "authSucceeded", freshConnection: false });
    f.chat.applyAuthEvent({ type: "authInitiated" });
    f.chat.applyAuthEvent({ type: "authSucceeded", freshConnection: false });
    await settleTicks(12);
    const sent = mock.received.prompt.map((call) =>
      call.prompt.filter((block) => block.type === "text").map((block) => (block as { text?: string }).text ?? "").join(""));
    assert.deepEqual(sent, ["q1", "q2"], "the held queue drains in order, each prompt once");
    assert.equal(f.chat.queuedProjection().count, 0);
    await f.chat.close();
  });

  it("a paused queue stays paused when the chat becomes ready after sign-in", async () => {
    const pending = deferred<PromptResponse>();
    const mock = createMockAgent({ prompt: () => pending.promise });
    const f = makeFixture(mock);
    await f.chat.start();
    const first = f.chat.prompt("running");
    await settle();
    f.chat.enqueuePrompt({ text: "held" });
    const identity = f.chat.turnIdentity();
    assert.equal(identity.status, "active");
    if (identity.status !== "active") return;
    assert.equal(await f.chat.cancelTurn({ generation: identity.generation, turnToken: identity.turnToken }), true);
    pending.reject(new RequestError(-32000, "Authentication required"));
    await assert.rejects(first, (error: unknown) => isAuthRequired(error));
    await settleTicks(FLUSH_TICKS);
    f.chat.applyAuthEvent({ type: "authInitiated" });
    f.chat.applyAuthEvent({ type: "authSucceeded", freshConnection: false });
    await settleTicks(10);
    assert.equal(mock.received.prompt.length, 1, "sign-in never resumes a paused queue");
    assert.equal(f.chat.queuedProjection().count, 1);
    await f.chat.close();
  });

  it("an automatic re-establishment after sign-in finishes before the queued prompt drains", async () => {
    const retried = deferred<LoadSessionResponse>();
    const mock = createMockAgent({
      initialize: {
        ...DEFAULT_INITIALIZE_RESPONSE,
        agentCapabilities: { loadSession: true },
      },
      auth: { methods: [{ id: "login", name: "Login" }], gated: ["session/load"], gateClearsOn: "authenticate" },
      loadSession: () => retried.promise,
    });
    const f = makeFixture(mock);
    await assert.rejects(f.chat.loadExisting("s1"), (error: unknown) => isAuthRequired(error));
    await settleTicks(FLUSH_TICKS);
    f.chat.enqueuePrompt({ text: "queued" });
    await settleTicks(FLUSH_TICKS);
    assert.equal(f.chat.queuedProjection().count, 1);
    await f.chat.authenticate("login");
    f.chat.applyAuthEvent({ type: "authInitiated" });
    f.chat.applyAuthEvent({ type: "authSucceeded", freshConnection: false });
    const retry = f.chat.retryEstablishment();
    await settleTicks(10);
    assert.equal(mock.received.prompt.length, 0, "the queue waits for the re-establishment");
    assert.equal(f.chat.queuedProjection().count, 1);
    retried.resolve({});
    await retry;
    await settleTicks(12);
    assert.equal(mock.received.load.length, 2, "one retained load, retried once");
    assert.deepEqual(userTexts(f), ["queued"], "the held prompt drains after the restore");
    assert.equal(f.chat.queuedProjection().count, 0);
    await f.chat.close();
  });
});

// 51-01 (QUEUE-01): the pure FIFO carries the immutable acceptance owner
// host-side while the wire projection stays byte-identical.
describe("promptQueue (pure)", () => {
  it("owner: rides one item, never the wire projection, survives shift/unshift", () => {
    let n = 0;
    const queue = createPromptQueue(() => `q-${++n}`);
    const owned = queue.enqueue({ text: "a", owner: silentOwner });
    assert.equal(owned.id, "q-1", "the id is the host's own");
    assert.equal(owned.owner, silentOwner, "the owner rides the item");
    const plain = queue.enqueue({ text: "b" });
    assert.equal("owner" in plain, false, "an item without an owner has no such property");
    assert.deepEqual(
      queue.projection().items.map((i) => Object.keys(i).sort()),
      [["attachments", "id", "preview", "truncated"], ["attachments", "id", "preview", "truncated"]],
      "the wire projection never carries the owner",
    );
    const head = queue.shift();
    assert.equal(head?.owner, silentOwner, "shift hands the owner to the drain");
    queue.unshift(head!);
    assert.equal(queue.projection().count, 2);
    assert.equal(queue.find("q-1")?.text, "a", "find is a pure lookup");
    assert.equal(queue.find("ghost"), undefined);
    assert.equal(queue.shift()?.owner, silentOwner, "unshift preserves the owner");
  });
});

describe("promptQueue next rows (queue-steer §5.3/§7.1)", () => {
  it("projects handoff, then next rows, then queued rows; count is queued only", () => {
    let n = 0;
    const q = createPromptQueue(() => `q-${++n}`);
    q.enqueue({ text: "handoff", owner: silentOwner });
    const head = q.shift()!;
    const queued = q.enqueue({ text: "queued one" });
    const next1 = q.enqueueNext({ text: "next one" });
    const next2 = q.enqueueNext({ text: "next two" });
    const p = q.projection(head, "delivering");
    assert.equal(p.count, 1, "only the queued row counts");
    assert.equal(q.waitingLength(), 3, "queued + two next rows wait");
    assert.deepEqual(p.items.map((i) => [i.preview, i.state]), [
      ["handoff", "delivering"],
      ["next one", "next"],
      ["next two", "next"],
      ["queued one", undefined],
    ]);
    assert.deepEqual(queuedPromptIds(p.items), [queued.id]);
    assert.deepEqual(nextPromptIds(p.items), [next1.id, next2.id]);
  });

  it("remove accepts next ids with the next-removed delta and keeps Clear all queued-only", () => {
    let n = 0;
    const q = createPromptQueue(() => `q-${++n}`);
    const queued = q.enqueue({ text: "queued" });
    const next = q.enqueueNext({ text: "next" });
    assert.equal(q.find(next.id)?.text, "next");
    const removed = q.removeEntry(next.id);
    assert.equal(removed?.kind, "next");
    assert.equal(q.projection().lastDelta, "next-removed");
    assert.equal(q.projection().count, 1);
    q.enqueueNext({ text: "next again" });
    assert.equal(q.clear(), 1, "Clear all clears queued rows only");
    assert.equal(q.projection().count, 0);
    assert.deepEqual(q.projection().items.map((i) => i.state), ["next"], "next row remains");
    assert.equal(q.projection().lastDelta, "cleared");
    const discarded = q.discardAll();
    assert.deepEqual(discarded, { queued: 0, next: 1 });
    assert.equal(q.projection().items.length, 0);
    assert.equal(q.projection().lastDelta, "discarded");
    assert.equal(q.removeEntry(queued.id), undefined, "already removed by Clear all");
  });

  it("pause covers next-only rows and ends only when queued and next are both empty", () => {
    let n = 0;
    const q = createPromptQueue(() => `q-${++n}`);
    const next = q.enqueueNext({ text: "next" });
    assert.equal(q.pause(), true, "a next row alone can be paused");
    q.enqueue({ text: "queued while paused" });
    assert.equal(q.paused(), true, "a queued enqueue does not end the pause");
    assert.equal(q.remove(next.id), true);
    assert.equal(q.paused(), true, "queued row still holds the pause");
    q.discardAll();
    assert.equal(q.paused(), false, "both empty ends the pause");
  });
});
