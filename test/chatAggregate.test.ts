// CHAT-07: ChatAggregate composition — spawn → transport → initialize →
// chatId-routed updates with sessionId validation, pre-session/new buffering
// drained on id match, honest cancellation, full teardown.

import { cancelCapturedTurn } from "./support/capturedCancel.js";
import assert from "node:assert";
import {
  RequestError,
  type NewSessionRequest,
  type NewSessionResponse,
  type PromptRequest,
  type PromptResponse,
  type RequestPermissionRequest,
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
import type { TurnHealth, TurnWatchdog } from "../src/host/turnWatchdog.js";
import { fakeSpawned } from "./support/fakeSpawned.js";
import { createRecordingLog, type RecordingLog } from "./support/recordingLog.js";

const agentDefinition: AgentDefinition = { command: "mock", args: [] };

type Fixture = {
  chat: ChatAggregate;
  deps: Parameters<typeof createChatAggregate>[0]["deps"];
  spawned: ReturnType<typeof fakeSpawned>;
  mock: ReturnType<typeof createMockAgent>;
  envelopes: OutEnvelope[];
  states: Array<{ lifecycle: string; turn: string }>;
  /** Every agent definition establish() actually handed to spawnAgent. */
  spawns: AgentDefinition[];
  log: RecordingLog;
};

function makeFixture(
  mock = createMockAgent(),
  overrides: Partial<Pick<
    Parameters<typeof createChatAggregate>[0]["deps"],
    "resolveLaunchAgentDefinition" | "presentationPorts" | "createWatchdog" | "onTurnHealth" | "onHealthDismissal"
  >> = {},
): Fixture {
  const envelopes: OutEnvelope[] = [];
  const states: Array<{ lifecycle: string; turn: string }> = [];
  const spawned = fakeSpawned();
  const spawns: AgentDefinition[] = [];
  const log = createRecordingLog();

  const deps = {
    ...overrides,
    spawnAgent: (launched: AgentDefinition) => {
      spawns.push(launched);
      return spawned;
    },
    createConnection: connectMockAgent(mock),
    initialize: (peer: AcpPeer) => peer.initialize(),
    isAuthIntent,
    isAuthRequired,
    log: log.log,
    emit: (e: OutEnvelope) => envelopes.push(e),
    onStateChange: (s: { lifecycle: { phase: string }; turn: { phase: string } }) =>
      states.push({ lifecycle: s.lifecycle.phase, turn: s.turn.phase }),
  };

  const chat = createChatAggregate({ agentDefinition, cwd: "/ws", chatId: "chat-1", deps });
  return { chat, deps, spawned, mock, envelopes, states, spawns, log };
}

const chunk = (text: string): SessionUpdate =>
  ({ sessionUpdate: "agent_message_chunk", messageId: "m1", content: { type: "text", text } }) as SessionUpdate;

function settle() {
  return new Promise((r) => setImmediate(r));
}

/** Event-loop turns until `ready` holds (bounded). Frames reach the aggregate
 * on the SDK's one-frame-per-task cadence — never on microtasks alone. */
async function settleUntil(ready: () => boolean, maxTicks = 50): Promise<void> {
  for (let i = 0; i < maxTicks && !ready(); i += 1) await settle();
}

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

  it("logs a failed prompt at error level", async () => {
    const f = makeFixture(createMockAgent({
      prompt: async () => { throw new RequestError(-32602, "agent refused the prompt"); },
    }));
    await f.chat.start();
    await assert.rejects(f.chat.prompt("never delivered"));
    assert.ok(
      f.log.entries.some((entry) => entry.level === "error" && entry.line.includes("chatAggregate: prompt failed")),
      "a failed prompt is an error line",
    );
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

  it("regression WR-01: a cancelled stopReason acknowledgement keeps the echoed prompt and closes the claim window", async () => {
    const mock = createMockAgent({
      prompt: async () => ({ stopReason: "cancelled" }) as PromptResponse,
    });
    const f = makeFixture(mock);
    await f.chat.start();
    await f.chat.prompt("stopped by agent");
    assert.strictEqual(f.chat.state().turn.phase, "idle");
    mock.emitSessionUpdate("s1", {
      sessionUpdate: "user_message_chunk",
      content: { type: "text", text: "after cancel" },
    } as SessionUpdate);
    await settle();
    const users = f.chat.snapshot().items.filter((i) => i.type === "user") as { text: string }[];
    assert.deepStrictEqual(users.map((u) => u.text), ["stopped by agent", "after cancel"]);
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
    } as unknown as RequestPermissionRequest);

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

  it("a stop before session/prompt rejects the send instead of reporting it delivered", async () => {
    let created: ((r: NewSessionResponse) => void) | undefined;
    const f = makeFixture(createMockAgent({
      newSession: () => new Promise<NewSessionResponse>((resolve) => { created = resolve; }),
    }));
    await f.chat.start();
    const sent = assert.rejects(f.chat.prompt("never arrives"), PromptAbandonedError);
    while (created === undefined) await settle();
    const closed = f.chat.close();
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

// 09.1-02 (ATT-01-PI): pasted-image lifecycle parity + timeline echo at the
// aggregate layer — image blocks on the owning frame, sanitized names in the
// echo, withdrawal with the text on failure, zero cross-chat delivery.
describe("ChatAggregate pasted-image matrix (09.1-02)", () => {
  const PNG_A = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
    "base64",
  );
  const PNG_B = Buffer.concat([PNG_A, Buffer.from([0x00, 0xff])]);
  const imageDraft = (id: string, name: string, bytes: Buffer): AttachmentDraft => ({
    id,
    name,
    size: bytes.length,
    sniffedMime: "image/png",
    imageBytes: new Uint8Array(bytes),
  });
  const imageMock = (prompt?: () => Promise<PromptResponse>) =>
    createMockAgent({
      ...(prompt !== undefined ? { prompt } : {}),
      initialize: {
        ...DEFAULT_INITIALIZE_RESPONSE,
        agentCapabilities: { promptCapabilities: { image: true } },
      },
    });

  it("the echo row's attachment summary lists the pasted-image name; a definite failure withdraws it (T-9.1-09)", async () => {
    // Accepted send: the echo carries the sanitized display name only.
    const f1 = makeFixture(imageMock());
    try {
      await f1.chat.start();
      await f1.chat.prompt("see this", [imageDraft("att-i1", "pasted-image-1.png", PNG_A)]);
      const user = f1.chat.snapshot().items.find((i) => i.type === "user") as
        { text: string; attachments?: { name: string; kind: string; image?: unknown; preview?: { src: string } }[] } | undefined;
      assert.ok(user, "echo row present");
      // 16-05 (G-16-1): an image echo carries the host-validated preview —
      // base64 appears ONLY inside the validated data: URI, never as a raw
      // bytes field, and the input entry is never persisted.
      const entry = user!.attachments?.[0]!;
      assert.equal(entry.name, "pasted-image-1.png");
      assert.equal(entry.kind, "image");
      assert.equal(entry.image, undefined, "raw base64 input never persisted");
      assert.equal(entry.preview?.src, `data:image/png;base64,${PNG_A.toString("base64")}`);
      const echoText = JSON.stringify(f1.envelopes);
      assert.ok(echoText.includes("pasted-image-1.png"), "echo envelope carries the pasted name");
      assert.ok(!echoText.includes('"image":{"data"'), "no raw image-input field in the echo");
    } finally {
      await f1.chat.close();
    }

    // Definite failure: the echo (text + attachment labels) is withdrawn.
    const f2 = makeFixture(imageMock(async () => { throw new RequestError(-32602, "agent refused the prompt"); }));
    try {
      await f2.chat.start();
      await assert.rejects(f2.chat.prompt("never", [imageDraft("att-i1", "pasted-image-2.png", PNG_A)]));
      assert.ok(!f2.chat.snapshot().items.some((i) => i.type === "user"), "no user row survives");
      assert.ok(
        f2.envelopes.some((e) => e.op.kind === "remove" && e.op.id.startsWith("user-")),
        "withdrawal removes the echo including its attachment summary",
      );
    } finally {
      await f2.chat.close();
    }
  });

  it("16-05: image drafts echo a validated preview; non-image client drafts stay label-only (G-16-1)", async () => {
    const clientImage: AttachmentDraft = {
      id: "att-c1", name: "picked.png", size: PNG_A.length, kind: "image",
      bytes: new Uint8Array(PNG_A), mimeType: "image/png",
    };
    const clientFile: AttachmentDraft = {
      id: "att-c2", name: "notes.txt", size: 4, kind: "file",
      bytes: new Uint8Array([0x61, 0x62, 0x63, 0x64]),
    };
    const f = makeFixture(createMockAgent({
      initialize: {
        ...DEFAULT_INITIALIZE_RESPONSE,
        agentCapabilities: { promptCapabilities: { embeddedContext: true, image: true } },
      },
    }));
    try {
      await f.chat.start();
      await f.chat.prompt("mixed", [clientImage, clientFile]);
      const user = f.chat.snapshot().items.find((i) => i.type === "user") as
        { attachments?: { name: string; kind: string; preview?: { src: string } }[] } | undefined;
      assert.ok(user, "echo row present");
      assert.equal(user!.attachments?.[0]?.name, "picked.png");
      assert.equal(user!.attachments?.[0]?.preview?.src, `data:image/png;base64,${PNG_A.toString("base64")}`);
      assert.deepEqual(user!.attachments?.[1], { name: "notes.txt", kind: "file" }, "file draft stays label-only");
    } finally {
      await f.chat.close();
    }
  });

  it("two chats with separate image-capable agents: each send carries exactly its own image block, zero cross-delivery (CHAT-07, T-9.1-08)", async () => {
    const fa = makeFixture(imageMock());
    const fb = makeFixture(imageMock());
    try {
      await fa.chat.start();
      await fb.chat.start();
      await fa.chat.prompt("for a", [imageDraft("att-a1", "pasted-image-1.png", PNG_A)]);
      await fb.chat.prompt("for b", [imageDraft("att-b1", "pasted-image-2.png", PNG_B)]);

      const framesOf = (f: Fixture) => f.mock.received.prompt as unknown as
        { prompt: { type: string; data?: string; text?: string }[] }[];
      const fa_ = framesOf(fa);
      const fb_ = framesOf(fb);
      assert.equal(fa_.length, 1, "one frame in A");
      assert.equal(fb_.length, 1, "one frame in B");
      const imgA = fa_[0]!.prompt.find((b) => b.type === "image")!;
      const imgB = fb_[0]!.prompt.find((b) => b.type === "image")!;
      assert.deepEqual(Buffer.from(imgA.data!, "base64"), PNG_A, "A carries its own image bytes");
      assert.deepEqual(Buffer.from(imgB.data!, "base64"), PNG_B, "B carries its own image bytes");
      const aText = JSON.stringify(fa.envelopes);
      const bText = JSON.stringify(fb.envelopes);
      assert.ok(aText.includes("pasted-image-1.png") && !aText.includes("pasted-image-2.png"), "A echoes only its own image");
      assert.ok(bText.includes("pasted-image-2.png") && !bText.includes("pasted-image-1.png"), "B echoes only its own image");
    } finally {
      await fa.chat.dispose();
      await fb.chat.dispose();
    }
  });

  // 42-02 (CONF-03): every establishment resolves the current effective
  // agent definition through the seam; a missing answer never spawns.
  describe("current agent definition resolution", () => {
    it("establish consults the resolver and agentDefinition() reports the launched agent definition, not the captured one", async () => {
      const next: AgentDefinition = { command: "edited", args: ["--new"] };
      const f = makeFixture(createMockAgent(), { resolveLaunchAgentDefinition: () => ({ kind: "available", agentDefinition: next }) });
      try {
        await f.chat.start();
        assert.deepEqual(f.spawns, [next], "the resolved agentDefinition reached spawnAgent");
        assert.deepEqual(f.chat.agentDefinition(), next, "agentDefinition() reports the running agentDefinition");
        assert.equal(f.chat.state().lifecycle.phase, "ready");
      } finally {
        await f.chat.dispose();
      }
    });

    it("a missing resolution refuses establishment with LaunchAgentDefinitionMissing and spawns nothing", async () => {
      const f = makeFixture(createMockAgent(), {
        resolveLaunchAgentDefinition: () => ({ kind: "missing", reason: 'agentDefinition "demo-agent" was removed' }),
      });
      try {
        await assert.rejects(f.chat.start(), (error: unknown) =>
          error instanceof LaunchAgentDefinitionMissing && /demo-agent/.test(error.reason));
        assert.deepEqual(f.spawns, [], "zero spawns");
        assert.deepEqual(f.chat.agentDefinition(), agentDefinition, "no running agentDefinition is claimed");
      } finally {
        await f.chat.dispose();
      }
    });

    it("no resolver keeps the captured agent definition (existing behaviour)", async () => {
      const f = makeFixture();
      try {
        await f.chat.start();
        assert.deepEqual(f.spawns, [agentDefinition]);
        assert.deepEqual(f.chat.agentDefinition(), agentDefinition);
      } finally {
        await f.chat.dispose();
      }
    });
  });
});

// 09-03 (ATT-01): send-path gating — embed/link decision at the single send
// site, capability gating, out-of-cwd warning, send-time read failures.
describe("ChatAggregate prompt attachments (09-03)", () => {
  const encoder = new TextEncoder();
  type Reads = Record<string, Uint8Array | Error>;

  function makeAttachmentFixture(opts: { embeddedContext: boolean; reads?: Reads }) {
    const mock = createMockAgent({
      initialize: {
        ...DEFAULT_INITIALIZE_RESPONSE,
        agentCapabilities: { promptCapabilities: { embeddedContext: opts.embeddedContext } },
      },
    });
    const f = makeFixture(mock);
    const deps = f.deps as {
      resolveAttachmentPath?: (p: string) => Promise<string>;
      readAttachmentBytes?: (p: string) => Promise<Uint8Array>;
    };
    deps.resolveAttachmentPath = async (p) => p;
    if (opts.reads !== undefined) {
      deps.readAttachmentBytes = async (p) => {
        const v = opts.reads![p];
        if (v === undefined) throw new Error("ENOENT");
        if (v instanceof Error) throw v;
        return v;
      };
    }
    return f;
  }

  it("embeds an out-of-cwd text file when embeddedContext is advertised", async () => {
    const f = makeAttachmentFixture({
      embeddedContext: true,
      reads: { "/x/a.txt": encoder.encode("outside content") },
    });
    await f.chat.start();
    await f.chat.prompt("look", [
      { id: "att-1", name: "a.txt", uri: "file:///x/a.txt", fsPath: "/x/a.txt" },
    ]);
    const frame = f.mock.received.prompt.at(-1)!;
    assert.deepEqual(frame.prompt, [
      { type: "text", text: "look" },
      { type: "resource", resource: { uri: "file:///x/a.txt", text: "outside content" } },
    ]);
  });

  it("embeds an in-cwd file only on the explicit user embed choice", async () => {
    const reads: Reads = { "/ws/a.txt": encoder.encode("chosen") };
    const withChoice = makeAttachmentFixture({ embeddedContext: true, reads });
    await withChoice.chat.start();
    await withChoice.chat.prompt("look", [
      { id: "att-1", name: "a.txt", uri: "file:///ws/a.txt", fsPath: "/ws/a.txt", embed: true },
    ]);
    assert.equal(withChoice.mock.received.prompt.at(-1)!.prompt[1]!.type, "resource");

    const withoutChoice = makeAttachmentFixture({ embeddedContext: true, reads });
    await withoutChoice.chat.start();
    await withoutChoice.chat.prompt("look", [
      { id: "att-1", name: "a.txt", uri: "file:///ws/a.txt", fsPath: "/ws/a.txt" },
    ]);
    assert.equal(withoutChoice.mock.received.prompt.at(-1)!.prompt[1]!.type, "resource_link");
  });

  it("links only (never embeds) without embeddedContext and surfaces the out-of-cwd notice", async () => {
    const f = makeAttachmentFixture({ embeddedContext: false });
    await f.chat.start();
    const notices = await f.chat.prompt("look", [
      { id: "att-1", name: "a.txt", uri: "file:///x/a.txt", fsPath: "/x/a.txt" },
    ]);
    assert.deepEqual(f.mock.received.prompt.at(-1)!.prompt, [
      { type: "text", text: "look" },
      { type: "resource_link", uri: "file:///x/a.txt", name: "a.txt" },
    ]);
    assert.equal(notices!.length, 1);
    assert.equal(notices![0]!.kind, "out-of-cwd");
    assert.match(notices![0]!.text, /agent may not be able to read this path/);
  });

  it("a send-time read failure rejects with AttachmentSendError and sends no frame", async () => {
    const f = makeAttachmentFixture({ embeddedContext: true, reads: {} });
    await f.chat.start();
    const drafts = [
      { id: "att-1", name: "gone.txt", uri: "file:///x/gone.txt", fsPath: "/x/gone.txt" },
    ];
    await assert.rejects(
      f.chat.prompt("look", drafts),
      (error: unknown) =>
        error instanceof AttachmentSendError &&
        error.failures.length === 1 &&
        error.failures[0]!.name === "gone.txt" &&
        /could not be read/.test(error.failures[0]!.reason),
    );
    assert.equal(f.mock.received.sessionNew.length, 0, "no session/new frame for the aborted turn");
    assert.equal(f.mock.received.prompt.length, 0, "no prompt frame for the aborted turn");
    assert.equal(f.states.at(-1)!.turn, "idle", "no turn was started");
  });

  it("image attachments always link with a not-inlined notice (D9-1)", async () => {
    const f = makeAttachmentFixture({ embeddedContext: true, reads: { "/ws/pic.png": encoder.encode("x") } });
    await f.chat.start();
    const notices = await f.chat.prompt("look", [
      { id: "att-1", name: "pic.png", uri: "file:///ws/pic.png", fsPath: "/ws/pic.png", mimeType: "image/png", embed: true },
    ]);
    assert.deepEqual(f.mock.received.prompt.at(-1)!.prompt, [
      { type: "text", text: "look" },
      { type: "resource_link", uri: "file:///ws/pic.png", name: "pic.png" },
    ]);
    assert.equal(notices![0]!.kind, "not-inlined");
  });
});

// 09-04 Task 1 (CHAT-07): two-chat matrix — an attachment-bearing prompt in
// chat A while chat B holds its own session/turn produces zero
// cross-delivery; session-id checks route updates only to the owning chat.
describe("ChatAggregate two-chat attachment matrix (09-04)", () => {
  it("attachment prompts in A while B streams: zero cross-delivery, echoes and frames stay owned", async () => {
    let resolvePrompt!: (v: PromptResponse) => void;
    const pending = new Promise<PromptResponse>((res) => { resolvePrompt = res; });
    // Separate mock agents per chat: the mock routes notifications to its
    // single connected client, so two chats model two real agent processes.
    let resolvePromptB!: (v: PromptResponse) => void;
    const pendingB = new Promise<PromptResponse>((res) => { resolvePromptB = res; });
    const fa = makeFixture(createMockAgent({ prompt: () => pending }));
    const fb = makeFixture(createMockAgent({ prompt: () => pendingB }));
    try {
      await fa.chat.start();
      await fb.chat.start();

      const sendA = fa.chat.prompt("for a", [
        { id: "att-1", name: "a.txt", uri: "file:///x/a.txt", fsPath: "/x/a.txt" },
      ]);
      await settle();
      // B's turn runs (pending prompt) while A's attachment prompt is pending.
      const sendB = fb.chat.prompt("for b");
      await settle();
      // Each agent streams: its owning session's content, plus a wrong-session
      // chunk that the sessionId check must discard.
      fa.mock.emitSessionUpdate("s1", chunk("from a "));
      fa.mock.emitSessionUpdate("wrong-a", chunk("from b "));
      fb.mock.emitSessionUpdate("s1", chunk("from b "));
      fb.mock.emitSessionUpdate("wrong-b", chunk("from a "));
      await settle();
      resolvePrompt({ stopReason: "end_turn" });
      resolvePromptB({ stopReason: "end_turn" });
      await sendA;
      await sendB;

      const aText = JSON.stringify(fa.envelopes);
      const bText = JSON.stringify(fb.envelopes);
      assert.ok(aText.includes("from a "), "A receives its own stream");
      assert.ok(!aText.includes("from b "), "A never receives B's stream");
      assert.ok(bText.includes("from b "), "B receives its own stream");
      assert.ok(!bText.includes("from a "), "B never receives A's stream");
      assert.ok(aText.includes("a.txt"), "A's echo carries its attachment label");
      assert.ok(!bText.includes("a.txt"), "A's attachment echo never lands in B");

      assert.strictEqual(fa.mock.received.sessionNew.length, 1, "one session per chat");
      assert.strictEqual(fb.mock.received.sessionNew.length, 1, "one session per chat");
      const frame = fa.mock.received.prompt.find(
        (p) => Array.isArray(p.prompt) && p.prompt.some((b) => b.type === "resource_link"),
      )!;
      assert.ok(frame, "the attachment frame exists");
      assert.strictEqual((frame.prompt[0] as { text: string }).text, "for a");
      assert.strictEqual((frame.prompt.find((p) => p.type === "resource_link") as { name: string }).name, "a.txt");
    } finally {
      resolvePrompt({ stopReason: "cancelled" });
      resolvePromptB({ stopReason: "cancelled" });
      await fa.chat.dispose();
      await fb.chat.dispose();
    }
  });
});

describe("snapshot boundary (49 D-11)", () => {
  it("a flushed presentation op reaches the snapshot base and never the replayed tail", async () => {
    const { createSnapshotDelivery, createChatViewPresenter } = require("../src/presentation/chatViewPresenter.js") as typeof import("../src/presentation/chatViewPresenter.js");
    type ChatOpMessage = Extract<import("../src/wire/protocol.js").HostMessage, { t: "op" }>;
    // RED-phase shim: the second argument is additive (49 D-11).
    const makeDelivery = createSnapshotDelivery as unknown as <T>(
      deliver: (operation: T) => void,
      revOf?: (operation: T) => number | undefined,
    ) => ReturnType<typeof createSnapshotDelivery<T>>;
    let resolvePrompt!: (response: PromptResponse) => void;
    const mock = createMockAgent({
      prompt: () => new Promise<PromptResponse>((resolve) => { resolvePrompt = resolve; }),
    });
    // Presentation never flushes on its own: only the reducer's own flush
    // (here snapshot()) turns the second chunk's queued presentation into an op.
    const presentation = manualPresentationPorts();
    const f = makeFixture(mock, { presentationPorts: presentation });
    try {
      await f.chat.start();
      const prompting = f.chat.prompt("stream");
      // Let the local user echo land first so both chunks share one agent run.
      await settle();
      // The first chunk opens the run and is emitted; the second only marks
      // the presentation dirty, so its patch is produced by snapshot()'s flush.
      mock.emitSessionUpdate("s1", chunk("hel"));
      await settle();
      mock.emitSessionUpdate("s1", chunk("lo"));
      await settleUntil(() => presentation.isPending());
      assert.ok(presentation.isPending(), "the second chunk is applied with its presentation still queued");

      const delivered: ChatOpMessage[] = [];
      const delivery = makeDelivery<ChatOpMessage>((op) => delivered.push(op), (op) => op.rev);
      delivery.begin();
      const before = f.envelopes.length;
      const snapshot = f.chat.snapshot();
      const flushed = f.envelopes.slice(before);
      assert.ok(flushed.length >= 1, "the snapshot flush emitted at least one op inside snapshot()");
      for (const envelope of flushed) {
        delivery.deliver({ t: "op", chatId: envelope.chatId, rev: envelope.rev, op: envelope.op });
      }
      createChatViewPresenter().postSnapshot(
        delivery,
        () => {},
        () => {},
        "chat-1",
        { rev: snapshot.rev, items: snapshot.items },
        null,
      );

      const agentItems = snapshot.items.filter((item) => (item as { type?: string }).type === "agent") as Array<{ id: string; text: string }>;
      assert.strictEqual(agentItems.length, 1, "the streamed row is in the base exactly once");
      assert.strictEqual(agentItems[0]!.text, "hello");
      assert.ok(flushed.every((envelope) => envelope.rev <= snapshot.rev), "flushed ops are covered by the base rev");
      assert.ok(!delivered.some((op) => op.rev <= snapshot.rev), "the base covers the flushed op — it must not replay");
      assert.ok(!delivered.some((op) => JSON.stringify(op.op).includes(agentItems[0]!.id)), "the flushed item never replays in the tail");

      resolvePrompt({ stopReason: "end_turn" });
      await prompting;
    } finally {
      resolvePrompt({ stopReason: "cancelled" });
      await f.chat.dispose();
    }
  });
});

// 51-01 (QUEUE-01): the drain hands the queued item's acceptance owner to the
// single settlement seam; no other observable changes.
describe("51-01 queue owner", () => {
  it("the queued head reaches settlement with its actionId intact", async () => {
    const responses: Array<(r: PromptResponse) => void> = [];
    const mock = createMockAgent({
      prompt: () => new Promise<PromptResponse>((res) => { responses.push(res); }),
    });
    const f = makeFixture(mock);
    // The seam itself is the assertion point: the drain hands the owner id to
    // onQueuedDeliverySettled (no module-level probe).
    const settledIds: string[] = [];
    f.deps.onQueuedDeliverySettled = (settled) => { settledIds.push(settled.actionId); };
    try {
      await f.chat.start();
      const turn = f.chat.prompt("turn");
      await settle();
      f.chat.enqueuePrompt("owned", undefined, "act-9");
      responses[0]({ stopReason: "end_turn" });
      await turn;
      await settle();
      await settle();
      assert.strictEqual(f.mock.received.prompt.length, 2, "the queued head was delivered");
      responses[1]?.({ stopReason: "end_turn" });
      await settle();
      assert.deepStrictEqual(settledIds, ["act-9"], "settlement received the owner id");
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
      await settleUntil(() => f.chat.state().lastActivityAt === agentAt);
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
      await settleUntil(() => f.chat.sessionTitle() === "Older title");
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
      await settleUntil(() => f.chat.sessionTitle() === "Invalid stamp");
      assert.ok(f.chat.state().lastActivityAt! >= observed, "an unparseable stamp invents nothing");
      await f.chat.dispose();
    });
  });

describe("ChatAggregate health dismissal (52-WR-03)", () => {
  /** An inert watchdog double whose publisher the test drives directly. */
  function inertWatchdog(publish: (health: TurnHealth) => void): TurnWatchdog {
    return {
      configure: () => {},
      turnState: () => {},
      progress: () => {},
      descendantWait: () => {},
      settle: () => {},
      retire: () => {},
      health: () => ({ state: "healthy" }),
      dispose: () => {},
      ...{ onHealthChange: publish },
    } as unknown as TurnWatchdog;
  }

  it("guards no-stall/stale, is idempotent and clears on healthy before publishing", async () => {
    let publish!: (health: TurnHealth) => void;
    const events: string[] = [];
    const f = makeFixture(createMockAgent({ prompt: () => new Promise<PromptResponse>(() => {}) }), {
      createWatchdog: ({ onHealthChange }) => {
        publish = onHealthChange;
        return inertWatchdog(onHealthChange);
      },
      onTurnHealth: (health) => events.push(`health:${health.state}`),
      onHealthDismissal: (dismissed) => events.push(`dismissed:${dismissed}`),
    });
    await f.chat.start();
    void f.chat.prompt("hold").catch(() => {});
    await settleUntil(() => f.chat.state().turn.phase === "running");
    assert.equal(f.chat.dismissHealth(), "no-stall", "a healthy turn has nothing to dismiss");
    assert.equal(f.chat.healthDismissed(), false);

    publish({ state: "possibly-stalled", thresholdSeconds: 1, secondsSinceProgress: 2 });
    const identity = f.chat.state().turnIdentity;
    assert.equal(identity.status, "active");
    if (identity.status !== "active") return;
    assert.equal(
      f.chat.dismissHealth({ generation: identity.generation, turnToken: identity.turnToken + 1 }),
      "stale",
      "a stale captured identity never dismisses a newer turn",
    );
    assert.deepEqual(events, ["health:possibly-stalled"]);

    assert.equal(
      f.chat.dismissHealth({ generation: identity.generation, turnToken: identity.turnToken }),
      "dismissed",
    );
    assert.equal(f.chat.healthDismissed(), true);
    assert.equal(f.chat.dismissHealth(), "dismissed", "a second dismissal is idempotent");
    assert.deepEqual(events, ["health:possibly-stalled", "dismissed:true"]);

    publish({ state: "healthy" });
    assert.equal(f.chat.healthDismissed(), false);
    assert.deepEqual(events, [
      "health:possibly-stalled",
      "dismissed:true",
      "dismissed:false",
      "health:healthy",
    ]);
    await f.chat.dispose();
  });

  it("clears the dismissal when the dismissed turn settles", async () => {
    let publish!: (health: TurnHealth) => void;
    let finish!: (response: PromptResponse) => void;
    const events: string[] = [];
    const f = makeFixture(
      createMockAgent({ prompt: () => new Promise<PromptResponse>((resolve) => { finish = resolve; }) }),
      {
        createWatchdog: ({ onHealthChange }) => {
          publish = onHealthChange;
          return inertWatchdog(onHealthChange);
        },
        onHealthDismissal: (dismissed) => events.push(`dismissed:${dismissed}`),
      },
    );
    await f.chat.start();
    void f.chat.prompt("hold").catch(() => {});
    await settleUntil(() => f.chat.state().turn.phase === "running");
    publish({ state: "possibly-stalled", thresholdSeconds: 1, secondsSinceProgress: 2 });
    assert.equal(f.chat.dismissHealth(), "dismissed");
    assert.equal(f.chat.healthDismissed(), true);

    finish({ stopReason: "end_turn" } as PromptResponse);
    await settleUntil(() => f.chat.state().turn.phase === "idle");
    assert.equal(f.chat.healthDismissed(), false, "settle clears independently of a healthy frame");
    assert.deepEqual(events, ["dismissed:true", "dismissed:false"]);
    await f.chat.dispose();
  });
});
