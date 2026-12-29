// Cancelling a retried reconnect-restore must leave the chat recoverable.
import assert from "node:assert/strict";
import { createChatAggregate } from "../src/chat/chatAggregate.js";
import { noopLog } from "../src/util/log.js";
import { fakePeer } from "./support/fakePeer.js";
import { fakeSpawned } from "./support/fakeSpawned.js";
import { until } from "./support/ticks.js";

describe("cancelled reconnect restore", () => {
  it("keeps the retained session retryable, and the next retry establishes it", async () => {
    const spawned: ReturnType<typeof fakeSpawned>[] = [];
    let opens = 0;
    const chat = createChatAggregate({
      agentDefinition: { command: "fake", protocol: "v1" }, cwd: "/ws", chatId: "c",
      deps: {
        spawnAgent: () => { const s = fakeSpawned(); spawned.push(s); return s; },
        createConnection: () => ({
          peer: fakePeer(1, {
            openSession: (params) => {
              opens += 1;
              if (opens === 1) return Promise.reject(new Error("busy"));
              if (opens > 2) return Promise.resolve({});
              return new Promise((_resolve, reject) =>
                params.signal!.addEventListener("abort", () => reject(new Error("aborted"))));
            },
          }),
          close() {},
        }),
        initialize: (peer) => peer.initialize(),
        isAuthIntent: () => false, isAuthRequired: () => false, log: noopLog, emit() {}, onStateChange() {},
      },
    });
    try {
      await chat.start();
      await chat.prompt("hi");
      spawned[0]!.emitCrash({ code: 1, signal: null, stderr: "x" });
      await until(() => chat.state().lifecycle.phase === "crashed", "chat crashed");
      await chat.reconnect();
      const retry = chat.retryEstablishment().catch(() => undefined);
      await until(() => opens === 2, "retry establishment open request");
      chat.cancelLoad();
      await retry;
      assert.deepEqual(chat.state().binding, {
        state: "failed-open", sessionId: "s1", reason: "error", intent: { kind: "reconnect-restore" },
      });
      await chat.retryEstablishment();
      assert.equal(chat.state().binding.state, "established");
      await chat.prompt("again");
    } finally { await chat.dispose(); }
  });
});
