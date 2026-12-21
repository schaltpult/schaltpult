// v2 half of the review log-level findings: a cancelled held prompt (-32800) is a
// debug line, and a failing own hook on a valid v2 update is an error line.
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

function v2Chat(wrapHooks?: (hooks: ChatHooks) => ChatHooks) {
  const rec = createRecordingLog();
  const spawned = fakeSpawned();
  const agent = createV2Agent();
  const chat = createChatAggregate({
    agentDefinition: { command: "fake", protocol: "v2" },
    cwd: "/ws",
    chatId: "chat-v2",
    deps: {
      spawnAgent: () => spawned,
      createConnection: (_child: ChildProcess, hooks: ChatHooks): ChatConnection => {
        const used = wrapHooks === undefined ? hooks : wrapHooks(hooks);
        const app: V2ClientApp = registerV2ClientHandlers(v2Client({ name: "test" }), used, { log: rec.log });
        const conn = app.connect(agent.app);
        const peer = createV2Peer(conn, v2ClientProfile("test", "1"), { clientVersion: "1", logLine: () => {} });
        return { peer, close: (error) => conn.close(error) };
      },
      initialize: (peer: AcpPeer): Promise<InitializeResult> => peer.initialize(),
      isAuthIntent: isAuthRequired,
      isAuthRequired,
      log: rec.log,
      emit: (_envelope: OutEnvelope) => {},
      onStateChange: () => {},
    },
  });
  return { chat, rec, agent };
}

describe("review log levels (v2)", () => {
  it("a v2 prompt the agent answers with -32800 logs at debug, never error", async () => {
    const { chat, rec } = v2Chat();
    await chat.start();
    const first = chat.prompt("slow");
    await settle();
    const held = chat.prompt("please hold").catch(() => undefined);
    await until(() => chat.state().turn.phase !== "idle", "turn started");
    await cancelCapturedTurn(chat);
    await Promise.allSettled([first, held]);
    for (let i = 0; i < 10; i += 1) await settle();
    assert.equal(rec.entries.some((entry) => entry.level === "error" && entry.line.includes("prompt failed")), false);
    assert.equal(rec.entries.some((entry) => entry.level === "debug" && entry.line.includes("prompt cancelled")), true, JSON.stringify(rec.entries));
    await chat.close();
  });

  it("a failing own hook on a valid v2 update is logged at error", async () => {
    const { chat, rec } = v2Chat((hooks) => ({
      ...hooks,
      onUpdate: () => { throw new Error("hook defect"); },
    }));
    await chat.start();
    await chat.prompt("slow").catch(() => undefined);
    await until(() => rec.entries.some((entry) => entry.line.includes("session/update not applied")), "the hook failure line");
    const line = rec.entries.find((entry) => entry.line.includes("session/update not applied"))!;
    assert.equal(line.level, "error");
    await chat.close();
  });

  it("a failing own hook on a permission tool_call subject is logged at error", async () => {
    const { chat, rec } = v2Chat((hooks) => ({
      ...hooks,
      onUpdate: () => { throw new Error("hook defect"); },
    }));
    await chat.start();
    void chat.prompt("permission").catch(() => undefined);
    await until(() => rec.entries.some((entry) => entry.line.includes("permission tool_call subject not applied")), "the subject failure line");
    const line = rec.entries.find((entry) => entry.line.includes("permission tool_call subject not applied"))!;
    assert.equal(line.level, "error");
    assert.equal(rec.entries.some((entry) => entry.level === "warn" && entry.line.includes("permission tool_call subject")), false);
    await chat.close();
  });
});
