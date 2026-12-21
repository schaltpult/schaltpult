// Debug-level chat lifecycle logging over a real v2 SDK pair: the start sequence,
// prompt sent, turn ended once (normal, failure, cancel) and close, with no prompt
// content in any line.
import assert from "node:assert/strict";
import type { ChildProcess } from "node:child_process";
import { client as v2Client, type ClientApp as V2ClientApp } from "@agentclientprotocol/sdk/experimental/v2/unstable";
import { createChatAggregate } from "../src/chat/chatAggregate.js";
import type { ChatConnection, ChatHooks, OutEnvelope } from "../src/chat/chatTypes.js";
import type { InitializeResult } from "../src/connection/initializeTypes.js";
import { registerV2ClientHandlers } from "../src/protocol/v2/handlers.js";
import { createV2Peer } from "../src/protocol/v2/peer.js";
import { v2ClientProfile } from "../src/protocol/v2/initialize.js";
import type { AcpPeer } from "../src/protocol/peer.js";
import { isAuthRequired } from "../src/util/errors.js";
import { cancelCapturedTurn } from "./support/capturedCancel.js";
import { fakeSpawned } from "./support/fakeSpawned.js";
import { createRecordingLog } from "./support/recordingLog.js";
import { settle, until } from "./support/ticks.js";
import { createV2Agent } from "./support/v2Agent.js";

function fixture() {
  const rec = createRecordingLog();
  const agent = createV2Agent();
  let clock = 5000;
  const chat = createChatAggregate({
    agentDefinition: { command: "fake", protocol: "v2" },
    cwd: "/ws",
    chatId: "chat-v2d",
    deps: {
      spawnAgent: () => fakeSpawned(),
      createConnection: (_child: ChildProcess, hooks: ChatHooks): ChatConnection => {
        const app: V2ClientApp = registerV2ClientHandlers(v2Client({ name: "test" }), hooks, { log: rec.log });
        const conn = app.connect(agent.app);
        const peer = createV2Peer(conn, v2ClientProfile("test", "1"), { clientVersion: "1", logLine: () => {} });
        return { peer, close: (error) => conn.close(error) };
      },
      initialize: (peer: AcpPeer): Promise<InitializeResult> => peer.initialize(),
      isAuthIntent: isAuthRequired,
      isAuthRequired,
      log: rec.log,
      now: () => (clock += 7),
      emit: (_envelope: OutEnvelope) => {},
      onStateChange: () => {},
    },
  });
  // The trace is read at every level: the few lines above debug are part of it.
  const debug = (): string[] => rec.lines();
  return { chat, rec, debug };
}

const turnEnded = (lines: string[]): string[] => lines.filter((line) => line.includes("turn ended"));
const idle = (chat: ReturnType<typeof fixture>["chat"]): boolean => chat.state().turn.phase === "idle";

describe("chat debug lifecycle logging (v2)", () => {
  it("logs the v2 start sequence, prompt sent, one turn ended and close without content", async () => {
    const f = fixture();
    await f.chat.start();
    await f.chat.prompt("echo DISTINCTIVE-V2-TEXT");
    await until(() => idle(f.chat) && turnEnded(f.debug()).length > 0, "turn end");
    await f.chat.close();
    await settle();
    const lines = f.debug();
    const text = lines.join("\n");
    for (const pattern of [
      /\[chat=chat-v2d generation=1\] chatAggregate: chat opened \(new chat\)/,
      /agent process spawned \(protocol=v2/,
      /initialize started \(protocol=v2\)/,
      /agent ready \(.+, ACP v2\) in \d+ms/,
      /initialize negotiated \(fellBackFromV2=false/,
      /session ready \(mode=new, sessionId=\S+\) in \d+ms/,
      /prompt sent \(blocks=1 types=text:1, delivery=direct, held=false, protocol=v2\)/,
      /chat closed \(reason=/,
    ]) assert.match(text, pattern);
    assert.equal(turnEnded(lines).length, 1, text);
    assert.match(turnEnded(lines)[0]!, /after \d+ms/);
    for (const line of f.rec.lines()) assert.ok(!line.includes("DISTINCTIVE-V2-TEXT"), `leaked: ${line}`);
  });

  it("a rejected prompt (failure) logs exactly one turn ended line", async () => {
    const f = fixture();
    await f.chat.start();
    await f.chat.prompt("reject DISTINCTIVE-V2-TEXT").catch(() => undefined);
    for (let i = 0; i < 10; i += 1) await settle();
    const ended = turnEnded(f.debug());
    assert.equal(ended.length, 1, f.debug().join("\n"));
    assert.match(ended[0]!, /outcome=failed/);
    for (const line of f.rec.lines()) assert.ok(!line.includes("DISTINCTIVE-V2-TEXT"));
    await f.chat.close();
  });

  it("a cancelled turn logs exactly one turn ended line", async () => {
    const f = fixture();
    await f.chat.start();
    const first = f.chat.prompt("cancel-inserted");
    await until(() => f.chat.state().turn.phase !== "idle", "turn started");
    await cancelCapturedTurn(f.chat);
    await first.catch(() => undefined);
    await until(() => idle(f.chat), "turn settled");
    for (let i = 0; i < 10; i += 1) await settle();
    const ended = turnEnded(f.debug());
    assert.equal(ended.length, 1, f.debug().join("\n"));
    assert.match(f.debug().join("\n"), /session\/cancel sent/);
    await f.chat.close();
  });

  it("a v2 turn with a tool call logs the first response, the tool call and the totals", async () => {
    const f = fixture();
    await f.chat.start();
    await f.chat.prompt("tools");
    await until(() => idle(f.chat) && turnEnded(f.debug()).length > 0, "turn end");
    const lines = f.debug();
    assert.equal(lines.filter((line) => /first response after \d+ms/.test(line)).length, 1, lines.join("\n"));
    assert.ok(lines.some((line) => /tool call started \(toolCallId=\S+, kind=/.test(line)), lines.join("\n"));
    assert.ok(lines.some((line) => /tool call ended \(toolCallId=\S+, kind=\S+, status=completed\) after \d+ms/.test(line)), lines.join("\n"));
    assert.match(turnEnded(lines)[0]!, /updates=[1-9]\d*, toolCalls=[1-9]\d*, unfinishedToolCalls=0\)/);
    await f.chat.close();
  });
});
