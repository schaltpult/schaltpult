// Code-review log-level and redaction findings: retired-generation text is redacted
// with the secrets of the process that produced it, a failed prompt logs error once
// (a cancellation at debug), an unadvertised optional session/close is debug, an
// ignored legacy mode update is debug when configOptions are authoritative, and a
// failing own hook on a valid v2 update is error.
import assert from "node:assert/strict";
import { RequestError } from "@agentclientprotocol/sdk/unstable";
import { createChatAggregate } from "../src/chat/chatAggregate.js";
import type { OutEnvelope } from "../src/chat/chatTypes.js";
import type { AcpPeer } from "../src/protocol/peer.js";
import { ignoredModeUpdateLevel } from "../src/subagents/diagnostic.js";
import { isAuthRequired } from "../src/util/errors.js";
import { secretRedactor } from "../src/util/secretRedactor.js";
import { createMockAgent } from "./mocks/agent.js";
import { connectMockAgent } from "./support/agentFixtures.js";
import { fakeSpawned } from "./support/fakeSpawned.js";
import { createRecordingLog } from "./support/recordingLog.js";
import { settle } from "./support/ticks.js";

const SECRET = "SECRET-TOKEN-A";

function v1Chat(mock = createMockAgent(), extra: Record<string, unknown> = {}) {
  const rec = createRecordingLog();
  const spawned = fakeSpawned();
  const chat = createChatAggregate({
    agentDefinition: { command: "mock", args: [] },
    cwd: "/ws",
    chatId: "chat-1",
    deps: {
      spawnAgent: () => spawned,
      createConnection: connectMockAgent(mock),
      initialize: (peer: AcpPeer) => peer.initialize(),
      isAuthIntent: isAuthRequired,
      isAuthRequired,
      log: rec.log,
      emit: (_envelope: OutEnvelope) => {},
      onStateChange: () => {},
      ...extra,
    },
  });
  return { chat, rec, spawned, mock };
}

describe("review log levels and redaction", () => {
  it("a retired generation's stderr and crash text are redacted with its own secrets, not its replacement's", async () => {
    let redact: (text: string) => string = (text) => text;
    const { chat, rec, spawned } = v1Chat(createMockAgent(), {
      redact: (text: string) => redact(text),
      launchRedactor: () => redact,
      spawnAgent: () => {
        redact = secretRedactor({ args: [SECRET] });
        return spawned;
      },
    });
    await chat.start();
    await chat.close();
    // A replacement process re-arms the shared redactor with different secrets.
    redact = secretRedactor({ args: ["OTHER-SECRET-B"] });
    spawned.emitStderr(`retired stderr ${SECRET}`);
    spawned.emitCrash({ code: 1, signal: null, stderr: `retired crash ${SECRET}` });
    await settle();
    const retired = rec.entries.filter((entry) => /retired (stderr|crash):/.test(entry.line));
    assert.ok(retired.length >= 2, `retired lines logged: ${JSON.stringify(rec.entries)}`);
    for (const entry of retired) {
      assert.ok(!entry.line.includes(SECRET), `no secret in: ${entry.line}`);
      assert.ok(entry.line.includes("[redacted]"), `redaction visible in: ${entry.line}`);
    }
  });

  it("a failed prompt logs the redacted text at error exactly once on the aggregate", async () => {
    const { chat, rec } = v1Chat(
      createMockAgent({ prompt: async () => { throw new RequestError(-32602, `refused ${SECRET}`); } }),
      { redact: secretRedactor({ args: [SECRET] }) },
    );
    await chat.start();
    await assert.rejects(chat.prompt("x"));
    const errors = rec.entries.filter((entry) => entry.level === "error" && entry.line.includes("prompt failed"));
    assert.equal(errors.length, 1);
    assert.ok(!errors[0]!.line.includes(SECRET));
    assert.ok(errors[0]!.line.includes("[redacted]"));
  });

  it("session/close not advertised is a debug line", async () => {
    const { chat, rec } = v1Chat();
    await chat.start();
    await chat.prompt("hello");
    await chat.dispose();
    await settle();
    const lines = rec.entries.filter((entry) => entry.line.includes("session/close not advertised"));
    assert.equal(lines.length, 1);
    assert.equal(lines[0]!.level, "debug");
  });

  it("an ignored current_mode_update is debug under configOptions and warn without an options source", () => {
    assert.equal(ignoredModeUpdateLevel("configOptions"), "debug");
    assert.equal(ignoredModeUpdateLevel("none"), "warn");
    assert.equal(ignoredModeUpdateLevel(undefined), "warn");
  });

  it("the aggregate logs an ignored current_mode_update at debug when configOptions are active", async () => {
    const mock = createMockAgent({
      newSession: () => ({
        sessionId: "s1",
        configOptions: [
          { id: "mode", name: "Mode", category: "mode", type: "select", currentValue: "a",
            options: [{ value: "a", name: "A" }, { value: "b", name: "B" }] },
        ],
      }),
    });
    const { chat, rec } = v1Chat(mock);
    await chat.start();
    await chat.prompt("hi");
    mock.emitSessionUpdate("s1", { sessionUpdate: "current_mode_update", currentModeId: "m2" } as never);
    await settle();
    await settle();
    const lines = rec.entries.filter((entry) => entry.line.includes("current_mode_update ignored"));
    assert.equal(lines.length, 1, JSON.stringify(rec.entries));
    assert.equal(lines[0]!.level, "debug");
    await chat.close();
  });
});
