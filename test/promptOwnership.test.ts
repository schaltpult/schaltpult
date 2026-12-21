// 01-13: prompt ownership at the aggregate lifetime boundary. Uses the actual
// SDK client and createMockAgent deferred handlers to prove exactly-once
// first-send reservation (CR-02) and late-result/callback neutralization
// (CR-03/WR-02) without any queueing.

import { cancelCapturedTurn } from "./support/capturedCancel.js";
import assert from "node:assert";
import {
  client,
  methods,
  type ClientConnection,
  type NewSessionRequest,
  type NewSessionResponse,
  type PromptRequest,
  type PromptResponse,
  type RequestPermissionResponse,
  type SessionUpdate,
} from "@agentclientprotocol/sdk/unstable";
import type { ChildProcess } from "node:child_process";
import { createChatAggregate } from "../src/chat/chatAggregate.js";
import type { ChatAggregate, ChatConnection, ChatHooks, OutEnvelope } from "../src/chat/chatTypes.js";
import { PromptAbandonedError } from "../src/chat/promptDelivery.js";
import type { AgentDefinition } from "../src/connection/spawnTypes.js";
import type { AttachmentDraft } from "../src/attachments/attachmentDraft.js";
import { createMockAgent, DEFAULT_INITIALIZE_RESPONSE, type MockAgent } from "./mocks/agent.js";
import { TEST_CLIENT_VERSION, testV1Peer } from "./support/testInitialize.js";
import type { AcpPeer } from "../src/protocol/peer.js";
import { fakeSpawned } from "./support/fakeSpawned.js";
import { deferred } from "./support/deferred.js";
import { noopLog } from "../src/util/log.js";


const agentDefinition: AgentDefinition = { command: "mock", args: [] };

type Fixture = {
  chat: ChatAggregate;
  spawned: ReturnType<typeof fakeSpawned>;
  mock: MockAgent;
  envelopes: OutEnvelope[];
  states: Array<{ lifecycle: string; turn: string }>;
  wireEvents: string[];
};

function makeFixture(mock = createMockAgent()): Fixture {
  const envelopes: OutEnvelope[] = [];
  const states: Array<{ lifecycle: string; turn: string }> = [];
  const wireEvents: string[] = [];
  const spawned = fakeSpawned();
  const deps = {
    spawnAgent: () => spawned,
    createConnection: (_child: ChildProcess, hooks: ChatHooks): ChatConnection => {
      const app = client({ name: "ownership-test" })
        .onNotification(methods.client.session.update, (ctx) => hooks.onUpdate(ctx.params))
        .onRequest(methods.client.session.requestPermission, (ctx) =>
          new Promise((resolve) => {
            hooks.trackAgentRequest<RequestPermissionResponse>(String(ctx.requestId), {
              responder: {
                respond: (r) => { wireEvents.push("response"); resolve(r); },
                respondWithError: (e) => {
                  resolve({ outcome: { outcome: "cancelled" }, _err: e } as RequestPermissionResponse & { _err: unknown });
                },
              },
              cancelledResult: { outcome: { outcome: "cancelled" } },
              signal: ctx.signal,
              onAbort: "cancelled",
            });
          }),
        );
      const conn: ClientConnection = app.connect(mock.app);
       return { peer: testV1Peer(conn), close: () => { wireEvents.push("close"); conn.close(); } };
    },
    initialize: (peer: AcpPeer) => peer.initialize(),
    isAuthIntent: () => false,
    isAuthRequired: () => false,
    log: noopLog,
    emit: (e: OutEnvelope) => envelopes.push(e),
    onStateChange: (s: { lifecycle: { phase: string }; turn: { phase: string } }) =>
      states.push({ lifecycle: s.lifecycle.phase, turn: s.turn.phase }),
  };
  const chat = createChatAggregate({ agentDefinition, cwd: "/ws", chatId: "own-1", deps });
  return { chat, spawned, mock, envelopes, states, wireEvents };
}

const chunk = (text: string): SessionUpdate =>
  ({ sessionUpdate: "agent_message_chunk", messageId: "m1", content: { type: "text", text } }) as SessionUpdate;

function settle() {
  return new Promise((r) => setImmediate(r));
}

function rowTexts(f: Fixture, type: string): string[] {
  return f.envelopes
    .filter((e) => e.op.kind === "append" && e.op.item.type === type)
    .map((e) => (e.op.kind === "append" && "text" in e.op.item ? String(e.op.item.text) : ""))
    .filter((t) => t.length > 0);
}

describe("prompt ownership", () => {
  for (const method of ["close", "dispose"] as const) {
    it(`cancelTurn then ${method} still invalidates the prompt, flushes tracked responses, closes/kills once and isolates retired callbacks`, async () => {
      const entered = deferred<void>();
      const prompt = deferred<PromptResponse>();
      const mock = createMockAgent({ prompt: () => { entered.resolve(); return prompt.promise; } });
      const cancelledRequests: unknown[] = [];
      mock.app.onNotification(methods.protocol.cancelRequest, (raw: unknown) => raw,
        (ctx: { params: unknown }) => { cancelledRequests.push(ctx.params); });
      const f = makeFixture(mock);
      try {
        await f.chat.start();
        const send = f.chat.prompt("first");
        await entered.promise;
        await cancelCapturedTurn(f.chat);
        await cancelCapturedTurn(f.chat);
        await settle();
        assert.strictEqual(f.chat.state().turn.phase, "cancelRequested");
        assert.strictEqual(f.chat.state().lifecycle.phase, "ready");
        assert.strictEqual(f.spawned.killCount, 0);
        assert.deepStrictEqual(f.wireEvents, []);
        assert.deepStrictEqual(cancelledRequests, [], "in-place cancel does not abort the prompt's SDK signal");
        await assert.rejects(f.chat.prompt("never queue"), /progress/i);
        const permission = mock.requestPermission({ sessionId: "s1",
          toolCall: { toolCallId: "pending", title: "Run", kind: "other" },
          options: [{ optionId: "allow", name: "Allow", kind: "allow_once" }] });
        await settle();
        await f.chat[method]();
        await send;
        assert.strictEqual((await permission).outcome.outcome, "cancelled");
        assert.deepStrictEqual(f.wireEvents, ["response", "close"], "tracked responses flush before close");
        assert.strictEqual(f.spawned.killCount, 1);
        assert.strictEqual(cancelledRequests.length, 1, "teardown aborts the owning prompt signal");
        assert.deepStrictEqual(mock.received.cancel, [{ sessionId: "s1" }], "no second session/cancel");
        const rows = f.envelopes.length;
        const states = f.states.length;
        prompt.resolve({ stopReason: "cancelled" });
        f.spawned.emitStderr("retired stderr");
        f.spawned.emitCrash({ code: 1, signal: null, stderr: "retired crash" });
        await settle();
        await cancelCapturedTurn(f.chat);
        await f.chat.close();
        await f.chat.dispose();
        assert.strictEqual(f.envelopes.length, rows);
        assert.strictEqual(f.states.length, states);
        assert.strictEqual(f.spawned.killCount, 1);
        assert.deepStrictEqual(f.wireEvents, ["response", "close"]);
        assert.strictEqual(mock.received.prompt.length, 1);
        assert.strictEqual(f.chat.state().lifecycle.phase, "closed");
        assert.strictEqual(f.chat.state().turn.phase, "idle");
      } finally {
        prompt.resolve({ stopReason: "cancelled" });
        await f.chat.dispose();
      }
    });
  }

  it("accepts only one send while session/new is unresolved; the second rejects without queueing and matching early output is retained", async () => {
    const newSession = deferred<NewSessionResponse>();
    const prompt = deferred<PromptResponse>();
    const mock = createMockAgent({
      newSession: () => newSession.promise,
      prompt: () => prompt.promise,
    });
    const f = makeFixture(mock);
    await f.chat.start();

    const first = f.chat.prompt("first");
    const second = f.chat.prompt("second");
    await settle();
    // Early updates while the session is unresolved: one matching, one not.
    mock.emitSessionUpdate("s1", chunk("early "));
    mock.emitSessionUpdate("other", chunk("wrong session"));
    await settle();

    newSession.resolve({ sessionId: "s1" });
    await settle();
    prompt.resolve({ stopReason: "end_turn" });
    await first;

    // Second send during the unresolved setup must have been rejected, never queued.
    await assert.rejects(() => second, /progress/i);
    assert.strictEqual(mock.received.sessionNew.length, 1, "exactly one session/new request");

    assert.strictEqual(mock.received.sessionNew.length, 1, "still one session/new");
    assert.strictEqual(mock.received.prompt.length, 1, "exactly one session/prompt for the owning send");
    assert.strictEqual((mock.received.prompt[0] as PromptRequest).sessionId, "s1");
    const texts = f.envelopes.map((e) => JSON.stringify(e.op));
    assert.ok(texts.some((t) => t.includes("early ")), "matching pre-session output retained");
    assert.ok(!texts.some((t) => t.includes("wrong session")), "wrong-session output discarded");
    assert.strictEqual(f.chat.state().turn.phase, "idle");
    await f.chat.dispose();
  });

  it("creation failure releases the reservation and clears the unbound early buffer; an explicit retry succeeds", async () => {
    const perCall = [deferred<NewSessionResponse>(), deferred<NewSessionResponse>()];
    let call = 0;
    const prompt = deferred<PromptResponse>();
    const mock = createMockAgent({
      newSession: () => perCall[call++].promise,
      prompt: () => prompt.promise,
    });
    const f = makeFixture(mock);
    await f.chat.start();

    // Stale content buffered during the doomed setup.
    const failing = f.chat.prompt("first");
    await settle();
    mock.emitSessionUpdate("s1", chunk("stale from failed setup"));
    await settle();
    perCall[0].reject(new Error("setup boom"));
    await assert.rejects(() => failing, /setup boom|internal error/i);
    assert.strictEqual(f.chat.state().sessionId, undefined, "no session bound on failure");
    assert.strictEqual(f.chat.state().turn.phase, "idle");

    // Explicit user-driven retry is allowed and does not drain stale content.
    const retry = f.chat.prompt("retry");
    await settle();
    assert.strictEqual(mock.received.sessionNew.length, 2, "retry issues a fresh session/new");
    // Same id the failed setup's stale buffer was tagged with.
    perCall[1].resolve({ sessionId: "s1" });
    await settle();
    prompt.resolve({ stopReason: "end_turn" });
    await retry;

    assert.strictEqual((mock.received.prompt[0] as PromptRequest).sessionId, "s1");
    const all = f.envelopes.map((e) => JSON.stringify(e.op));
    assert.ok(!all.some((t) => t.includes("stale from failed setup")), "failed setup's buffer cleared");
    await f.chat.dispose();
  });

  it("dispose during session/new: the late response binds nothing, prompts nothing and emits nothing", async () => {
    const newSession = deferred<NewSessionResponse>();
    const mock = createMockAgent({
      newSession: () => newSession.promise,
      prompt: () => {
        throw new Error("must not send session/prompt after disposal");
      },
    });
    const f = makeFixture(mock);
    await f.chat.start();

    const send = assert.rejects(f.chat.prompt("hello"), PromptAbandonedError);
    await settle();
    mock.emitSessionUpdate("s1", chunk("early")); // buffered while setup is pending
    await settle();

    const disposing = f.chat.dispose();
    // Resolve inside teardown's setImmediate flush window, before the wire closes.
    newSession.resolve({ sessionId: "s1" });
    await disposing;
    await send; // never delivered, so never reported as sent

    assert.strictEqual(f.chat.state().sessionId, undefined, "late session/new result must not bind");
    assert.strictEqual(mock.received.prompt.length, 0, "no session/prompt after disposal");
    const all = f.envelopes.map((e) => JSON.stringify(e.op));
    assert.ok(!all.some((t) => t.includes("early")), "buffered rows stay discarded after retirement");
    assert.strictEqual(f.chat.state().lifecycle.phase, "closed");
    assert.strictEqual(f.chat.state().turn.phase, "idle");
  });

  it("dispose signals $/cancel_request for the pending session/new via the real SDK", async () => {
    const newSession = deferred<NewSessionResponse>();
    const mock = createMockAgent({ newSession: () => newSession.promise });
    const cancelRequests: unknown[] = [];
    mock.app.onNotification(
      methods.protocol.cancelRequest,
      (raw: unknown) => raw,
      (ctx: { params: unknown }) => {
        cancelRequests.push(ctx.params);
      },
    );
    const f = makeFixture(mock);
    await f.chat.start();

    const send = assert.rejects(f.chat.prompt("hello"), PromptAbandonedError);
    await settle();
    await f.chat.dispose();
    await send;

    assert.ok(cancelRequests.length >= 1, "setup cancellation was signaled to the agent");
    // The cooperative handler resolving late is still neutralized.
    newSession.resolve({ sessionId: "s1" });
    await settle();
    assert.strictEqual(f.chat.state().sessionId, undefined);
    assert.strictEqual(mock.received.prompt.length, 0);
  });

  it("stderr/crash callbacks after dispose emit zero rows and zero state changes; duplicate stop/dispose stays harmless", async () => {
    const f = makeFixture();
    await f.chat.start();
    await f.chat.prompt("hi");
    await f.chat.dispose();

    const rows = f.envelopes.length;
    const states = f.states.length;
    const kills = f.spawned.killCount;
    const cancels = f.mock.received.cancel.length;

    f.spawned.emitStderr("late stderr");
    f.spawned.emitCrash({ code: 1, signal: null, stderr: "late crash" });
    await settle();

    assert.strictEqual(f.envelopes.length, rows, "no post-disposal timeline rows");
    assert.strictEqual(f.states.length, states, "no post-disposal state notifications");
    await f.chat.close();
    await f.chat.dispose();
    assert.strictEqual(f.spawned.killCount, kills, "duplicate stop does not kill again");
    assert.strictEqual(f.mock.received.cancel.length, cancels, "no duplicate session/cancel");
    assert.strictEqual(f.chat.state().lifecycle.phase, "closed");
  });

  it("prompt response after disposal leaves retired turn state untouched; valid cancel-time output stays accepted", async () => {
    const prompt = deferred<PromptResponse>();
    const mock = createMockAgent({ prompt: () => prompt.promise });
    const f = makeFixture(mock);
    await f.chat.start();

    const send = f.chat.prompt("long running");
    await settle();
    assert.strictEqual(f.chat.state().turn.phase, "running");
    mock.emitSessionUpdate("s1", chunk("during"));
    await settle();

    await f.chat.close();
    prompt.resolve({ stopReason: "cancelled" });
    await send; // settles without throwing
    assert.strictEqual(f.chat.state().turn.phase, "idle");
    assert.ok(f.envelopes.some((e) => JSON.stringify(e.op).includes("during")), "live-time output retained");

    await f.chat.close(); // duplicate stop remains a no-op
    assert.strictEqual(mock.received.cancel.length, 1, "session/cancel exactly once");
    assert.deepStrictEqual(f.mock.received.cancel, [{ sessionId: "s1" }]);
  });
});

// 09-04 Task 1: ownership/cancellation matrix with attachments present
// (CHAT-06/CHAT-07, CON-10, UI-11). The default mock advertises no
// promptCapabilities, so every attachment takes the link path — the matrix
// exercises ownership, not block construction.
describe("prompt ownership — attachment matrix (09-04)", () => {
  const drafts = (): AttachmentDraft[] => [
    { id: "att-1", name: "a.txt", uri: "file:///x/a.txt", fsPath: "/x/a.txt" },
    { id: "att-2", name: "b.png", uri: "file:///x/b.png", fsPath: "/x/b.png", mimeType: "image/png" },
  ];

  it("dispose during an attachment-bearing send aborts the prompt RPC, neutralizes late results and never delivers partial attachments", async () => {
    const entered = deferred<void>();
    const prompt = deferred<PromptResponse>();
    const mock = createMockAgent({ prompt: () => { entered.resolve(); return prompt.promise; } });
    const cancelledRequests: unknown[] = [];
    mock.app.onNotification(methods.protocol.cancelRequest, (raw: unknown) => raw,
      (ctx: { params: unknown }) => { cancelledRequests.push(ctx.params); });
    const f = makeFixture(mock);
    try {
      await f.chat.start();
      const send = f.chat.prompt("with files", drafts());
      await entered.promise;
      assert.ok(
        f.envelopes.some((e) => JSON.stringify(e.op).includes("a.txt")),
        "the echo carries the attachment labels before teardown",
      );
      await f.chat.dispose();
      await send; // settles without throwing — teardown owns the retirement
      assert.strictEqual(cancelledRequests.length, 1, "teardown aborts the owning prompt signal");
      const rows = f.envelopes.length;
      const states = f.states.length;
      prompt.resolve({ stopReason: "end_turn" });
      mock.emitSessionUpdate("s1", chunk("late from a cancelled attachment turn"));
      f.spawned.emitStderr("late stderr");
      await settle();
      assert.strictEqual(f.envelopes.length, rows, "late result delivers zero rows");
      assert.strictEqual(f.states.length, states, "late result changes no state");
      assert.strictEqual(mock.received.prompt.length, 1, "exactly one prompt frame");
      assert.deepStrictEqual((mock.received.prompt[0] as PromptRequest).prompt, [
        { type: "text", text: "with files" },
        { type: "resource_link", uri: "file:///x/a.txt", name: "a.txt" },
        { type: "resource_link", uri: "file:///x/b.png", name: "b.png" },
      ], "the single frame carries the full block list");
      assert.strictEqual(f.chat.state().lifecycle.phase, "closed");
      assert.strictEqual(f.chat.state().turn.phase, "idle");
    } finally {
      prompt.resolve({ stopReason: "cancelled" });
      await f.chat.dispose();
    }
  });

  it("duplicate Sends while a turn runs produce exactly one prompt frame with the full block list", async () => {
    const prompt = deferred<PromptResponse>();
    const mock = createMockAgent({ prompt: () => prompt.promise });
    const f = makeFixture(mock);
    try {
      await f.chat.start();
      const first = f.chat.prompt("one", drafts());
      await settle();
      await assert.rejects(f.chat.prompt("two", drafts()), /progress|already/i);
      prompt.resolve({ stopReason: "end_turn" });
      await first;
      assert.strictEqual(mock.received.prompt.length, 1, "no second frame");
      const frame = (mock.received.prompt[0] as PromptRequest).prompt;
      assert.strictEqual(frame.length, 3, "full block list, nothing partial");
      assert.strictEqual((frame[0] as { type: string; text: string }).text, "one");
    } finally {
      prompt.resolve({ stopReason: "cancelled" });
      await f.chat.dispose();
    }
  });

  it("Stop-then-send: the send during cancelRequested rejects without queueing; one frame total", async () => {
    const prompt = deferred<PromptResponse>();
    const mock = createMockAgent({ prompt: () => prompt.promise });
    const f = makeFixture(mock);
    try {
      await f.chat.start();
      const first = f.chat.prompt("first", drafts());
      await settle();
      await cancelCapturedTurn(f.chat);
      await assert.rejects(f.chat.prompt("after stop", drafts()), /progress/i);
      prompt.resolve({ stopReason: "cancelled" });
      await first;
      assert.strictEqual(mock.received.prompt.length, 1);
      assert.strictEqual(f.chat.state().turn.phase, "idle");
    } finally {
      prompt.resolve({ stopReason: "cancelled" });
      await f.chat.dispose();
    }
  });
});

// 09.1-02 (ATT-01-PI): the same ownership matrix with pasted-image drafts —
// teardown aborts the image-bearing prompt, late results deliver nothing,
// and a duplicate send still emits exactly one frame (CON-10 parity).
describe("prompt ownership — pasted-image matrix (09.1-02)", () => {
  const PNG = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
    "base64",
  );
  const imageDraft = (): AttachmentDraft => ({
    id: "att-i1",
    name: "pasted-image-1.png",
    size: PNG.length,
    sniffedMime: "image/png",
    imageBytes: new Uint8Array(PNG),
  });
  const imageMock = (prompt?: () => Promise<PromptResponse>) =>
    createMockAgent({
      ...(prompt !== undefined ? { prompt } : {}),
      initialize: {
        ...DEFAULT_INITIALIZE_RESPONSE,
        agentCapabilities: { promptCapabilities: { image: true } },
      },
    });

  it("dispose during an image-bearing send aborts with one $/cancel_request, zero late rows, one frame", async () => {
    const entered = deferred<void>();
    const prompt = deferred<PromptResponse>();
    const mock = imageMock(() => { entered.resolve(); return prompt.promise; });
    const cancelledRequests: unknown[] = [];
    mock.app.onNotification(methods.protocol.cancelRequest, (raw: unknown) => raw,
      (ctx: { params: unknown }) => { cancelledRequests.push(ctx.params); });
    const f = makeFixture(mock);
    try {
      await f.chat.start();
      const send = f.chat.prompt("with image", [imageDraft()]);
      await entered.promise;
      await f.chat.dispose();
      await send;
      assert.strictEqual(cancelledRequests.length, 1, "teardown aborts the owning image prompt");
      const rows = f.envelopes.length;
      const states = f.states.length;
      prompt.resolve({ stopReason: "end_turn" });
      mock.emitSessionUpdate("s1", chunk("late from a cancelled image turn"));
      await settle();
      assert.strictEqual(f.envelopes.length, rows, "late result delivers zero rows");
      assert.strictEqual(f.states.length, states, "late result changes no state");
      assert.strictEqual(mock.received.prompt.length, 1, "exactly one frame");
      const blocks = (mock.received.prompt[0] as PromptRequest).prompt as
        { type: string; data?: string; text?: string }[];
      assert.deepStrictEqual(blocks.map((b) => b.type), ["text", "image"], "text + image block only");
      assert.deepEqual(Buffer.from(blocks[1]!.data!, "base64"), PNG, "the frame carries the pasted bytes once");
    } finally {
      prompt.resolve({ stopReason: "cancelled" });
      await f.chat.dispose();
    }
  });

  it("duplicate Sends while an image turn runs produce exactly one frame with the image block", async () => {
    const prompt = deferred<PromptResponse>();
    const f = makeFixture(imageMock(() => prompt.promise));
    try {
      await f.chat.start();
      const first = f.chat.prompt("one", [imageDraft()]);
      await settle();
      await assert.rejects(f.chat.prompt("two", [imageDraft()]), /progress|already/i);
      prompt.resolve({ stopReason: "end_turn" });
      await first;
      assert.strictEqual(f.mock.received.prompt.length, 1, "no second frame");
      const blocks = (f.mock.received.prompt[0] as PromptRequest).prompt as { type: string }[];
      assert.deepStrictEqual(blocks.map((b) => b.type), ["text", "image"], "nothing partial, nothing queued");
    } finally {
      prompt.resolve({ stopReason: "cancelled" });
      await f.chat.dispose();
    }
  });
});
