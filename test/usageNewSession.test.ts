// Repro: does a usage_update emitted during a NEW session's first prompt
// reach latestUsage/onSessionInfo? (demo-agent sends it right after the last
// agent_message_chunk, before the prompt response settles.)
import { strict as assert } from "node:assert";
import type { ChildProcess } from "node:child_process";
import { client, methods } from "@agentclientprotocol/sdk/unstable";
import { describe, it } from "mocha";
import { createChatAggregate } from "../src/chat/chatAggregate.js";
import type { ChatAggregateDeps, ChatHooks } from "../src/chat/chatTypes.js";
import { createMockAgent } from "./mocks/agent.js";
import type { SpawnedAgent } from "../src/connection/spawnTypes.js";
import { TEST_CLIENT_VERSION, testV1Peer } from "./support/testInitialize.js";
import { noopLog } from "../src/util/log.js";

function fixture() {
  const sessionInfos: { usage?: unknown; title?: string; meta?: boolean }[] = [];
  let hooks!: ChatHooks;
  const mock = createMockAgent({
    newSession: () => ({ sessionId: "s1" }),
    prompt: async () => {
      // During-turn arrival order, as demo-agent sends it. The pauses keep the
      // notifications ahead of the response that settles the turn.
      mock.emitSessionUpdate("s1", {
        sessionUpdate: "agent_message_chunk",
        content: { type: "text", text: "Banana." },
      } as never);
      await new Promise((r) => setTimeout(r, 30));
      mock.emitSessionUpdate("s1", {
        sessionUpdate: "usage_update",
        used: 84137,
        size: 1000000,
      } as never);
      await new Promise((r) => setTimeout(r, 30));
      return { stopReason: "end_turn" as const };
    },
  });
  const chat = createChatAggregate({
    chatId: "usage-new",
    cwd: "/ws",
    agentDefinition: { command: "mock" },
    deps: {
      spawnAgent: () => ({
        child: {} as ChildProcess,
        mechanism: "posix" as const,
        exited: new Promise<never>(() => {}),
        onStderrLine() {},
        onCrash() {},
        async kill() {},
        // Required force signature ahead of the public contract (28-05).
        forceKill() {},
      } satisfies SpawnedAgent & { forceKill(): void }),
      createConnection: (_child: unknown, h: ChatHooks) => {
        hooks = h;
        // Mirrors extension.ts: the session/update notification is what
        // carries usage frames into the aggregate.
        const app = client({ name: "repro" }).onNotification(
          methods.client.session.update,
          (ctx: { params: unknown }) => h.onUpdate(ctx.params),
        );
        const conn = app.connect(mock.app) as never;
        return { peer: testV1Peer(conn), close: () => {} };
      },
      initialize: (peer: AcpPeer) => peer.initialize(),
      isAuthIntent: () => false,
      isAuthRequired: () => false,
      log: noopLog,
      emit() {},
      onStateChange() {},
      onSessionInfo: (info: { usage?: unknown; title?: string; meta?: boolean }) => sessionInfos.push(info),
    } as unknown as ChatAggregateDeps,
  });
  return { chat, mock, sessionInfos };
}

describe("usage_update in a new session's first turn", () => {
  it("reaches latestUsage and onSessionInfo", async () => {
    const f = fixture();
    await f.chat.start();
    await f.chat.prompt("Say banana.");
    const usageInfos = f.sessionInfos.filter((i) => i.usage !== undefined);
    assert.equal(
      f.chat.latestUsage()?.used,
      84137,
      `latestUsage after first turn: ${JSON.stringify(f.chat.latestUsage())}; onSessionInfo calls: ${JSON.stringify(f.sessionInfos)}`,
    );
    assert.ok(usageInfos.length >= 1, "onSessionInfo({usage}) never fired");
    await f.chat.dispose();
  });
});

import { loadHostPanel, startChat, waitFor } from "./support/panelHostHarness.js";
import type { AcpPeer } from "../src/protocol/peer.js";

describe("usage_update during a new session's live turn (panel-level)", () => {
  it("posts session-meta with the usage while the turn runs", async () => {
    const h = loadHostPanel((getMock) => ({
      prompt: async () => {
        const mock = getMock();
        mock.emitSessionUpdate("s1", {
          sessionUpdate: "agent_message_chunk",
          content: { type: "text", text: "Banana." },
        } as never);
        await new Promise<void>((resolve) => setImmediate(resolve));
        mock.emitSessionUpdate("s1", {
          sessionUpdate: "usage_update",
          used: 84137,
          size: 1000000,
        } as never);
        await new Promise<void>((resolve) => setImmediate(resolve));
        return { stopReason: "end_turn" as const };
      },
    }));
    const chatId = await startChat(h);
    await h.receive({ command: "chat/send", chatId, text: "hello" });
    const meta = await waitFor(
      () =>
        [...h.posts]
          .reverse()
          .find((p) => p.t === "session-meta" && (p as { usage?: unknown }).usage !== undefined && (p as { usage?: unknown }).usage !== null) as
        | { usage?: unknown }
        | undefined,
    );
    assert.deepEqual(meta.usage, { used: 84137, size: 1000000 });
    assert.deepEqual(h.registry.get(chatId)!.chat.latestUsage(), { used: 84137, size: 1000000 });
  });
});
