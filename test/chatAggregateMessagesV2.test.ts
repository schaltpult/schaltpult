// Messages refactor 4A: the real aggregate raises its record, crash and notice
// messages through the host's message port. Real aggregate, real v2 SDK pair
// (test/support/v2Agent.ts) and the v1 mock agent; the port is a recorder, and one
// test puts the real MessageCenter behind it.
import assert from "node:assert/strict";
import type { ChildProcess } from "node:child_process";
import { client as v2Client, type ClientApp as V2ClientApp } from "@agentclientprotocol/sdk/experimental/v2/unstable";
import { RequestError, type PromptResponse } from "@agentclientprotocol/sdk/unstable";
import { createChatAggregate } from "../src/chat/chatAggregate.js";
import type { ChatAggregate, ChatConnection, ChatHooks, OutEnvelope } from "../src/chat/chatTypes.js";
import type { ChatMessagePort } from "../src/messages/chatPort.js";
import { chatMessagePort } from "../src/messages/chatPort.js";
import { createMessageCenter } from "../src/messages/messageCenter.js";
import type { MessageFrame } from "../src/messages/messageCenter.js";
import type { RaiseOptions } from "../src/messages/messageCenter.js";
import type { MessageCode, MessageScope } from "../src/messages/model.js";
import type { InitializeResult } from "../src/connection/initializeTypes.js";
import type { AgentDefinition } from "../src/connection/spawnTypes.js";
import { createV2Peer } from "../src/protocol/v2/peer.js";
import { registerV2ClientHandlers } from "../src/protocol/v2/handlers.js";
import { v2ClientProfile } from "../src/protocol/v2/initialize.js";
import type { AcpPeer } from "../src/protocol/peer.js";
import type { TimelineItem } from "../src/timeline/types.js";
import { isAuthRequired } from "../src/util/errors.js";
import { createMockAgent } from "./mocks/agent.js";
import { connectMockAgent } from "./support/agentFixtures.js";
import { createV2Agent, type V2Agent } from "./support/v2Agent.js";
import { fakeSpawned } from "./support/fakeSpawned.js";
import { settle, until } from "./support/ticks.js";
import { noopLog } from "../src/util/log.js";

type Raised = { code: MessageCode; scope: MessageScope; params?: unknown; opts?: RaiseOptions };

function recorder() {
  const raised: Raised[] = [];
  const cleared: string[] = [];
  const diagnosed: Array<{ outcome: string; detail: string }> = [];
  const port: ChatMessagePort = {
    raise: (code, scope, params, opts) => { raised.push({ code, scope, params, opts }); return undefined; },
    clear: (key) => { cleared.push(key); return true; },
    diagnose: (outcome, detail) => { diagnosed.push({ outcome, detail }); return 40 + diagnosed.length; },
  };
  return { port, raised, cleared, diagnosed };
}

type Fixture = {
  chat: ChatAggregate;
  agent?: V2Agent;
  rec: ReturnType<typeof recorder>;
  spawned: ReturnType<typeof fakeSpawned>;
  envelopes: OutEnvelope[];
};

const REDACT = (text: string): string => text.replace(/SECRET-\w+/g, "[redacted]");

function v2Fixture(options: { port?: ChatMessagePort } = {}): Fixture {
  const rec = recorder();
  const envelopes: OutEnvelope[] = [];
  const spawned = fakeSpawned();
  const agent = createV2Agent();
  const definition: AgentDefinition = { command: "fake", protocol: "v2", displayName: "Claude Code" };
  const chat = createChatAggregate({
    agentDefinition: definition,
    cwd: "/ws",
    chatId: "chat-msg",
    deps: {
      spawnAgent: () => spawned,
      createConnection: (_child: ChildProcess, hooks: ChatHooks): ChatConnection => {
        const app: V2ClientApp = registerV2ClientHandlers(v2Client({ name: "test" }), hooks, { log: noopLog });
        const conn = app.connect(agent.app);
        const peer = createV2Peer(conn, v2ClientProfile("test", "1"), { clientVersion: "1", logLine: () => {} });
        return { peer, close: (error) => conn.close(error) };
      },
      initialize: (peer: AcpPeer): Promise<InitializeResult> => peer.initialize(),
      isAuthIntent: isAuthRequired,
      isAuthRequired,
      log: noopLog,
      redact: REDACT,
      messages: options.port ?? rec.port,
      emit: (envelope: OutEnvelope) => envelopes.push(envelope),
      onStateChange: () => {},
    },
  });
  return { chat, agent, rec, spawned, envelopes };
}

function v1Fixture(mock = createMockAgent()): Fixture & { mock: ReturnType<typeof createMockAgent> } {
  const rec = recorder();
  const envelopes: OutEnvelope[] = [];
  const spawned = fakeSpawned();
  const chat = createChatAggregate({
    agentDefinition: { command: "mock", args: [], displayName: "Claude Code" },
    cwd: "/ws",
    chatId: "chat-msg",
    deps: {
      spawnAgent: () => spawned,
      createConnection: connectMockAgent(mock),
      initialize: (peer: AcpPeer) => peer.initialize(),
      isAuthIntent: isAuthRequired,
      isAuthRequired,
      log: noopLog,
      redact: REDACT,
      messages: rec.port,
      emit: (envelope: OutEnvelope) => envelopes.push(envelope),
      onStateChange: () => {},
    },
  });
  return { chat, rec, spawned, envelopes, mock };
}

const notices = (f: Fixture): Array<TimelineItem & { type: "notice" }> =>
  f.chat.snapshot().items.filter((item): item is TimelineItem & { type: "notice" } => item.type === "notice");
const idle = (f: Fixture): boolean => f.chat.state().turn.phase === "idle";

describe("aggregate messages (4A)", () => {
  describe("an error the agent reported after insertion (v2 stopReason error)", () => {
    it("is a record row with the headline, the redacted agent text as detail, and one bar entry that points at the row", async () => {
      const f = v2Fixture();
      await f.chat.start();
      await f.chat.prompt("error-generic SECRET-abc");
      await until(() => idle(f) && notices(f).length > 0, "the failure row");
      const row = notices(f)[0]!;
      assert.equal(row.text, "Claude Code reported an error.");
      assert.equal(row.subLine, "rate limit exceeded, retry in 20s");
      assert.equal(row.tone, "error");
      assert.equal(row.raised, true, "the host raised the message: the client adapter derives none");
      assert.equal(f.rec.raised.length, 1);
      const raised = f.rec.raised[0]!;
      assert.equal(raised.code, "agent.error");
      assert.deepEqual(raised.scope, { kind: "chat", chatId: "chat-msg" });
      assert.deepEqual(raised.params, { agent: "Claude Code" });
      assert.equal(raised.opts?.detail, "rate limit exceeded, retry in 20s");
      assert.deepEqual(raised.opts?.anchor, { kind: "timeline", rowId: row.id });
      assert.equal(raised.opts?.diagnosticRef, 41, "the full text is kept where Details opens it");
      assert.deepEqual(f.rec.diagnosed, [{ outcome: "agent.error", detail: "rate limit exceeded, retry in 20s" }]);
      assert.match(raised.opts?.key ?? "", /^agent\.error:chat-msg:\d+:/);
    });

    it("keeps an auth-required answer as a row only: the sticky headline is the auth card's (4D)", async () => {
      const f = v2Fixture();
      await f.chat.start();
      await f.chat.prompt("error-after");
      await until(() => idle(f) && notices(f).length > 0, "the failure row");
      const row = notices(f)[0]!;
      assert.equal(row.text, "Claude Code needs you to log in.");
      assert.equal(row.subLine, "the work failed");
      assert.equal(row.raised, undefined);
      assert.deepEqual(f.rec.raised, []);
    });

    it("withdraws the previous turn's record when the next turn starts", async () => {
      const f = v2Fixture();
      await f.chat.start();
      await f.chat.prompt("error-generic");
      await until(() => idle(f) && f.rec.raised.length === 1, "the first record");
      const key = f.rec.raised[0]!.opts!.key!;
      assert.deepEqual(f.rec.cleared, []);
      await f.chat.prompt("echo-after");
      await until(() => idle(f) && f.rec.cleared.length === 1, "the withdrawal");
      assert.deepEqual(f.rec.cleared, [key]);
    });

    it("goes through the real MessageCenter: published as a record, withdrawn with the next turn", async () => {
      const frames: MessageFrame[] = [];
      const center = createMessageCenter({
        now: () => 1000,
        dismissals: { has: () => false, add: () => undefined },
        publish: (frame) => frames.push(frame),
      });
      const f = v2Fixture({ port: chatMessagePort(center) });
      await f.chat.start();
      await f.chat.prompt("error-generic");
      await until(() => idle(f) && frames.length === 1, "the record");
      const first = frames[0]!;
      assert.equal(first.t, "message/set");
      if (first.t !== "message/set") return;
      assert.equal(first.message.lifetime, "record");
      assert.equal(first.message.text, "Claude Code reported an error.");
      assert.equal(first.message.detail, "rate limit exceeded, retry in 20s");
      assert.deepEqual(center.snapshot({}), [], "a record is never in a snapshot");
      await f.chat.prompt("echo-after");
      await until(() => idle(f) && frames.length === 2, "the withdrawal");
      assert.deepEqual(frames[1], { t: "message/clear", key: first.message.key });
    });
  });

  describe("an agent notice update (v2)", () => {
    it("raises a chat-scoped transient per notice, attributed and redacted, and never writes a row", async () => {
      const f = v2Fixture();
      await f.chat.start();
      await f.chat.prompt("notice-update");
      await until(() => idle(f) && f.rec.raised.length === 2, "both notices");
      assert.deepEqual(notices(f), [], "no timeline row for a notice");
      const [warning, mystery] = f.rec.raised;
      assert.equal(warning!.code, "agent.notice");
      assert.deepEqual(warning!.scope, { kind: "chat", chatId: "chat-msg" });
      assert.deepEqual(warning!.params, { agent: "Claude Code", title: "MCP server unavailable" });
      assert.equal(warning!.opts?.severity, "warning");
      assert.equal(warning!.opts?.detail, "Continuing without it.");
      assert.equal(warning!.opts?.needsAction, undefined, "a notice never asks the user to act");
      assert.equal(mystery!.opts?.severity, "info", "an unknown severity is info");
      assert.equal(mystery!.opts?.detail, undefined);
      assert.notEqual(warning!.opts?.key, mystery!.opts?.key, "keyed by the hash of the title");
      assert.match(warning!.opts?.key ?? "", /^agent\.notice:chat-msg:/);
    });
  });

  describe("a subagent whose turn failed (v2 child stopReason error)", () => {
    it("is a record in the child's transcript and a bar entry scoped to the child; the parent is untouched", async () => {
      const f = v2Fixture();
      await f.chat.start();
      await f.chat.prompt("subagents-error");
      await until(() => idle(f) && f.rec.raised.length === 1, "the child's record");
      const node = f.chat.childNodes()[0]!;
      const childRows = node.snapshot().items.filter((item) => item.type === "notice");
      assert.equal(childRows.length, 1);
      assert.equal((childRows[0] as { text: string }).text, "Claude Code reported an error.");
      assert.equal((childRows[0] as { subLine?: string }).subLine, "child exploded");
      assert.deepEqual(notices(f), [], "the parent's transcript has no failure row");
      const raised = f.rec.raised[0]!;
      assert.equal(raised.code, "agent.error");
      assert.deepEqual(raised.scope, { kind: "chat", chatId: "chat-msg", childId: node.childId });
      assert.deepEqual(raised.opts?.anchor, { kind: "timeline", rowId: (childRows[0] as { id: string }).id });
    });
  });

  describe("stop reasons (v1)", () => {
    it("a known reason keeps its sentence and gets a record; an unknown one says so", async () => {
      let call = 0;
      const reasons = ["refusal", "max_tokens", "quota_exhausted"];
      // quota_exhausted is deliberately outside the SDK StopReason union (the unknown-reason path).
      const f = v1Fixture(createMockAgent({ prompt: () => ({ stopReason: reasons[call++] as PromptResponse["stopReason"] }) }));
      await f.chat.start();
      for (const reason of reasons) {
        await f.chat.prompt(`go ${reason}`);
        await settle();
      }
      assert.deepEqual(notices(f).map((row) => row.text), [
        "Turn ended: the agent declined this request.",
        "Turn ended: token limit reached.",
        "Turn ended (reason: quota_exhausted)",
      ]);
      assert.deepEqual(notices(f).map((row) => row.tone), ["error", "warning", "warning"]);
      assert.deepEqual(f.rec.raised.map((raised) => raised.code), ["stop.refusal", "stop.max-tokens", "stop.unknown"]);
      assert.deepEqual(f.rec.raised[2]!.params, { reason: "quota_exhausted" });
      assert.deepEqual(f.rec.raised[0]!.opts?.anchor, { kind: "timeline", rowId: notices(f)[0]!.id });
    });

    it("end_turn and cancelled earn no stop record", async () => {
      const f = v1Fixture(createMockAgent({ prompt: () => ({ stopReason: "end_turn" }) }));
      await f.chat.start();
      await f.chat.prompt("hello");
      await settle();
      assert.deepEqual(notices(f), []);
      assert.deepEqual(f.rec.raised, []);
    });
  });

  describe("a failed prompt (v1)", () => {
    it("an agent answer is classified: headline, redacted detail, uncertain delivery", async () => {
      const f = v1Fixture(createMockAgent({ prompt: () => { throw new RequestError(-32603, "upstream said SECRET-xyz"); } }));
      await f.chat.start();
      let thrown: unknown;
      await f.chat.prompt("go").catch((error: unknown) => { thrown = error; });
      assert.ok(thrown instanceof RequestError);
      f.chat.reportPromptFailure!(thrown, "unused");
      const row = notices(f).at(-1)!;
      assert.equal(row.text, "Claude Code reported an error. It is not known whether the message was sent.");
      assert.equal(row.subLine, "upstream said [redacted]");
      assert.equal(f.rec.raised.at(-1)!.code, "prompt.uncertain");
      assert.equal(f.rec.raised.at(-1)!.opts?.detail, "upstream said [redacted]");
    });

    it("our own failure keeps `prompt failed: ...` and still gets its entry", async () => {
      const f = v1Fixture();
      await f.chat.start();
      f.chat.reportPromptFailure!(new Error("boom"), "boom");
      assert.equal(notices(f).at(-1)!.text, "prompt failed: boom");
      assert.equal(notices(f).at(-1)!.subLine, undefined);
      assert.equal(f.rec.raised.at(-1)!.code, "prompt.failed");
      assert.deepEqual(f.rec.raised.at(-1)!.params, { detail: "boom" });
    });

    it("a queued item the agent rejected is a classified record too", async () => {
      let call = 0;
      const responses: Array<(r: PromptResponse) => void> = [];
      const f = v1Fixture(createMockAgent({
        prompt: () => {
          call += 1;
          if (call === 1) return new Promise<PromptResponse>((resolve) => { responses.push(resolve); });
          throw new RequestError(-32602, "agent exploded");
        },
      }));
      await f.chat.start();
      const first = f.chat.prompt("turn");
      await settle();
      f.chat.enqueuePrompt({ text: "will-fail" });
      responses[0]!({ stopReason: "end_turn" });
      await first;
      await until(() => f.rec.raised.length === 1, "the queued failure");
      assert.equal(f.rec.raised[0]!.code, "agent.rejected-request");
      assert.equal(f.rec.raised[0]!.opts?.detail, "agent exploded");
      assert.equal(notices(f).at(-1)!.raised, true);
    });
  });

  describe("a crash (v1)", () => {
    it("keeps the crash row and raises one sticky recovery message with the redacted stderr tail, withdrawn on reconnect", async () => {
      const f = v1Fixture();
      await f.chat.start();
      f.spawned.emitCrash({ code: 1, signal: null, stderr: "died with SECRET-key" });
      await until(() => f.chat.state().lifecycle.phase === "crashed", "the crash");
      const crashRow = f.chat.snapshot().items.find((item) => item.type === "crash") as { id: string; text: string; raised?: true };
      assert.equal(crashRow.text, "died with [redacted]");
      assert.equal(crashRow.raised, true);
      assert.equal(f.rec.raised.length, 1);
      const sticky = f.rec.raised[0]!;
      assert.equal(sticky.code, "agent.crashed");
      assert.deepEqual(sticky.scope, { kind: "chat", chatId: "chat-msg" });
      assert.equal(sticky.opts?.key, "agent.crashed:chat-msg");
      assert.equal(sticky.opts?.detail, "died with [redacted]");
      assert.deepEqual(sticky.opts?.anchor, { kind: "timeline", rowId: crashRow.id });
      assert.deepEqual(f.rec.cleared, []);
      await f.chat.reconnect();
      await until(() => f.chat.state().lifecycle.phase === "ready", "the reconnect");
      assert.deepEqual(f.rec.cleared, ["agent.crashed:chat-msg"]);
    });
  });

  describe("without a message port (a hand-built host)", () => {
    it("writes its rows exactly as before and marks none as raised", async () => {
      const spawned = fakeSpawned();
      const chat = createChatAggregate({
        agentDefinition: { command: "mock", args: [] },
        cwd: "/ws",
        chatId: "chat-bare",
        deps: {
          spawnAgent: () => spawned,
          createConnection: connectMockAgent(createMockAgent({ prompt: () => ({ stopReason: "refusal" }) })),
          initialize: (peer: AcpPeer) => peer.initialize(),
          isAuthIntent: isAuthRequired,
          isAuthRequired,
          log: noopLog,
          emit: () => {},
          onStateChange: () => {},
        },
      });
      await chat.start();
      await chat.prompt("go");
      await settle();
      const row = chat.snapshot().items.find((item) => item.type === "notice") as { text: string; tone?: string; raised?: true };
      assert.equal(row.text, "Turn ended: the agent declined this request.");
      assert.equal(row.tone, "error");
      assert.equal(row.raised, undefined);
    });
  });
});
