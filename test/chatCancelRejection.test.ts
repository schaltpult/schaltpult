// F35: a rejected session/cancel notification must be caught and logged
// (redacted) instead of becoming an unhandled rejection.
import assert from "node:assert/strict";
import { deliverV1 } from "./support/v1Updates.js";
import type { ChildProcess } from "node:child_process";
import { client, methods, type PromptResponse } from "@agentclientprotocol/sdk/unstable";
import { createChatAggregate } from "../src/chat/chatAggregate.js";
import type { ChatHooks } from "../src/chat/chatTypes.js";
import { createMockAgent } from "./mocks/agent.js";
import { testV1Connection } from "./support/testInitialize.js";
import { cancelCapturedTurn } from "./support/capturedCancel.js";
import { deferred } from "./support/deferred.js";
import { tick } from "./support/ticks.js";
import { secretRedactor } from "../src/util/secretRedactor.js";
import type { Log } from "../src/util/log.js";

const collectLog = (sink: (line: string) => void): Log => ({ error: sink, warn: sink, info: sink, debug: sink });

describe("chat session/cancel rejection handling", () => {
  it("catches an async cancel rejection, logs it redacted, and leaves no unhandled rejection", async () => {
    const secret = "cancel-s3cr3t-value";
    const response = deferred<PromptResponse>();
    const entered = deferred<void>();
    const logs: string[] = [];
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown): void => { unhandled.push(reason); };
    process.on("unhandledRejection", onUnhandled);
    const mock = createMockAgent({ prompt: () => { entered.resolve(); return response.promise; } });
    const chat = createChatAggregate({ chatId: "c", agentDefinition: { command: "mock" }, cwd: "/ws", deps: {
      spawnAgent: () => ({ child: {} as ChildProcess, mechanism: "posix" as const, exited: new Promise(() => {}), onStderrLine() {}, onCrash() {}, async kill() {}, forceKill() {} }),
      createConnection: (_child, hooks: ChatHooks) => {
        const conn = client({ name: "cancel-reject" })
          .onNotification(methods.client.session.update, ctx => deliverV1(hooks, ctx.params))
          .connect(mock.app);
        const base = testV1Connection(conn);
        return { ...base, peer: { ...base.peer, cancel: () => Promise.reject(new Error(`cancel failed ${secret}`)) } };
      },
      initialize: (peer) => peer.initialize(),
      isAuthIntent: () => false,
      isAuthRequired: () => false,
      redact: secretRedactor({ args: [secret] }),
      log: collectLog(line => logs.push(line)),
      emit: () => {},
      onStateChange() {},
    } });
    try {
      await chat.start();
      const prompt = chat.prompt("hello");
      await entered.promise;
      assert.equal(await cancelCapturedTurn(chat), true);
      await tick();
      await tick();
      assert.deepEqual(unhandled, [], "no unhandled rejection escapes");
      const failures = logs.filter(line => line.includes("session/cancel failed"));
      assert.equal(failures.length, 1, `one cancel failure log line; got ${JSON.stringify(logs)}`);
      assert.ok(failures[0]!.includes("[redacted]"), "the cancel failure text is redacted");
      assert.ok(!failures[0]!.includes(secret), "no secret in the log line");
      response.resolve({ stopReason: "cancelled" });
      await prompt;
    } finally {
      process.off("unhandledRejection", onUnhandled);
      await chat.dispose().catch(() => {});
    }
  });
});
