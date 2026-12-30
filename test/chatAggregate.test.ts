// CHAT-07: ChatAggregate composition — spawn → transport → initialize →
// chatId-routed updates with sessionId validation, pre-session/new buffering
// drained on id match, honest cancellation, full teardown.

import { cancelCapturedTurn } from "./support/capturedCancel.js";
import { settle, until } from "./support/ticks.js";
import assert from "node:assert";
import {
  RequestError,
  type NewSessionRequest,
  type NewSessionResponse,
  type PromptResponse,
  type SessionUpdate,
} from "@agentclientprotocol/sdk/unstable";
import { createChatAggregate } from "../src/chat/chatAggregate.js";
import { LaunchAgentDefinitionMissing } from "../src/chat/chatLifecycle.js";
import type { ChatAggregate, OutEnvelope } from "../src/chat/chatTypes.js";
import { PromptAbandonedError } from "../src/chat/promptDelivery.js";
import type { AgentDefinition } from "../src/connection/spawnTypes.js";
import type { AttachmentDraft } from "../src/attachments/attachmentDraft.js";
import { AttachmentSendError } from "../src/attachments/blockBuilder.js";
import { isAuthIntent, isAuthRequired } from "../src/util/errors.js";
import { createMockAgent, DEFAULT_INITIALIZE_RESPONSE } from "./mocks/agent.js";
import { connectMockAgent } from "./support/agentFixtures.js";
import { manualPresentationPorts } from "./support/manualPresentationPorts.js";
import type { AcpPeer } from "../src/protocol/peer.js";
import type { TurnHealth } from "../src/host/turnWatchdog.js";
import { createChatViewPresenter, createSnapshotDelivery } from "../src/presentation/chatViewPresenter.js";
import { inertWatchdog } from "./support/watchdogFixture.js";
import { fakeSpawned } from "./support/fakeSpawned.js";
import { createRecordingLog, type RecordingLog } from "./support/recordingLog.js";
import { recordingOwner, type SettlementRecords } from "./support/submissionOwner.js";
import { PNG_1X1 as PNG_A } from "./support/png.js";
import { agentDefinition, chunk, makeFixture } from "./support/chatAggregateFixture.js";

describe("ChatAggregate", () => {
  it("cancelTurn on an idle or disposed aggregate never sends cancellation or tears down", async () => {
    const f = makeFixture();
    await cancelCapturedTurn(f.chat);
    await f.chat.start();
    await cancelCapturedTurn(f.chat);
    await f.chat.prompt("complete");
    await cancelCapturedTurn(f.chat);
    assert.deepStrictEqual(f.mock.received.cancel, []);
    assert.strictEqual(f.spawned.killCount, 0);
    assert.strictEqual(f.chat.state().lifecycle.phase, "ready");
    await f.chat.dispose();
    const states = f.states.length;
    await cancelCapturedTurn(f.chat);
    assert.strictEqual(f.states.length, states);
    assert.strictEqual(f.spawned.killCount, 1);
  });

  it("full flow: start → initialize → first prompt lazily creates the session; a pre-response update is buffered then drained on id match", async () => {
    const mock = createMockAgent({
      newSession: async () => {
        // Pitfall 5 fixture: update lands BEFORE the session/new response.
        mock.emitSessionUpdate("s1", chunk("early "));
        await settle();
        return { sessionId: "s1" } as NewSessionResponse;
      },
      prompt: () => ({ stopReason: "end_turn" }) as PromptResponse,
    });
    const f = makeFixture(mock);
    await f.chat.start();
    assert.strictEqual(f.chat.state().lifecycle.phase, "ready");

    await f.chat.prompt("hello");
    // the early update was buffered and drained into the timeline
    assert.ok(
      f.envelopes.some((e) => e.op.kind === "append" && e.op.item.type === "agent"),
      "buffered pre-session/new update reached the timeline",
    );
    const newReq = mock.received.sessionNew[0] as NewSessionRequest;
    assert.strictEqual(newReq.cwd, "/ws");
    assert.strictEqual(mock.received.prompt[0].sessionId, "s1");
    const text = JSON.stringify(mock.received.prompt[0].prompt);
    assert.ok(text.includes("hello"));
    assert.strictEqual(f.chat.state().turn.phase, "idle");
    await f.chat.close();
  });

  it("regression 06.3-11: an agent-echoed user_message_chunk claims the echo row; a definitely failed prompt withdraws it", async () => {
    // echo claimed by the agent's own re-stream — one user row, patched in place
    const echoer = createMockAgent({
      prompt: async () => {
        echoer.emitSessionUpdate("s1", {
          sessionUpdate: "user_message_chunk",
          messageId: "u1",
          content: { type: "text", text: "show me" },
        } as SessionUpdate);
        await settle();
        return { stopReason: "end_turn" } as PromptResponse;
      },
    });
    const f1 = makeFixture(echoer);
    await f1.chat.start();
    await f1.chat.prompt("show me");
    const userRows1 = f1.chat.snapshot().items.filter((i) => i.type === "user");
    assert.strictEqual(userRows1.length, 1, "agent echo claims the local row — no duplicate");
    assert.strictEqual((userRows1[0] as { text: string }).text, "show me");
    assert.ok(
      f1.envelopes.some((e) => e.op.kind === "patch" && e.op.id.startsWith("user-")),
      "claim surfaces as a patch on the echoed row",
    );
    await f1.chat.close();

    // A DEFINITE pre-execution failure (-32602 agent-refused) withdraws the
    // echo; an uncertain one keeps it (CR-05).
    const failing = createMockAgent({
      prompt: async () => {
        throw new RequestError(-32602, "agent refused the prompt");
      },
    });
    const f2 = makeFixture(failing);
    await f2.chat.start();
    await assert.rejects(f2.chat.prompt("never delivered"));
    assert.ok(
      !f2.chat.snapshot().items.some((i) => i.type === "user"),
      "failed prompt leaves no user row",
    );
    assert.ok(
      f2.envelopes.some((e) => e.op.kind === "remove" && e.op.id.startsWith("user-")),
      "withdrawal emitted as a remove op",
    );
    await f2.chat.close();
  });

  it("a prompt failure whose text mentions an API key stays an ordinary error and the next send reaches the agent", async () => {
    let calls = 0;
    const mock = createMockAgent({
      prompt: async () => {
        calls += 1;
        if (calls === 1) throw new RequestError(-32603, "Quota exceeded for this API key");
        return { stopReason: "end_turn" };
      },
    });
    const f = makeFixture(mock);
    await f.chat.start();
    await assert.rejects(
      () => f.chat.prompt("first"),
      (error: unknown) => error instanceof RequestError && error.code === -32603,
    );
    assert.strictEqual(f.chat.state().lifecycle.phase, "ready");
    assert.strictEqual(f.chat.state().binding.state, "established");
    assert.ok(
      f.log.entries.some((entry) => entry.level === "error" && entry.line.includes("chatAggregate: prompt failed")),
      "a text-only auth error is logged like any other prompt failure",
    );
    assert.ok(
      !f.log.entries.some((entry) => entry.line.includes("authentication required")),
      "no auth-required routing occurred",
    );

    await f.chat.prompt("second");
    assert.strictEqual(mock.received.prompt.length, 2, "the following send reached the agent");
    assert.deepStrictEqual(mock.received.prompt[1]?.prompt, [{ type: "text", text: "second" }]);
    await f.chat.close();
  });

  it("a -32000 prompt failure still moves the chat to auth-required", async () => {
    const mock = createMockAgent({
      prompt: async () => { throw new RequestError(-32000, "Authentication required"); },
    });
    const f = makeFixture(mock);
    await f.chat.start();
    await assert.rejects(() => f.chat.prompt("needs sign-in"), (error: unknown) => isAuthRequired(error));
    assert.strictEqual(f.chat.state().lifecycle.phase, "auth-required");
    await assert.rejects(() => f.chat.prompt("blocked"), /chat is not ready/);
    assert.strictEqual(mock.received.prompt.length, 1, "the following send never reached the agent");
    await f.chat.close().catch(() => undefined);
  });

  it("discards updates with a non-matching sessionId, and everything after teardown", async () => {
    const f = makeFixture();
    await f.chat.start();
    await f.chat.prompt("hi");
    f.mock.emitSessionUpdate("not-mine", chunk("nope"));
    await settle();
    assert.ok(!f.envelopes.some((e) => JSON.stringify(e.op).includes("nope")));
    assert.ok(
      f.log.entries.some((entry) => entry.level === "debug" && entry.line.includes("unannounced-session-update")),
      "an unannounced session trace is logged at debug",
    );

    await f.chat.close();
    const count = f.envelopes.length;
    f.mock.emitSessionUpdate("s1", chunk("late"));
    await settle();
    assert.strictEqual(f.envelopes.length, count, "post-teardown update discarded");
  });

  it("prompt → update stream → response settles the turn; ops carry {chatId, rev, op} with monotonic rev", async () => {
    const mock = createMockAgent({
      prompt: async () => {
        mock.emitSessionUpdate("s1", chunk("part 1 "));
        mock.emitSessionUpdate("s1", chunk("part 2"));
        await settle();
        return { stopReason: "end_turn" } as PromptResponse;
      },
    });
    const f = makeFixture(mock);
    await f.chat.start();
    await f.chat.prompt("q");
    for (const e of f.envelopes) {
      assert.strictEqual(e.chatId, "chat-1");
      assert.ok(Number.isInteger(e.rev) && e.rev > 0);
    }
    const revs = f.envelopes.map((e) => e.rev);
    assert.deepStrictEqual(revs, [...revs].sort((a, b) => a - b), "revs monotonic");
    assert.strictEqual(new Set(revs).size, revs.length, "revs unique");
    assert.strictEqual(f.chat.state().turn.phase, "idle");
    await f.chat.close();
  });

  it("regression 06.3-11: the sent prompt is locally echoed as a user row that survives snapshot replay", async () => {
    const mock = createMockAgent({
      // A live-turn agent that never sends user_message_chunk — the protocol
      // only promises the replay on session load.
      prompt: async () => {
        mock.emitSessionUpdate("s1", chunk("answer"));
        await settle();
        return { stopReason: "end_turn" } as PromptResponse;
      },
    });
    const f = makeFixture(mock);
    await f.chat.start();
    await f.chat.prompt("show me my own line");
    const echo = f.envelopes.find(
      (e) => e.op.kind === "append" && e.op.item.type === "user",
    );
    assert.ok(echo, "prompt emitted a user-row append op");
    assert.strictEqual(echo!.op.kind === "append" && echo!.op.item.type === "user" ? echo!.op.item.text : undefined, "show me my own line");
    // replay: the echo is a host-aggregate row, not renderer-only DOM
    const snap = f.chat.snapshot();
    assert.ok(
      snap.items.some((i) => i.type === "user" && i.text === "show me my own line"),
      "user row survives snapshot replay",
    );
    await f.chat.close();
  });

  it("regression WR-01: the echo claim window closes at the prompt-response boundary (success and cancellation)", async () => {
    // success: a later agent-initiated user-role message must not overwrite the echoed row
    const mock = createMockAgent({
      prompt: async () => ({ stopReason: "end_turn" }) as PromptResponse,
    });
    const f = makeFixture(mock);
    await f.chat.start();
    await f.chat.prompt("my prompt");
    mock.emitSessionUpdate("s1", {
      sessionUpdate: "user_message_chunk",
      content: { type: "text", text: "agent-side note" },
    } as SessionUpdate);
    await settle();
    const users = f.chat.snapshot().items.filter((i) => i.type === "user") as { text: string }[];
    assert.deepStrictEqual(users.map((u) => u.text), ["my prompt", "agent-side note"]);
    await f.chat.close();

    // cancellation: the echoed row is retained but no longer claimable
    const canceller = createMockAgent({
      prompt: async () => {
        throw new RequestError(-32800, "cancelled");
      },
    });
    const f2 = makeFixture(canceller);
    await f2.chat.start();
    await f2.chat.prompt("stopped"); // user cancellation settles without throwing
    canceller.emitSessionUpdate("s1", {
      sessionUpdate: "user_message_chunk",
      content: { type: "text", text: "after cancel" },
    } as SessionUpdate);
    await settle();
    const users2 = f2.chat.snapshot().items.filter((i) => i.type === "user") as { text: string }[];
    assert.deepStrictEqual(users2.map((u) => u.text), ["stopped", "after cancel"]);
    await f2.chat.close();
  });

  it("regression WR-01: consecutive live turns — the second turn's echo claims only its own row", async () => {
    let n = 0;
    const mock = createMockAgent({
      prompt: async () => {
        n += 1;
        mock.emitSessionUpdate("s1", {
          sessionUpdate: "user_message_chunk",
          messageId: `u${n}`,
          content: { type: "text", text: `prompt ${n}` },
        } as SessionUpdate);
        await settle();
        return { stopReason: "end_turn" } as PromptResponse;
      },
    });
    const f = makeFixture(mock);
    await f.chat.start();
    await f.chat.prompt("prompt 1");
    await f.chat.prompt("prompt 2");
    const users = f.chat.snapshot().items.filter((i) => i.type === "user") as { text: string }[];
    assert.deepStrictEqual(users.map((u) => u.text), ["prompt 1", "prompt 2"]);
    await f.chat.close();
  });

  it("regression WR-01: a definitely failed prompt withdraws only its echo — a later agent-side user chunk appends independently", async () => {
    let fail = true;
    const mock = createMockAgent({
      prompt: async () => {
        if (fail) throw new RequestError(-32602, "agent refused the prompt");
        return { stopReason: "end_turn" } as PromptResponse;
      },
    });
    const f = makeFixture(mock);
    await f.chat.start();
    await assert.rejects(() => f.chat.prompt("never delivered"));
    assert.ok(
      !f.chat.snapshot().items.some((i) => i.type === "user"),
      "the definitely-failed prompt leaves no user row",
    );
    mock.emitSessionUpdate("s1", {
      sessionUpdate: "user_message_chunk",
      messageId: "late",
      content: { type: "text", text: "agent-side note" },
    } as SessionUpdate);
    await settle();
    const users = f.chat.snapshot().items.filter((i) => i.type === "user") as { text: string }[];
    assert.deepStrictEqual(users.map((u) => u.text), ["agent-side note"], "the late chunk appends; nothing else is touched");
    await f.chat.close();
  });

  it("regression WR-01: a retired generation's stale echo cannot be claimed after reconnect", async () => {
    const mock = createMockAgent({
      initialize: {
        ...DEFAULT_INITIALIZE_RESPONSE,
        agentCapabilities: { sessionCapabilities: { resume: {} } },
      },
      prompt: () => new Promise<PromptResponse>(() => {}),
    });
    const f = makeFixture(mock);
    await f.chat.start();
    void f.chat.prompt("mid-flight"); // echo armed, prompt pending forever
    await settle();
    await settle();
    await f.chat.reconnect(); // retires the owning generation (auth replacement)
    mock.emitSessionUpdate("s1", {
      sessionUpdate: "user_message_chunk",
      content: { type: "text", text: "intruder" },
    } as SessionUpdate);
    await settle();
    const users = f.chat.snapshot().items.filter((i) => i.type === "user") as { text: string }[];
    assert.deepStrictEqual(
      users.map((u) => u.text),
      ["mid-flight", "intruder"],
      "the retired turn's prompt survives verbatim; the new-generation chunk appends as its own row",
    );
    await f.chat.close();
  });

  it("regression WR-01: session/load replayed user chunks append as ordinary rows — no echo machinery interferes", async () => {
    const mock = createMockAgent({
      initialize: {
        ...DEFAULT_INITIALIZE_RESPONSE,
        agentCapabilities: { loadSession: true, sessionCapabilities: { list: {} } },
      },
      loadSession: async () => {
        mock.emitSessionUpdate("sess-9", {
          sessionUpdate: "user_message_chunk",
          messageId: "r1",
          content: { type: "text", text: "replied earlier" },
        } as SessionUpdate);
        mock.emitSessionUpdate("sess-9", {
          sessionUpdate: "user_message_chunk",
          messageId: "r1",
          content: { type: "text", text: " (continued)" },
        } as SessionUpdate);
        mock.emitSessionUpdate("sess-9", {
          sessionUpdate: "user_message_chunk",
          messageId: "r2",
          content: { type: "text", text: "second replayed prompt" },
        } as SessionUpdate);
        await settle();
        return {};
      },
    });
    const f = makeFixture(mock);
    await f.chat.loadExisting("sess-9");
    const users = f.chat.snapshot().items.filter((i) => i.type === "user") as { text: string }[];
    assert.deepStrictEqual(
      users.map((u) => u.text),
      ["replied earlier (continued)", "second replayed prompt"],
      "replayed user rows merge by messageId and append in order",
    );
    await f.chat.close();
  });

  it("stderr → timeline stderr row; crash → lifecycle crashed + crash item + kill handle disposed", async () => {
    const f = makeFixture();
    await f.chat.start();
    f.spawned.emitStderr("warn: something");
    await settle();
    assert.ok(f.envelopes.some((e) => e.op.kind === "append" && e.op.item.type === "stderr"));

    f.spawned.emitCrash({ code: 1, signal: null, stderr: "warn: something" });
    await settle();
    assert.strictEqual(f.chat.state().lifecycle.phase, "crashed");
    assert.ok(f.envelopes.some((e) => e.op.kind === "append" && e.op.item.type === "crash"));
    assert.ok(f.spawned.killCount >= 1, "kill handle exercised");
  });

  it("stop(): session/cancel once, tracker entries resolved cancelled, full teardown; second stop is a no-op", async () => {
    let resolvePrompt!: (r: PromptResponse) => void;
    const mock = createMockAgent({
      prompt: () => new Promise<PromptResponse>((res) => {
        resolvePrompt = res;
      }),
    });
    const f = makeFixture(mock);
    await f.chat.start();
    const turn = f.chat.prompt("long running");
    await settle();
    assert.strictEqual(f.chat.state().turn.phase, "running");

    // agent-initiated request in flight while the turn runs
    const permission = f.mock.requestPermission({
      sessionId: "s1",
      toolCall: { toolCallId: "t1", title: "run tests", kind: "other" },
      options: [{ optionId: "allow", name: "Allow", kind: "allow_once" }],
    });
    await until(() => f.chat.pendingInteractions().length === 1, "pending permission registered");

    await f.chat.close();
    assert.deepStrictEqual(mock.received.cancel, [{ sessionId: "s1" }]);
    // tracker entries resolved cancelled exactly once
    const perm = (await permission) as { outcome: { outcome: string } };
    assert.strictEqual(perm.outcome.outcome, "cancelled");
    assert.ok(f.spawned.killCount >= 1, "process-group kill handle exercised");
    assert.strictEqual(f.chat.state().lifecycle.phase, "closed");

    resolvePrompt({ stopReason: "cancelled" });
    await turn; // settles without throwing despite teardown

    const kills = f.spawned.killCount;
    const cancels = mock.received.cancel.length;
    await f.chat.close();
    assert.strictEqual(f.spawned.killCount, kills, "second stop is a no-op");
    assert.strictEqual(mock.received.cancel.length, cancels, "no duplicate session/cancel");
  });

  it("the end of a v1 turn cancels what the turn asked, and nothing else", async () => {
    let resolvePrompt!: (r: PromptResponse) => void;
    const f = makeFixture(createMockAgent({ prompt: () => new Promise<PromptResponse>((res) => { resolvePrompt = res; }) }));
    const ask = (id: string) => f.mock.requestPermission({
      sessionId: "s1",
      toolCall: { toolCallId: id, title: id, kind: "other" },
      options: [{ optionId: "allow", name: "Allow", kind: "allow_once" }],
    }) as Promise<{ outcome: { outcome: string } }>;
    try {
      await f.chat.start();
      const first = f.chat.prompt("first");
      await until(() => f.mock.received.prompt.length === 1, "first prompt");
      resolvePrompt({ stopReason: "end_turn" });
      await first;
      void ask("between turns").catch(() => {});
      await until(() => f.chat.pendingInteractions().length === 1, "a request without a turn");
      const second = f.chat.prompt("second");
      await until(() => f.mock.received.prompt.length === 2, "second prompt");
      const left = [ask("one"), ask("two")];
      await until(() => f.chat.pendingInteractions().length === 3, "the requests of the turn");
      resolvePrompt({ stopReason: "end_turn" });
      await second;
      for (const answer of left) assert.equal((await answer).outcome.outcome, "cancelled");
      assert.deepEqual(f.chat.pendingInteractions().map((card) => card.kind === "permission" && card.title), ["between turns"]);
      assert.equal(f.chat.state().turn.phase, "idle");
    } finally {
      await f.chat.dispose();
    }
  });

  it("a stop before session/prompt rejects the send instead of reporting it delivered", async () => {
    let created: ((r: NewSessionResponse) => void) | undefined;
    const f = makeFixture(createMockAgent({
      newSession: () => new Promise<NewSessionResponse>((resolve) => { created = resolve; }),
    }));
    await f.chat.start();
    const sent = assert.rejects(f.chat.prompt("never arrives"), PromptAbandonedError);
    await until(() => created !== undefined, "session/new request captured");
    const closed = f.chat.close();
    assert.ok(created !== undefined, "session/new request captured");
    created({ sessionId: "s1" } as NewSessionResponse);
    await closed;
    await sent;
    assert.strictEqual(f.mock.received.prompt.length, 0);
  });

  it("prompt while a turn is running is refused; stop-then-prompt on disposed chat is refused", async () => {
    const f = makeFixture(createMockAgent({ prompt: () => new Promise(() => {}) }));
    await f.chat.start();
    const turn = f.chat.prompt("first");
    await settle();
    await assert.rejects(() => f.chat.prompt("second"), /turn/i);
    await f.chat.close();
    await assert.rejects(() => f.chat.prompt("after-stop"), /disposed|closed/i);
    void turn;
  });
});

// 51-01 (QUEUE-01): the drain hands the queued item's acceptance owner to the
// single settlement seam; no other observable changes.
describe("51-01 queue owner", () => {
  it("the queued head settles with its owner, once", async () => {
    const responses: Array<(r: PromptResponse) => void> = [];
    const mock = createMockAgent({
      prompt: () => new Promise<PromptResponse>((res) => { responses.push(res); }),
    });
    const f = makeFixture(mock);
    const records: SettlementRecords = { settled: [], dropped: [] };
    try {
      await f.chat.start();
      const turn = f.chat.prompt("turn");
      await settle();
      f.chat.enqueuePrompt({ text: "owned", owner: recordingOwner("act-9", records) });
      responses[0]({ stopReason: "end_turn" });
      await turn;
      await settle();
      await settle();
      assert.strictEqual(f.mock.received.prompt.length, 2, "the queued head was delivered");
      responses[1]?.({ stopReason: "end_turn" });
      await settle();
      assert.deepStrictEqual(records, { settled: [{ actionId: "act-9", outcome: "sent" }], dropped: [] });
    } finally {
      await f.chat.close();
    }
  });
});

describe("ChatAggregate E2 activity time", () => {
    it("carries the agent's session updatedAt when it is the newest fact", async () => {
      const f = makeFixture();
      await f.chat.start();
      await f.chat.prompt("hello");
      const sessionId = f.chat.state().sessionId;
      assert.ok(sessionId !== undefined);
      const agentAt = Date.parse("2030-01-02T03:04:05Z");
      f.mock.emitSessionUpdate(sessionId, {
        sessionUpdate: "session_info_update",
        updatedAt: "2030-01-02T03:04:05Z",
      } as SessionUpdate);
      await until(() => f.chat.state().lastActivityAt === agentAt, "activity timestamp");
      assert.strictEqual(f.chat.state().lastActivityAt, agentAt);
      await f.chat.dispose();
    });

    it("keeps the newer host-observed prompt time over an older agent updatedAt", async () => {
      const f = makeFixture();
      await f.chat.start();
      await f.chat.prompt("hello");
      const observed = f.chat.state().lastActivityAt;
      assert.ok(observed !== undefined, "a live prompt is observed activity");
      f.mock.emitSessionUpdate(f.chat.state().sessionId!, {
        sessionUpdate: "session_info_update",
        title: "Older title",
        updatedAt: "2000-01-01T00:00:00Z",
      } as SessionUpdate);
      await until(() => f.chat.sessionTitle() === "Older title", "older session title");
      assert.ok(f.chat.state().lastActivityAt! >= observed, "the older agent stamp never rewinds the time");
      await f.chat.dispose();
    });

    it("ignores an unparseable updatedAt instead of inventing a time", async () => {
      const f = makeFixture();
      await f.chat.start();
      await f.chat.prompt("hello");
      const observed = f.chat.state().lastActivityAt;
      assert.ok(observed !== undefined, "a live prompt is observed activity");
      f.mock.emitSessionUpdate(f.chat.state().sessionId!, {
        sessionUpdate: "session_info_update",
        title: "Invalid stamp",
        updatedAt: "not-a-date",
      } as SessionUpdate);
      await until(() => f.chat.sessionTitle() === "Invalid stamp", "invalid stamp title");
      assert.ok(f.chat.state().lastActivityAt! >= observed, "an unparseable stamp invents nothing");
      await f.chat.dispose();
    });
  });
