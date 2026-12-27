// What a chat reports after its session was restored on a new connection.

import assert from "node:assert/strict";
import { deliverV1 } from "./support/v1Updates.js";
import { createChatAggregate } from "../src/chat/chatAggregate.js";
import type { ChatAggregate } from "../src/chat/chatTypes.js";
import { noopLog } from "../src/util/log.js";
import { fakeSpawned } from "./support/fakeSpawned.js";

const settle = () => new Promise(resolve => setTimeout(resolve, 5));

function setup() {
  const published: { sendNowOffered?: boolean }[] = [];
  const control = { failOpen: false };
  let update: (value: unknown) => void = () => {};
  let accept: (value: unknown) => void = () => {};
  const peer = {
    protocolVersion: 2, signal: new AbortController().signal, closed: new Promise(() => {}),
    initialize: async () => ({
      protocolVersion: 2, agentInfo: { name: "f", version: "1" }, authMethods: [],
      capabilities: { loadSession: true, prompt: true, session: true, sessionResume: true, sessionClose: true },
    }),
    newSession: async () => ({ sessionId: "s1" }),
    openSession: async () => { if (control.failOpen) throw new Error("no such luck"); return {}; },
    closeSession: async () => {},
    prompt: () => new Promise(resolve => { accept = resolve; }),
    cancel: async () => {}, setConfigOption: async () => ({}), close: () => {},
  };
  const chat = createChatAggregate({
    agentDefinition: { command: "fake", protocol: "v2" }, cwd: "/ws", chatId: "c",
    deps: {
      spawnAgent: () => fakeSpawned(),
      createConnection: (_child: unknown, hooks: { onUpdate(update: unknown): void }) => {
        update = value => deliverV1(hooks, { sessionId: "s1", update: value });
        return { peer, close: () => {} };
      },
      initialize: (given: typeof peer) => given.initialize(),
      log: noopLog, emit: () => {}, onStateChange: (state: { sendNowOffered?: boolean }) => published.push(state),
    },
  } as unknown as Parameters<typeof createChatAggregate>[0]) as ChatAggregate;
  const turn = async () => {
    void chat.prompt("hi").catch(() => {});
    await settle();
    accept({ accepted: { messageId: "m0" }, completion: "state" });
    await settle();
    update({ kind: "foregroundState", state: "idle", stopReason: "end_turn" });
    await settle();
  };
  return { chat, control, published, turn };
}

describe("a chat after a reconnect", () => {
  it("publishes its settled state: an idle chat does not offer Send now", async () => {
    const f = setup();
    await f.chat.start();
    await f.turn();
    await f.chat.reconnect();
    await settle();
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
