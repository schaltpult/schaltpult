// Debug-level chat lifecycle logging (v1): the start sequence, prompt sent, turn
// ended (once per turn, also for cancel and failure) and close, all under the
// `[chat=<id> generation=<n>]` prefix, with an injected clock and never any
// message content.
import assert from "node:assert/strict";
import { RequestError } from "@agentclientprotocol/sdk/unstable";
import { createChatAggregate } from "../src/chat/chatAggregate.js";
import { createTurnLog } from "../src/chat/chatDebug.js";
import type { OutEnvelope } from "../src/chat/chatTypes.js";
import type { AcpPeer } from "../src/protocol/peer.js";
import { isAuthRequired } from "../src/util/errors.js";
import { createMockAgent } from "./mocks/agent.js";
import { connectMockAgent } from "./support/agentFixtures.js";
import { fakeSpawned } from "./support/fakeSpawned.js";
import { createRecordingLog } from "./support/recordingLog.js";
import { settle } from "./support/ticks.js";

const FAIL_REASON = "agent could not start";
const SECRET_TEXT = "DISTINCTIVE-PROMPT-TEXT-42";

function fixture(mock = createMockAgent(), spawned = fakeSpawned(), spawnAgent: () => typeof spawned = () => spawned) {
  const rec = createRecordingLog();
  let clock = 1000;
  const chat = createChatAggregate({
    agentDefinition: { command: "mock", args: [] },
    cwd: "/ws",
    chatId: "chat-d",
    deps: {
      spawnAgent,
      createConnection: connectMockAgent(mock),
      initialize: (peer: AcpPeer) => peer.initialize(),
      isAuthIntent: isAuthRequired,
      isAuthRequired,
      log: rec.log,
      now: () => (clock += 5),
      emit: (_envelope: OutEnvelope) => {},
      onStateChange: () => {},
    },
  });
  // The trace is read at every level: the few lines above debug are part of it.
  const debug = (): string[] => rec.lines();
  return { chat, rec, debug, spawned };
}

/** Asserts the patterns appear in this order (other lines may interleave). */
function assertSequence(lines: string[], patterns: RegExp[]): void {
  let at = 0;
  for (const pattern of patterns) {
    const found = lines.findIndex((line, index) => index >= at && pattern.test(line));
    assert.ok(found >= 0, `missing ${pattern} after index ${at} in:\n${lines.join("\n")}`);
    at = found + 1;
  }
}

const levelOf = (rec: { entries: { level: string; line: string }[] }, pattern: RegExp): string[] =>
  rec.entries.filter((entry) => pattern.test(entry.line)).map((entry) => entry.level);

const turnEnded = (lines: string[]): string[] => lines.filter((line) => line.includes("turn ended"));

describe("chat debug lifecycle logging (v1)", () => {
  it("logs start, prompt sent, turn ended and close in order, prefixed per chat", async () => {
    const f = fixture();
    await f.chat.start();
    await f.chat.prompt(SECRET_TEXT);
    await f.chat.close();
    await settle();
    const lines = f.debug();
    assertSequence(lines, [
      /^\[chat=chat-d generation=1\] chatAggregate: chat opened \(new chat\)/,
      /agent process spawned \(protocol=v1, mechanism=posix, pid=\S+\) in \/ws/,
      /initialize started \(protocol=v1\)/,
      /agent ready \(.+, ACP v1\) in \d+ms/,
      /initialize negotiated \(fellBackFromV2=false, authMethods=\d+\)/,
      /recognised agent capabilities: /,
      /lifecycle \S+ -> ready/,
      /waiting for the first prompt/,
      /prompt submitted \(attachments=0, delivery=direct\)/,
      /session options applied \(source=/,
      /prompt sent \(blocks=1 types=text:1, delivery=direct, held=false, protocol=v1\)/,
      /turn ended \(outcome=end_turn, event=promptResponse\) after \d+ms/,
      /chat closing \(reason=/,
      /generation retiring \(reason=/,
      /generation retired \(reason=.*\) in \d+ms/,
      /chat closed \(reason=.*sessionCloseSent=(true|false)\)/,
    ]);
    assert.equal(turnEnded(lines).length, 1);
    for (const line of f.rec.lines()) assert.ok(!line.includes(SECRET_TEXT), `prompt text leaked: ${line}`);
  });

  it("a cancelled prompt ends its turn once with outcome=cancelled", async () => {
    const f = fixture(createMockAgent({ prompt: async () => { throw new RequestError(-32800, "cancelled"); } }));
    await f.chat.start();
    await f.chat.prompt(SECRET_TEXT);
    await settle();
    const ended = turnEnded(f.debug());
    assert.equal(ended.length, 1, ended.join("\n"));
    assert.match(ended[0]!, /outcome=cancelled/);
    for (const line of f.rec.lines()) assert.ok(!line.includes(SECRET_TEXT));
  });

  it("a failed prompt ends its turn once with outcome=failed", async () => {
    const f = fixture(createMockAgent({ prompt: async () => { throw new RequestError(-32602, "refused"); } }));
    await f.chat.start();
    await assert.rejects(f.chat.prompt(SECRET_TEXT));
    await settle();
    const ended = turnEnded(f.debug());
    assert.equal(ended.length, 1, ended.join("\n"));
    assert.match(ended[0]!, /outcome=failed/);
    for (const line of f.rec.lines()) assert.ok(!line.includes(SECRET_TEXT));
  });

  it("a queued prompt logs queued, dequeued and delivery=queued", async () => {
    const f = fixture();
    await f.chat.start();
    f.chat.enqueuePrompt(SECRET_TEXT);
    for (let i = 0; i < 10; i += 1) await settle();
    assertSequence(f.debug(), [
      /prompt queued \(depth=1, chat=ready, turn=idle\)/,
      /prompt dequeued for delivery \(remaining=0\)/,
      /prompt sent \(blocks=1 types=text:1, delivery=queued/,
      /turn ended \(outcome=end_turn/,
    ]);
    for (const line of f.rec.lines()) assert.ok(!line.includes(SECRET_TEXT));
  });

  it("a prompt refused before the wire logs the reason and no prompt sent line", async () => {
    const f = fixture();
    await assert.rejects(f.chat.prompt(SECRET_TEXT));
    await settle();
    const lines = f.debug();
    assertSequence(lines, [/prompt submitted/, /prompt not sent \(reason=chat-disposed-or-not-started\)/]);
    assert.equal(lines.some((line) => line.includes("prompt sent")), false);
    for (const line of f.rec.lines()) assert.ok(!line.includes(SECRET_TEXT));
  });
});

describe("chat log levels", () => {
  it("a normal chat yields only three info lines: agent ready, session ready, chat closed", async () => {
    const f = fixture();
    await f.chat.start();
    await f.chat.prompt(SECRET_TEXT);
    await f.chat.close();
    await settle();
    const info = f.rec.lines("info");
    assert.equal(info.length, 3, info.join("\n"));
    assert.match(info[0]!, /^\[chat=chat-d generation=1\] chatAggregate: agent ready \(\S.*, ACP v1\) in \d+ms$/);
    assert.match(info[1]!, /^\[chat=chat-d generation=1\] chatAggregate: session ready \(mode=new, sessionId=\S+\) in \d+ms$/);
    assert.match(info[2]!, /^\[chat=chat-d generation=1\] chatAggregate: chat closed \(reason=\S+, sessionCloseSent=(true|false)\) in \d+ms$/);
    assert.deepEqual(f.rec.lines("warn").concat(f.rec.lines("error")), []);
    for (const line of f.rec.lines()) assert.ok(!line.includes(SECRET_TEXT));
  });

  it("agent ready shows the agent's name and version on one bounded line", async () => {
    const f = fixture(createMockAgent({
      initialize: { protocolVersion: 1, agentInfo: { name: `odd\nname${"x".repeat(200)}`, version: "2.0" }, agentCapabilities: {}, authMethods: [] } as never,
    }));
    await f.chat.start();
    const [line] = f.rec.lines("info").filter((l) => l.includes("agent ready"));
    assert.ok(line !== undefined && !line.includes("\n"));
    assert.match(line, /agent ready \(odd\\nname(x{1,80}) 2\.0, ACP v1\)/);
    assert.ok(line.length < 200, line);
  });

  it("a failed turn is a warn, a cancelled turn stays debug", async () => {
    const failed = fixture(createMockAgent({ prompt: async () => { throw new RequestError(-32602, "refused"); } }));
    await failed.chat.start();
    await assert.rejects(failed.chat.prompt(SECRET_TEXT));
    await settle();
    assert.deepEqual(levelOf(failed.rec, /turn ended \(outcome=failed/), ["warn"]);
    const cancelled = fixture(createMockAgent({ prompt: async () => { throw new RequestError(-32800, "cancelled"); } }));
    await cancelled.chat.start();
    await cancelled.chat.prompt(SECRET_TEXT);
    await settle();
    assert.deepEqual(levelOf(cancelled.rec, /turn ended \(outcome=cancelled/), ["debug"]);
    assert.deepEqual(cancelled.rec.lines("warn").concat(cancelled.rec.lines("error")), []);
  });

  it("a failed start stays debug here (chatService logs it once at error), a failed reopen is one error line", async () => {
    const started = fixture(createMockAgent({ initializeFn: () => { throw new RequestError(-32603, FAIL_REASON); } }));
    await assert.rejects(started.chat.start());
    await settle();
    assert.deepEqual(levelOf(started.rec, /establishment failed/), ["debug"]);
    assert.ok(!started.rec.lines().some((line) => line.includes(FAIL_REASON)), "the debug variant keeps the class name only");
    const f = fixture(createMockAgent({ initializeFn: () => { throw new RequestError(-32603, FAIL_REASON); } }));
    await assert.rejects(f.chat.resumeExisting("s1"));
    await settle();
    assert.deepEqual(levelOf(f.rec, /establishment failed/), ["error"]);
    assert.equal(f.rec.lines("error").length, 1, f.rec.lines("error").join("\n"));
    const [reason] = f.rec.lines("error");
    assert.match(reason!, new RegExp(`\\(RequestError\\) after \\d+ms: .*${FAIL_REASON}`), "the error line carries the reason");
    assert.ok(reason!.length < 600);
    assert.ok(!f.rec.lines().some((line) => line.includes(SECRET_TEXT)), "no prompt text in any line");
  });

  it("an agent crash is one error line with the exit status and no stderr text", async () => {
    const f = fixture();
    await f.chat.start();
    await f.chat.prompt(SECRET_TEXT);
    f.spawned.emitCrash({ code: 3, signal: null, stderr: `boom ${SECRET_TEXT}` });
    await settle();
    const errors = f.rec.lines("error");
    assert.equal(errors.length, 1, errors.join("\n"));
    assert.match(errors[0]!, /^\[chat=chat-d generation=1\] chatAggregate: agent crashed \(code=3, signal=none\)$/);
    assert.deepEqual(f.rec.lines("warn"), []);
    for (const line of f.rec.lines("error").concat(f.rec.lines("warn"), f.rec.lines("info"))) assert.ok(!line.includes(SECRET_TEXT));
  });
});

describe("chat log levels: existing-session establishment", () => {
  const loadCaps = {
    protocolVersion: 1 as const,
    agentCapabilities: { loadSession: true },
    agentInfo: { name: "mock", version: "0" },
    authMethods: [],
  };

  it("a spawn failure on reopen is exactly one error line with the reason", async () => {
    const f = fixture(createMockAgent(), fakeSpawned(), () => { throw new Error("spawn denied"); });
    await assert.rejects(f.chat.resumeExisting("s1"), /spawn denied/);
    await settle();
    const errors = f.rec.lines("error");
    assert.equal(errors.length, 1, errors.join("\n"));
    assert.match(errors[0]!, /spawn denied/);
  });

  it("a session/load RPC failure on reopen is exactly one error line with the reason", async () => {
    const f = fixture(createMockAgent({
      initialize: loadCaps,
      loadSession: () => { throw new RequestError(-32001, "load exploded"); },
    }));
    await assert.rejects(f.chat.loadExisting("s1"), /load exploded/);
    await settle();
    const errors = f.rec.lines("error");
    assert.equal(errors.length, 1, errors.join("\n"));
    assert.match(errors[0]!, /session\/load failed.*load exploded/);
  });

  it("an auth-required reopen logs no error line", async () => {
    const f = fixture(createMockAgent({
      initialize: loadCaps,
      auth: {
        methods: [{ id: "agent-login", name: "Agent login" }],
        gated: ["session/load"],
        gateClearsOn: "authenticate",
      },
    }));
    await assert.rejects(f.chat.loadExisting("s1"), isAuthRequired);
    await settle();
    assert.deepEqual(f.rec.lines("error"), []);
    assert.ok(f.rec.lines("debug").some((line) => /session\/load failed/.test(line)), "the failure stays at debug");
  });

  it("a reopen capability refusal is exactly one error line with the reason", async () => {
    const f = fixture(createMockAgent());
    await assert.rejects(f.chat.loadExisting("s1"));
    await settle();
    const errors = f.rec.lines("error");
    assert.equal(errors.length, 1, errors.join("\n"));
    assert.match(errors[0]!, /session\/load is not advertised by this connection/);
  });

  it("retryEstablishment before start and without retained intent each log one error line", async () => {
    const before = fixture();
    await assert.rejects(before.chat.retryEstablishment(), /chat disposed or not started/);
    let errors = before.rec.lines("error");
    assert.equal(errors.length, 1, errors.join("\n"));
    assert.match(errors[0]!, /chat disposed or not started/);

    const noIntent = fixture();
    await noIntent.chat.start();
    noIntent.rec.clear();
    await assert.rejects(noIntent.chat.retryEstablishment(), /no retained establishment intent to retry/);
    errors = noIntent.rec.lines("error");
    assert.equal(errors.length, 1, errors.join("\n"));
    assert.match(errors[0]!, /no retained establishment intent to retry/);
  });
});

describe("chat debug turn trace", () => {
  const ident = { chatId: "c", generation: 1 };
  function trace() {
    const rec = createRecordingLog();
    let clock = 0;
    const turn = createTurnLog({ log: rec.log, now: () => clock });
    return { turn, lines: () => rec.lines().map((line) => line.replace(/^.*chatAggregate: /, "")), at: (ms: number) => { clock = ms; } };
  }
  const tool = (over: Record<string, unknown>) => ({ sessionUpdate: "tool_call_update", toolCallId: "t1", title: "SECRET-TITLE", rawInput: "SECRET-INPUT", ...over });

  it("logs the first response once, each tool call once, and the totals on turn ended", () => {
    const t = trace();
    t.turn.start();
    t.turn.observe(ident, "s", false, { sessionUpdate: "user_message_chunk", content: {} });
    t.at(30);
    t.turn.observe(ident, "s", false, { sessionUpdate: "agent_message_chunk", content: {} });
    t.turn.observe(ident, "s", false, { sessionUpdate: "agent_message_chunk", content: {} });
    t.turn.observe(ident, "s", false, tool({ sessionUpdate: "tool_call", kind: "read", status: "pending" }));
    t.turn.observe(ident, "s", false, tool({ status: "in_progress" }));
    t.at(50);
    t.turn.observe(ident, "s", false, tool({ status: "completed" }));
    t.turn.observe(ident, "s", false, tool({ status: "completed" }));
    t.turn.observe(ident, "child", true, tool({ kind: "SECRET kind text" }));
    t.at(60);
    t.turn.end(ident, "end_turn");
    assert.deepEqual(t.lines(), [
      "first response after 30ms (type=message, subagent=false)",
      "tool call started (toolCallId=t1, kind=read, subagent=false)",
      "tool call ended (toolCallId=t1, kind=read, status=completed) after 20ms",
      "tool call started (toolCallId=t1, kind=other, subagent=true)",
      "turn ended (outcome=end_turn) after 60ms (updates=8, toolCalls=2, unfinishedToolCalls=1)",
    ]);
  });

  it("ignores replayed tool calls outside a turn but ends one that outlives its turn", () => {
    const t = trace();
    t.turn.observe(ident, "s", false, tool({ toolCallId: "old", status: "completed" }));
    t.turn.start();
    t.turn.observe(ident, "s", false, tool({ kind: "execute" }));
    t.turn.end(ident, "end_turn");
    t.at(90);
    t.turn.observe(ident, "s", false, tool({ status: "failed" }));
    assert.deepEqual(t.lines().slice(-1), ["tool call ended (toolCallId=t1, kind=execute, status=failed) after 90ms"]);
    assert.equal(t.lines().some((line) => line.includes("old")), false);
  });
});
