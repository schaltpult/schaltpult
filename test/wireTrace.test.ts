// The debug wire trace: one content-free line per protocol message, with streams summarised.
import assert from "node:assert/strict";
import { createLevelledLog } from "../src/util/log.js";
import { createLogChannels } from "../src/util/logging.js";
import { createWireTrace } from "../src/util/wireTrace.js";
import { createTrafficStore } from "../src/server/traffic.js";
import { describeUiCommand, logRefusedCommand } from "../src/wire/intentTrace.js";
import { createRecordingLog } from "./support/recordingLog.js";

const OUT = "client->agent" as const;
const IN = "agent->client" as const;
const SECRET = "DISTINCTIVE-CONTENT";

function trace() {
  const rec = createRecordingLog();
  let clock = 0;
  const tap = createWireTrace(rec.log, "[c]", () => clock);
  return {
    out: (message: object) => tap(OUT, JSON.stringify(message)),
    in: (message: object) => tap(IN, JSON.stringify(message)),
    raw: (text: string) => tap(IN, text),
    at: (ms: number) => { clock = ms; },
    lines: () => rec.lines("debug").map((line) => line.replace("[c] wire ", "").replace(/\d+(\.\d+k)? chars/, "N")),
    all: () => rec.lines().join("\n"),
  };
}

describe("wire trace", () => {
  it("pairs answers with requests in both directions and reports duration and outcome", () => {
    const t = trace();
    t.out({ jsonrpc: "2.0", id: 1, method: "session/prompt", params: { sessionId: "s1", prompt: [{ type: "text", text: SECRET }] } });
    t.in({ jsonrpc: "2.0", id: 1, method: "session/request_permission", params: { sessionId: "s1", title: SECRET } });
    t.at(40);
    t.out({ jsonrpc: "2.0", id: 1, result: { outcome: { optionId: SECRET } } });
    t.at(90);
    t.in({ jsonrpc: "2.0", id: 1, result: { stopReason: "end_turn" } });
    t.out({ jsonrpc: "2.0", id: 2, method: "session/new", params: { cwd: SECRET } });
    t.in({ jsonrpc: "2.0", id: 2, error: { code: -32603, message: SECRET } });
    t.out({ jsonrpc: "2.0", method: "session/cancel", params: { sessionId: "s1" } });
    assert.deepEqual(t.lines(), [
      "-> session/prompt #1 (request, sessionId=s1, N)",
      "<- session/request_permission #1 (request, sessionId=s1, N)",
      "-> session/request_permission #1 answered after 40ms (ok, N)",
      "<- session/prompt #1 answered after 90ms (ok, stopReason=end_turn, N)",
      "-> session/new #2 (request, N)",
      "<- session/new #2 answered after 0ms (error code=-32603, N)",
      "-> session/cancel (notification, sessionId=s1, N)",
    ]);
    assert.ok(!t.all().includes(SECRET));
  });

  it("lists what client and agent advertise, for v1 and v2, without values that may be secret", () => {
    const t = trace();
    t.out({ id: 0, method: "initialize", params: { protocolVersion: 1, clientInfo: { name: "client", version: "1.0" }, clientCapabilities: { auth: { terminal: true }, elicitation: { form: {}, url: {} }, fs: { readTextFile: false } } } });
    t.in({ id: 0, result: {
      protocolVersion: 1,
      agentInfo: { name: "agent", version: "2.0" },
      agentCapabilities: { loadSession: true, promptCapabilities: { image: true }, gone: null, _meta: { [SECRET + " x"]: SECRET + " x" } },
      authMethods: [{ id: "login", name: SECRET, type: "terminal", env: { KEY: SECRET } }, { id: "key" }],
    } });
    t.out({ id: 1, method: "initialize", params: { protocolVersion: 2, info: { name: "client", version: "1.0" }, capabilities: {} } });
    t.in({ id: 1, result: { protocolVersion: 2, info: { name: "agent", version: "2.0" }, capabilities: { session: { prompt: { image: {} } } } } });
    assert.deepEqual(t.lines().filter((line) => line.includes("advertises")), [
      "-> client advertises capabilities: auth.terminal, elicitation.form, elicitation.url, fs.readTextFile=false; name: client 1.0",
      "<- agent advertises capabilities: loadSession, promptCapabilities.image, _meta.(unprintable)=(unprintable); name: agent 2.0; auth methods: login:terminal, key:agent",
      "-> client advertises capabilities: none; name: client 1.0",
      "<- agent advertises capabilities: session.prompt.image; name: agent 2.0",
    ]);
    assert.ok(!t.all().includes(SECRET));
  });

  it("logs the first streamed chunk at once and the rest of the run as one line", () => {
    const t = trace();
    const chunk = (sessionId = "s1") => t.in({ method: "session/update", params: { sessionId, update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: SECRET } } } });
    chunk();
    assert.equal(t.lines().length, 1, "the first chunk is visible while the stream is still running");
    t.at(10); chunk(); t.at(20); chunk();
    chunk("child");
    t.in({ method: "session/update", params: { sessionId: "s1", update: { sessionUpdate: "tool_call", toolCallId: "t1", title: SECRET, kind: "read", status: "pending", rawInput: { path: SECRET } } } });
    assert.deepEqual(t.lines(), [
      "<- session/update agent_message_chunk (N)",
      "<- session/update agent_message_chunk: 2 more in 20ms (N)",
      "<- session/update agent_message_chunk session=child (N)",
      "<- session/update tool_call (toolCallId=t1, kind=read, status=pending, N)",
    ]);
    assert.ok(!t.all().includes(SECRET));
  });

  it("never throws on hostile frames and never echoes them", () => {
    const t = trace();
    for (const raw of [SECRET, "[]", "null", "{}", `{"method":"${SECRET} with spaces","id":{"a":1}}`, `{"id":9,"result":null}`]) t.raw(raw);
    t.raw(`"${"x".repeat(2 * 1024 * 1024)}"`);
    assert.equal(t.lines().length, 7);
    assert.ok(!t.all().includes(SECRET));
  });

  it("does no work while debug is filtered out, and needs no traffic permission when it is not", () => {
    const channelLines: string[] = [];
    const channels = createLogChannels({ createChannel: (name) => ({ appendLine: (line) => channelLines.push(`${name}|${line}`) }), logTraffic: false, logLevel: "info" });
    const tap = channels.bindTraffic({ chatId: "c1", generation: 1 });
    const frame = JSON.stringify({ id: 0, method: "initialize", params: {} });
    tap(OUT, frame);
    assert.deepEqual(channelLines, []);
    channels.log.setLevel("debug");
    tap(OUT, frame);
    assert.equal(channelLines.length, 2);
    assert.match(channelLines[0]!, /^Schaltpult\|.*\[debug\] \[chat=c1 generation=1\] wire -> initialize #0/);

    const serverLines: string[] = [];
    const log = createLevelledLog({ write: (line) => serverLines.push(line), level: "debug", now: () => new Date(0) });
    const store = createTrafficStore({ log });
    store.tapFor("p", { kind: "chat", chatId: "c2", generation: 3 })(OUT, frame);
    assert.match(serverLines[0]!, /\[chat=c2 generation=3\] wire -> initialize #0/);
    assert.deepEqual(store.read("p")?.lines, [], "capture stays off");
  });
});

describe("UI command trace", () => {
  it("names the command and identities, never its text, and skips continuous commands", () => {
    assert.equal(
      describeUiCommand({ command: "chat/send", chatId: "c1", text: SECRET, attachmentIds: ["a"], path: SECRET }),
      `ui: chat/send (chatId=c1, textChars=${SECRET.length}, attachmentIds=1)`,
    );
    assert.equal(describeUiCommand({ command: "agents/refresh", agentName: "My agent" }), 'ui: agents/refresh (agentName="My agent")');
    assert.equal(describeUiCommand({ command: "welcome/click", name: "claude", cwdDir: SECRET }), 'ui: welcome/click (agentName="claude")');
    for (const command of ["chat/draft", "chat/anchor", "receipt/ack", "ui/composer-height"]) {
      assert.equal(describeUiCommand({ command, chatId: "c1" }), undefined);
    }
  });

  it("names a refused command, at debug only when its chat just closed", () => {
    const rec = createRecordingLog();
    const refuse = (raw: unknown, reason: string) => logRefusedCommand(rec.log, "host: refused", raw, reason, (id) => id === "gone");
    refuse({ command: "chat/draft", chatId: "gone", text: SECRET }, "chatId is not an open chat");
    refuse({ command: "chat/draft", chatId: "other" }, "chatId is not an open chat");
    refuse({ command: "chat/draft", chatId: "gone" }, "malformed text");
    refuse(null, "not an object");
    assert.deepEqual(rec.entries, [
      { level: "debug", line: `host: refused (chatId is not an open chat): chat/draft (chatId=gone, textChars=${SECRET.length}), the chat just closed` },
      { level: "warn", line: "host: refused (chatId is not an open chat): chat/draft (chatId=other)" },
      { level: "warn", line: "host: refused (malformed text): chat/draft (chatId=gone)" },
      { level: "warn", line: "host: refused (not an object): (unprintable)" },
    ]);
  });
});
