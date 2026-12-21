// 17-01 Task 1 (QUEUE-01/04/05): the host-owned prompt queue in the chat
// aggregate — FIFO order, one-per-settle delivery (normal AND cancelled
// settle), waiting-never-flushes, hold-vs-fail-drop classification, reconnect
// survival, re-entrancy (deferred drain), creatingSession enqueue + the
// history seam. Harness analog: test/chatAggregate.test.ts makeFixture.

import { cancelCapturedTurn } from "./support/capturedCancel.js";
import assert from "node:assert";
import { RequestError, type ClientConnection, type PromptResponse } from "@agentclientprotocol/sdk/unstable";
import { createChatAggregate } from "../src/chat/chatAggregate.js";
import type { ChatAggregate, OutEnvelope } from "../src/chat/chatTypes.js";
import type { AgentDefinition } from "../src/connection/spawnTypes.js";
import { isAuthRequired } from "../src/util/errors.js";
import { createMockAgent, DEFAULT_INITIALIZE_RESPONSE } from "./mocks/agent.js";
import { createPromptQueue, nextPromptIds, queuedPromptIds, type QueuedPromptProjection } from "../src/chat/promptQueue.js";
import { TEST_CLIENT_VERSION } from "./support/testInitialize.js";
import type { AcpPeer } from "../src/protocol/peer.js";
import { fakeSpawned } from "./support/fakeSpawned.js";
import { connectMockAgent } from "./support/agentFixtures.js";
import type { Log } from "../src/util/log.js";
const collectLog = (sink: (line: string) => void): Log => ({ error: sink, warn: sink, info: sink, debug: sink });


const agentDefinition: AgentDefinition = { command: "mock", args: [] };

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
  const envelopes: OutEnvelope[] = [];
  const queuedChanges: QueuedPromptProjection[] = [];
  const deliveries: Fixture["deliveries"] = [];
  const logs: string[] = [];
  const spawned = fakeSpawned();

  const deps = {
    spawnAgent: () => spawned,
    // Analog of chatAggregate.test.ts: the waiting case needs a live pending
    // agent request driving the turn to "waiting".
    createConnection: connectMockAgent(mock, "test"),
    initialize: (peer: AcpPeer) => peer.initialize(),
    isAuthIntent: isAuthRequired,
    isAuthRequired,
    log: collectLog((line: string) => logs.push(line)),
    emit: (e: OutEnvelope) => envelopes.push(e),
    onStateChange: () => {},
    onQueuedChange: (p: QueuedPromptProjection) => { queuedChanges.push(p); hooks.onQueuedChange?.(p); },
    onQueuedDelivery: (d: { text: string; firstPrompt: boolean; sessionId: string }) => deliveries.push(d),
  };

  const chat = createChatAggregate({ agentDefinition, cwd: "/ws", chatId: "chat-1", deps });
  return { chat, spawned, mock, envelopes, queuedChanges, deliveries, logs };
}

function settle() {
  return new Promise((r) => setImmediate(r));
}
/** The deferred drain rides microtasks; a few macrotask rounds flush them all. */
async function flush(times = 6) {
  for (let i = 0; i < times; i++) await settle();
}

const userTexts = (f: Fixture) =>
  f.chat.snapshot().items.filter((i) => i.type === "user").map((i) => (i as { text: string }).text);
const noticeTexts = (f: Fixture) =>
  f.chat.snapshot().items.filter((i) => i.type === "notice").map((i) => (i as { text: string }).text);

describe("promptQueue (aggregate)", () => {
  it("projection: enqueue returns an ordered projection with ≤280-char previews and attachment counts; remove/clear mutate and notify", async () => {
    const f = makeFixture();
    await f.chat.start();
    const p1 = f.chat.enqueuePrompt(`${"x".repeat(300)}tail`, [
      { id: "a1", name: "one.txt", uri: "file:///ws/one.txt", fsPath: "/ws/one.txt" },
      { id: "a2", name: "two.txt", uri: "file:///ws/two.txt", fsPath: "/ws/two.txt" },
    ] as never);
    assert.equal(p1.count, 1);
    assert.equal(p1.items[0].preview.length, 280, "preview capped at 280 chars");
    assert.equal(p1.items[0].truncated, true);
    assert.ok(!p1.items[0].preview.includes("tail"), "tail absent from projection");
    assert.equal(p1.items[0].attachments, 2);
    const p2 = f.chat.enqueuePrompt("second", []);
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
    const short = f.chat.enqueuePrompt("short text", []);
    assert.equal(short.items[0].preview, "short text");
    assert.equal(short.items[0].truncated, false);
    const multi = f.chat.enqueuePrompt("line one\nline two", []);
    assert.equal(multi.items[1].preview, "line one\nline two", "no whitespace normalization");
    assert.equal(multi.items[1].truncated, false);
    const long = `${"a".repeat(280)}SECRET_TAIL`;
    const capped = f.chat.enqueuePrompt(long, []);
    assert.equal(capped.items[2].preview, "a".repeat(280));
    assert.equal(capped.items[2].truncated, true);
    assert.ok(!JSON.stringify(capped).includes("SECRET_TAIL"), "full tail stays host-only");
    // A surrogate pair at the cap boundary is never split.
    const boundary = `${"b".repeat(279)}😀tail`;
    const pair = f.chat.enqueuePrompt(boundary, []);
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

  it("queuedPromptText covers the delivering/sent handoff head", async () => {
    const responses: Array<(r: PromptResponse) => void> = [];
    const mock = createMockAgent({
      prompt: () => new Promise<PromptResponse>((res) => { responses.push(res); }),
    });
    let observed: { found: boolean; text?: string } | null = null;
    let id = "";
    let f: Fixture;
    f = makeFixture(mock, {
      onQueuedChange: (projection) => {
        const row = projection.items.find((item) => item.state === "delivering");
        if (row !== undefined) {
          id = row.id;
          observed = f.chat.queuedPromptText(row.id);
        }
      },
    });
    await f.chat.start();
    const first = f.chat.prompt("turn-0");
    await settle();
    const queued = f.chat.enqueuePrompt("handoff full text", [], "act-handoff");
    responses[0]({ stopReason: "end_turn" });
    await first;
    await flush();
    assert.ok(observed !== null, "the handoff projection was observed");
    assert.deepEqual(observed, { found: true, text: "handoff full text" },
      "the delivering handoff row resolves the host-only full text");
    assert.equal(id, queued.items[0].id);
    assert.deepEqual(f.chat.queuedPromptText(id), { found: false }, "settled handoff row is gone");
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
    for (let i = 1; i <= 50; i++) f.chat.enqueuePrompt(`q${i}`, []);
    assert.equal(f.chat.queuedProjection().count, 50, "unbounded FIFO keeps every item");
    responses[0]({ stopReason: "end_turn" }); // settle turn-0
    await first;
    await flush();
    assert.deepEqual(userTexts(f), ["turn-0", "q1"], "ONE head item per settle — q2 waits for q1's own settle");
    assert.equal(f.chat.queuedProjection().count, 49);
    responses[1]({ stopReason: "end_turn" }); // q1's turn settles
    await flush();
    assert.deepEqual(userTexts(f), ["turn-0", "q1", "q2"]);
    assert.equal(f.chat.queuedProjection().count, 48);
    await f.chat.close();
  });

  it("a cancelled settle keeps the queue paused until Send queued, then delivers the head", async () => {
    const responses: Array<(r: PromptResponse) => void> = [];
    const mock = createMockAgent({
      prompt: () => new Promise<PromptResponse>((res) => { responses.push(res); }),
    });
    const f = makeFixture(mock);
    await f.chat.start();
    const first = f.chat.prompt("cancellable");
    await settle();
    f.chat.enqueuePrompt("after-cancel", []);
    await cancelCapturedTurn(f.chat); // stopRequested → cancelRequested
    assert.equal(f.chat.state().turn.phase, "cancelRequested");
    assert.equal(f.chat.queuedProjection().paused, true, "user Stop pauses the queue");
    responses[0]({ stopReason: "cancelled" });
    await first;
    await flush();
    assert.deepEqual(userTexts(f), ["cancellable"], "a cancelled settle does not drain a paused queue");
    const paused = f.chat.queuedProjection();
    assert.equal(paused.count, 1);
    assert.equal(paused.paused, true);
    assert.equal(f.chat.resumeQueue(), true, "Send queued clears the pause");
    await flush();
    assert.deepEqual(userTexts(f), ["cancellable", "after-cancel"], "Send queued drains the head");
    assert.equal(f.chat.queuedProjection().count, 0);
    responses[1]?.({ stopReason: "end_turn" });
    await flush();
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
    } as never);
    await settle();
    assert.equal(f.chat.state().turn.phase, "waiting");
    f.chat.enqueuePrompt("held-behind-permission", []);
    await flush();
    assert.equal(mock.received.prompt.length, 1, "waiting never sends a second session/prompt");
    assert.equal(f.chat.queuedProjection().count, 1);
    void permission; // settles cancelled at teardown
    responses[0]({ stopReason: "end_turn" });
    await first;
    await flush();
    assert.deepEqual(userTexts(f), ["needs-permission", "held-behind-permission"], "delivery resumes on the settle, not on waiting");
    await f.chat.close();
  });

  it("hold-vs-fail-drop: crash mid-queue HOLDS — zero 'prompt failed' rows, queue count unchanged, delivered after reconnect", async () => {
    const responses: Array<(r: PromptResponse) => void> = [];
    const mock = createMockAgent({
      initialize: {
        ...DEFAULT_INITIALIZE_RESPONSE,
        agentCapabilities: { sessionCapabilities: { resume: {} } } as never,
      },
      prompt: () => new Promise<PromptResponse>((res) => { responses.push(res); }),
      resumeSession: () => ({}),
    });
    const f = makeFixture(mock);
    await f.chat.start();
    const first = f.chat.prompt("turn");
    await settle();
    f.chat.enqueuePrompt("survives-crash-1", []);
    f.chat.enqueuePrompt("survives-crash-2", []);
    f.spawned.emitCrash({ code: 1, signal: null, stderr: "boom" });
    await settle();
    assert.equal(f.chat.state().lifecycle.phase, "crashed");
    await flush();
    assert.equal(noticeTexts(f).filter((t) => t.includes("prompt failed")).length, 0,
      "a not-ready chat never fail-drops queued items");
    assert.equal(f.chat.queuedProjection().count, 2, "queue intact while crashed (reconnect survival precondition)");

    await f.chat.reconnect(); // owner swap — the queue must survive it
    await flush();
    assert.equal(f.chat.state().lifecycle.phase, "ready");
    await flush(10);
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
    f.chat.enqueuePrompt("will-fail", []);
    f.chat.enqueuePrompt("will-go", []);
    responses[0]({ stopReason: "end_turn" });
    await first;
    await flush();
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
    f.chat.enqueuePrompt("queued-1", []);
    f.chat.enqueuePrompt("queued-2", []);
    f.spawned.emitCrash({ code: 1, signal: null, stderr: "boom" });
    await settle();
    await f.chat.reconnect(); // failed-open "unsupported", prevSessionId retained
    await flush(10);
    assert.equal(noticeTexts(f).filter((t) => t.includes("prompt failed")).length, 0,
      "an unrestorable session never fail-drops queued items (Pitfall 1)");
    assert.equal(f.chat.queuedProjection().count, 2, "queue held — a fresh session must be an explicit user act");
    await f.chat.close();
  });

  it("hold-vs-fail-drop (17-REVIEW CR-01): auth-failed restore keeps sessionId bound — the drain still holds", async () => {
    const mock = createMockAgent({
      initialize: {
        ...DEFAULT_INITIALIZE_RESPONSE,
        agentCapabilities: { sessionCapabilities: { resume: {} } } as never,
      },
      prompt: () => ({ stopReason: "end_turn" }),
      resumeSession: () => { throw new RequestError(-32000, "authentication required"); },
    });
    const f = makeFixture(mock);
    await f.chat.start();
    await f.chat.prompt("turn");
    f.chat.enqueuePrompt("queued-1", []);
    f.spawned.emitCrash({ code: 1, signal: null, stderr: "boom" });
    await settle();
    await f.chat.reconnect(); // restore fails auth-required — sessionId retained
    await flush(10);
    // the auth flow then fails: failed-open, sessionId STILL bound — the old
    // drain gate passed here and fail-dropped into an unrestored session.
    f.chat.applyAuthEvent({ type: "authFailed" });
    f.chat.enqueuePrompt("queued-2", []); // arms the drain
    await flush(10);
    assert.equal(noticeTexts(f).filter((t) => t.includes("prompt failed")).length, 0,
      "a retained sessionId never authorizes a drain through a failed binding");
    assert.equal(f.chat.queuedProjection().count, 2, "queue held");
    assert.equal(mock.received.prompt.length, 1, "no session/prompt was sent against the unrestored session");
    await f.chat.close();
  });

  it("dispose() clears a non-empty queue with the visible teardown notice (17-REVIEW LO-01)", async () => {
    const f = makeFixture(createMockAgent({ prompt: () => ({ stopReason: "end_turn" }) }));
    await f.chat.start();
    f.chat.enqueuePrompt("never-silent", []);
    await f.chat.dispose();
    assert.ok(noticeTexts(f).includes("Queued messages cleared: this chat was closed."),
      "dispose-driven teardown drops queued text VISIBLY, exactly like the panel close paths");
    assert.equal(f.chat.queuedProjection().count, 0);
  });

  it("enqueuePrompt before start() delivers once establish() completes (17-REVIEW LO-03)", async () => {
    const f = makeFixture(createMockAgent({ prompt: () => ({ stopReason: "end_turn" }) }));
    f.chat.enqueuePrompt("queued-pre-start", []);
    await f.chat.start();
    await flush();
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
    f.chat.enqueuePrompt("r1", []);
    f.chat.enqueuePrompt("r2", []);
    f.chat.enqueuePrompt("r3", []);
    for (let i = 0; i < 3; i++) {
      responses[i]({ stopReason: "end_turn" });
      await flush();
    }
    await first;
    const allText = [...noticeTexts(f), ...f.logs].join("\n");
    assert.ok(!allText.includes("a first send is already in progress"),
      "deferred drain must never re-enter prompt() while the operation slot is held");
    assert.deepEqual(userTexts(f), ["outer", "r1", "r2", "r3"], "every queued item eventually delivered");
    await f.chat.close();
  });

  it("creatingSession enqueue: a prompt queued during the first-send window delivers after the first settle and fires the history seam", async () => {
    let resolveNew!: (r: { sessionId: string }) => void;
    const mock = createMockAgent({
      newSession: () => new Promise((res) => { resolveNew = res as never; }),
      prompt: () => ({ stopReason: "end_turn" }),
    });
    const f = makeFixture(mock);
    await f.chat.start();
    const first = f.chat.prompt("first");
    await settle(); // creatingSession window: turn idle, operation held
    assert.equal(f.chat.state().sessionId, undefined);
    f.chat.enqueuePrompt("queued-before-session", []);
    assert.equal(f.chat.queuedProjection().count, 1);
    resolveNew({ sessionId: "s1" });
    await first;
    await flush();
    assert.deepEqual(userTexts(f), ["first", "queued-before-session"],
      "a queue formed before the first session existed still delivers");
    assert.deepEqual(f.deliveries, [{ text: "queued-before-session", firstPrompt: false, sessionId: "s1" }],
      "history seam (onQueuedDelivery) fired for the queued delivery");
    await f.chat.close();
  });
});

// 51-01 (QUEUE-01): the pure FIFO carries the immutable acceptance owner
// host-side while the wire projection stays byte-identical.
describe("promptQueue (pure)", () => {
  it("owner id: rides one item, never the wire projection, survives shift/unshift", () => {
    let n = 0;
    const queue = createPromptQueue(() => `q-${++n}`);
    const owned = queue.enqueue("a", [], "act-1");
    assert.equal(owned.id, "q-1", "host-minted wire id is a different field from the owner id");
    assert.equal(owned.actionId, "act-1", "the acceptance owner rides the item");
    const plain = queue.enqueue("b", []);
    assert.equal("actionId" in plain, false, "an owner-less item has no actionId property");
    assert.deepEqual(
      queue.projection().items.map((i) => Object.keys(i).sort()),
      [["attachments", "id", "preview", "truncated"], ["attachments", "id", "preview", "truncated"]],
      "the wire projection never carries the owner id",
    );
    const head = queue.shift();
    assert.equal(head?.actionId, "act-1", "shift hands the owner to the drain");
    queue.unshift(head!);
    assert.equal(queue.projection().count, 2);
    assert.equal(queue.find("q-1")?.text, "a", "find is a pure lookup");
    assert.equal(queue.find("ghost"), undefined);
    assert.equal(queue.shift()?.actionId, "act-1", "unshift preserves the owner");
  });

  it("count and queuedPromptIds cover only waiting rows, never the handoff row", () => {
    let n = 0;
    const queue = createPromptQueue(() => `q-${++n}`);
    queue.enqueue("head", []);
    const waiting = queue.enqueue("waiting", []);
    const head = queue.shift()!;
    for (const state of ["delivering", "sent"] as const) {
      const projection = queue.projection(head, state);
      assert.equal(projection.items.length, 2, "handoff row and waiting row are both projected");
      assert.equal(projection.count, 1, "the handoff row is not counted");
      assert.deepEqual(queuedPromptIds(projection.items), [waiting.id], "only waiting ids are listed");
    }
    assert.equal(queue.remove(waiting.id), true);
    const handoffOnly = queue.projection(head, "sent");
    assert.equal(handoffOnly.items.length, 1);
    assert.equal(handoffOnly.count, 0, "a handoff row alone is an empty queue");
    assert.deepEqual(queuedPromptIds(handoffOnly.items), []);
  });
});

describe("promptQueue next rows (queue-steer §5.3/§7.1)", () => {
  it("projects handoff, then next rows, then queued rows; count is queued only", () => {
    let n = 0;
    const q = createPromptQueue(() => `q-${++n}`);
    q.enqueue("handoff", [], "act-h");
    const head = q.shift()!;
    const queued = q.enqueue("queued one", []);
    const next1 = q.enqueueNext("next one", []);
    const next2 = q.enqueueNext("next two", []);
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
    const queued = q.enqueue("queued", []);
    const next = q.enqueueNext("next", []);
    assert.equal(q.find(next.id)?.text, "next");
    const removed = q.removeEntry(next.id);
    assert.equal(removed?.kind, "next");
    assert.equal(q.projection().lastDelta, "next-removed");
    assert.equal(q.projection().count, 1);
    q.enqueueNext("next again", []);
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
    const next = q.enqueueNext("next", []);
    assert.equal(q.pause(), true, "a next row alone can be paused");
    q.enqueue("queued while paused", []);
    assert.equal(q.paused(), true, "a queued enqueue does not end the pause");
    assert.equal(q.remove(next.id), true);
    assert.equal(q.paused(), true, "queued row still holds the pause");
    q.discardAll();
    assert.equal(q.paused(), false, "both empty ends the pause");
  });
});
