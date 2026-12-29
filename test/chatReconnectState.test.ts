// What a chat reports after its session was restored on a new connection.

import assert from "node:assert/strict";
import { deliverV1 } from "./support/v1Updates.js";
import { createChatAggregate } from "../src/chat/chatAggregate.js";
import { noopLog } from "../src/util/log.js";
import { fakeSpawned } from "./support/fakeSpawned.js";
import { delay } from "./support/ticks.js";
import { fakePeer } from "./support/fakePeer.js";
import type { PromptResult } from "../src/protocol/peer.js";

function setup() {
  const published: { sendNowOffered?: boolean }[] = [];
  const control = { failOpen: false };
  let update: (value: unknown) => void = () => {};
  let accept: (value: PromptResult) => void = () => {};
  const peer = fakePeer(2, {
    openSession: async () => { if (control.failOpen) throw new Error("no such luck"); return {}; },
    prompt: () => new Promise<PromptResult>(resolve => { accept = resolve; }),
  });
  const chat = createChatAggregate({
    agentDefinition: { command: "fake", protocol: "v2" }, cwd: "/ws", chatId: "c",
    deps: {
      spawnAgent: () => fakeSpawned(),
      createConnection: (_child, hooks) => {
        update = value => deliverV1(hooks, { sessionId: "s1", update: value });
        return { peer, close: () => {} };
      },
      initialize: (given) => given.initialize(),
      log: noopLog, emit: () => {}, onStateChange: (state) => published.push(state),
    },
  });
  const turn = async () => {
    void chat.prompt("hi").catch(() => {});
    await delay(5);
    accept({ accepted: { messageId: "m0" }, completion: "state" });
    await delay(5);
    update({ kind: "foregroundState", state: "idle", stopReason: "end_turn" });
    await delay(5);
  };
  return { chat, control, published, turn };
}

describe("a chat after a reconnect", () => {
  it("publishes its settled state: an idle chat does not offer Send now", async () => {
    const f = setup();
    await f.chat.start();
    await f.turn();
    await f.chat.reconnect();
    await delay(5);
    assert.equal(f.chat.state().binding?.state, "established");
    assert.equal(f.published.at(-1)!.sendNowOffered, false);
  });

  it("a retry that fails again is reported to the caller; a reconnect only shows it", async () => {
    const f = setup();
    await f.chat.start();
    await f.turn();
    f.control.failOpen = true;
    await f.chat.reconnect();
    assert.equal(f.chat.state().binding?.state, "failed-open");
    await assert.rejects(f.chat.retryEstablishment(), /no such luck/);
    f.control.failOpen = false;
    await f.chat.retryEstablishment();
    assert.equal(f.chat.state().binding?.state, "established");
  });
});
