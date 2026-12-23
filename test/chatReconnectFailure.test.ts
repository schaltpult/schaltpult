// N-6: a reconnect whose launch or initialize handshake fails must keep the
// chat recoverable in every host: only the failed generation retires, the
// transcript/session options/queue/binding stay, the lifecycle rests in the
// crashed state the Reconnect row renders, and the next reconnect restores
// the original session.

import assert from "node:assert/strict";
import type { InitializeResult } from "../src/connection/initializeTypes.js";
import type { AcpPeer } from "../src/protocol/peer.js";
import type { ChatAggregate, ChatHooks, OutEnvelope } from "../src/chat/chatTypes.js";
import { createChatAggregate } from "../src/chat/chatAggregate.js";
import type { TimelineItem, UserItem } from "../src/timeline/types.js";
import { fakePeer } from "./support/fakePeer.js";
import { fakeSpawned } from "./support/fakeSpawned.js";
import { settle, until } from "./support/ticks.js";
import { noopLog } from "../src/util/log.js";

type Plan = "ok" | "spawn-throw" | "init-reject" | "exit-during-init";

const MODES = {
  currentModeId: "ask",
  availableModes: [{ id: "ask", name: "Ask" }, { id: "edit", name: "Edit" }],
};

type Fixture = {
  chat: ChatAggregate;
  spawns: ReturnType<typeof fakeSpawned>[];
  hooks: ChatHooks[];
  closes: number[];
  envelopes: OutEnvelope[];
  prompts: Array<{ sessionId: string; text: string }>;
  newSessions: number;
  openCalls: Array<{ mode: string; sessionId: string }>;
  plan(plan: Plan): void;
  /** Make the next session/open RPC fail or hang until cancelled. */
  failOpen(error: Error): void;
  hangNextOpen(): void;
  settledRequests: unknown[];
  users(): string[];
  crashTexts(): string[];
};

function makeFixture(): Fixture {
  const spawns: ReturnType<typeof fakeSpawned>[] = [];
  const hooks: ChatHooks[] = [];
  const closes: number[] = [];
  const envelopes: OutEnvelope[] = [];
  const prompts: Array<{ sessionId: string; text: string }> = [];
  const openCalls: Array<{ mode: string; sessionId: string }> = [];
  const settledRequests: unknown[] = [];
  const plans: Plan[] = [];
  let lastPlan: Plan = "ok";
  let newSessions = 0;
  let openFailure: Error | undefined;
  let hangOpen = false;

  const peer = (): AcpPeer => fakePeer(1, {
    newSession: async () => {
      newSessions += 1;
      return { sessionId: "s1", modes: MODES } as never;
    },
    openSession: async (params) => {
      openCalls.push({ mode: params.mode, sessionId: params.sessionId });
      if (hangOpen) {
        hangOpen = false;
        return new Promise((_resolve, reject) => {
          params.signal?.addEventListener("abort", () => reject(new Error("aborted")));
        });
      }
      if (openFailure !== undefined) {
        const error = openFailure;
        openFailure = undefined;
        throw error;
      }
      return { modes: MODES } as never;
    },
    prompt: async (params) => {
      const text = params.prompt
        .filter((block) => block.type === "text")
        .map((block) => (block as { text?: string }).text ?? "")
        .join("");
      prompts.push({ sessionId: params.sessionId, text });
      return { accepted: {}, completion: "response", stopReason: "end_turn" };
    },
  });

  const chat = createChatAggregate({
    agentDefinition: { command: "fake", protocol: "v1" },
    cwd: "/ws",
    chatId: "reconnect-failure",
    deps: {
      spawnAgent: () => {
        const plan = plans.shift() ?? "ok";
        if (plan === "spawn-throw") throw new Error("spawn boom");
        lastPlan = plan;
        const spawned = fakeSpawned();
        spawns.push(spawned);
        return spawned;
      },
      createConnection: (_child, chatHooks) => {
        hooks.push(chatHooks);
        return { peer: peer(), close: () => { closes.push(hooks.length); } };
      },
      initialize: (connectionPeer: AcpPeer): Promise<InitializeResult> => {
        if (lastPlan === "init-reject") return Promise.reject(new Error("initialize boom"));
        if (lastPlan === "exit-during-init") {
          hooks.at(-1)!.trackAgentRequest("req-1", {
            responder: {
              respond: (value: unknown) => { settledRequests.push(value); },
              respondWithError: (error: unknown) => { settledRequests.push(error); },
            },
            cancelledResult: { outcome: "cancelled" },
          });
          spawns.at(-1)!.emitCrash({ code: 1, signal: null, stderr: "died in handshake" });
          return Promise.reject(new Error("handshake closed"));
        }
        return connectionPeer.initialize();
      },
      isAuthIntent: () => false,
      isAuthRequired: () => false,
      log: noopLog,
      emit: (envelope) => { envelopes.push(envelope); },
      onStateChange: () => {},
    },
  });

  const items = (): TimelineItem[] => chat.snapshot().items;
  return {
    chat,
    spawns,
    hooks,
    closes,
    envelopes,
    prompts,
    get newSessions() { return newSessions; },
    openCalls,
    plan: (plan) => { plans.push(plan); },
    failOpen: (error) => { openFailure = error; },
    hangNextOpen: () => { hangOpen = true; },
    settledRequests,
    users: () => items()
      .filter((item): item is UserItem => item.type === "user")
      .map((item) => item.text),
    crashTexts: () => items()
      .filter((item): item is Extract<TimelineItem, { type: "crash" }> => item.type === "crash")
      .map((item) => item.text),
  };
}

async function started(f: Fixture): Promise<void> {
  await f.chat.start();
  await f.chat.prompt("one");
  await settle();
  assert.equal(f.chat.state().lifecycle.phase, "ready");
  assert.equal(f.chat.state().binding.state, "established");
  assert.equal(f.chat.state().sessionId, "s1");
}

describe("N-6 failed reconnect keeps the chat recoverable", () => {
  it("a launch failure retires the old generation only and keeps transcript, options, binding and held queue", async () => {
    const f = makeFixture();
    try {
      await started(f);
      const optionsBefore = f.chat.sessionOptions();
      assert.equal(optionsBefore?.source, "modes");
      f.spawns[0]!.emitCrash({ code: 1, signal: null, stderr: "crash" });
      await until(() => f.chat.state().lifecycle.phase === "crashed");
      f.chat.enqueuePrompt("held", []);
      await settle();
      assert.equal(f.chat.queuedProjection().count, 1);

      f.plan("spawn-throw");
      await assert.rejects(f.chat.reconnect(), /spawn boom/);

      assert.equal(f.chat.state().lifecycle.phase, "crashed");
      const binding = f.chat.state().binding;
      assert.equal(binding.state, "established");
      assert.equal(binding.state === "established" ? binding.sessionId : undefined, "s1");
      assert.deepEqual(f.users(), ["one"], "the transcript is kept");
      assert.deepEqual(f.chat.sessionOptions(), optionsBefore, "the session options are kept");
      assert.equal(f.chat.queuedProjection().count, 1, "the held queue is kept, not cleared");
      assert.equal(f.prompts.length, 1, "no held prompt was sent by the failed reconnect");
      assert.ok(f.crashTexts().includes("spawn boom"), "the failure has the crash/Reconnect row");
      assert.equal(f.spawns.length, 1, "no process was spawned for the failed launch");
      assert.equal(f.spawns[0]!.killCount, 1, "only the old generation was retired");
    } finally {
      await f.chat.dispose();
    }
  });

  it("an initialize failure survives; the next reconnect restores the session and delivers the held queue once", async () => {
    const f = makeFixture();
    try {
      await started(f);
      f.spawns[0]!.emitCrash({ code: 1, signal: null, stderr: "crash" });
      await until(() => f.chat.state().lifecycle.phase === "crashed");
      f.chat.enqueuePrompt("held", []);
      await settle();

      f.plan("init-reject");
      await assert.rejects(f.chat.reconnect(), /initialize boom/);
      await settle();
      assert.equal(f.chat.state().lifecycle.phase, "crashed");
      assert.equal(f.chat.state().binding.state, "established");
      assert.deepEqual(f.users(), ["one"]);
      assert.equal(f.chat.queuedProjection().count, 1);
      assert.equal(f.prompts.length, 1);
      assert.ok(f.crashTexts().includes("initialize boom"));
      assert.equal(f.spawns.length, 2);
      assert.equal(f.spawns[1]!.killCount, 1, "the failed generation's process is ended");
      assert.ok(f.closes.length >= 1, "the failed generation's connection is closed");

      await f.chat.reconnect();
      await until(() => f.prompts.length === 2);
      assert.equal(f.chat.state().lifecycle.phase, "ready");
      assert.equal(f.chat.state().binding.state, "established");
      assert.equal(f.chat.state().sessionId, "s1");
      assert.deepEqual(f.openCalls, [{ mode: "resume", sessionId: "s1" }], "the original session was restored");
      assert.equal(f.newSessions, 1, "never a new session");
      assert.deepEqual(f.prompts, [
        { sessionId: "s1", text: "one" },
        { sessionId: "s1", text: "held" },
      ], "the held queue was delivered exactly once");
      assert.equal(f.chat.queuedProjection().count, 0);
    } finally {
      await f.chat.dispose();
    }
  });

  it("a process exit during initialize rejects, settles its requests and retires its process", async () => {
    const f = makeFixture();
    try {
      await started(f);
      f.plan("exit-during-init");
      await assert.rejects(f.chat.reconnect(), /handshake closed/);
      await settle();

      assert.equal(f.chat.state().lifecycle.phase, "crashed");
      assert.equal(f.chat.state().binding.state, "established");
      assert.deepEqual(f.users(), ["one"]);
      assert.ok(f.crashTexts().includes("died in handshake"));
      assert.deepEqual(f.settledRequests, [{ outcome: "cancelled" }], "the failed generation's request settled");
      assert.equal(f.spawns[1]!.killCount, 1, "the failed generation's process is ended");
      assert.ok(f.closes.length >= 1);

      await f.chat.reconnect();
      assert.equal(f.chat.state().lifecycle.phase, "ready");
      assert.deepEqual(f.openCalls, [{ mode: "resume", sessionId: "s1" }]);
      assert.equal(f.newSessions, 1);
    } finally {
      await f.chat.dispose();
    }
  });

  it("two failed reconnects in a row never dispose the chat; the third restores the session and delivers the queue", async () => {
    const f = makeFixture();
    try {
      await started(f);
      f.spawns[0]!.emitCrash({ code: 1, signal: null, stderr: "crash" });
      await until(() => f.chat.state().lifecycle.phase === "crashed");
      f.chat.enqueuePrompt("held", []);
      await settle();

      f.plan("init-reject");
      f.plan("exit-during-init");
      await assert.rejects(f.chat.reconnect(), /initialize boom/);
      await assert.rejects(f.chat.reconnect(), /handshake closed/);
      await settle();
      assert.equal(f.chat.state().lifecycle.phase, "crashed");
      assert.equal(f.chat.state().binding.state, "established");
      assert.deepEqual(f.users(), ["one"]);
      assert.equal(f.chat.queuedProjection().count, 1);
      assert.equal(f.prompts.length, 1);
      assert.equal(f.spawns.length, 3);
      assert.equal(f.spawns[0]!.killCount, 1);
      assert.equal(f.spawns[1]!.killCount, 1);
      assert.equal(f.spawns[2]!.killCount, 1);

      await f.chat.reconnect();
      await until(() => f.prompts.length === 2);
      assert.equal(f.chat.state().lifecycle.phase, "ready");
      assert.equal(f.chat.state().binding.state, "established");
      assert.deepEqual(f.openCalls, [{ mode: "resume", sessionId: "s1" }]);
      assert.equal(f.newSessions, 1);
      assert.deepEqual(f.prompts.at(-1), { sessionId: "s1", text: "held" });
      assert.equal(f.prompts.filter((entry) => entry.text === "held").length, 1, "delivered once");
    } finally {
      await f.chat.dispose();
    }
  });

  it("restores the session from the retained binding after a failed restore, even through another failed reconnect", async () => {
    const f = makeFixture();
    try {
      await started(f);
      f.failOpen(new Error("restore boom"));
      await f.chat.reconnect();
      const failed = f.chat.state().binding;
      assert.equal(failed.state, "failed-open");
      assert.equal(failed.state === "failed-open" ? failed.sessionId : undefined, "s1");
      assert.equal(f.chat.state().sessionId, undefined, "the owner has no session id after a failed restore");
      assert.equal(f.chat.state().lifecycle.phase, "ready");

      // A failed reconnect keeps the retained binding as-is.
      f.plan("init-reject");
      await assert.rejects(f.chat.reconnect(), /initialize boom/);
      assert.equal(f.chat.state().lifecycle.phase, "crashed");
      assert.equal(f.chat.state().binding.state, "failed-open");

      await f.chat.reconnect();
      assert.equal(f.chat.state().lifecycle.phase, "ready");
      assert.equal(f.chat.state().binding.state, "established");
      assert.equal(f.chat.state().sessionId, "s1");
      assert.deepEqual(f.openCalls, [
        { mode: "resume", sessionId: "s1" },
        { mode: "resume", sessionId: "s1" },
      ], "the retained binding's session was restored, not replaced");
      assert.equal(f.newSessions, 1, "never a new session");
    } finally {
      await f.chat.dispose();
    }
  });

  it("restores the session from the retained binding after a cancelled restore", async () => {
    const f = makeFixture();
    try {
      await started(f);
      f.hangNextOpen();
      const reconnecting = f.chat.reconnect();
      await until(() => f.openCalls.length === 1);
      f.chat.cancelLoad();
      await reconnecting;
      const failed = f.chat.state().binding;
      assert.equal(failed.state, "failed-open");
      assert.equal(failed.state === "failed-open" ? failed.sessionId : undefined, "s1");
      assert.equal(f.chat.state().sessionId, undefined, "the owner has no session id after a cancelled restore");

      await f.chat.reconnect();
      assert.equal(f.chat.state().lifecycle.phase, "ready");
      assert.equal(f.chat.state().binding.state, "established");
      assert.equal(f.chat.state().sessionId, "s1");
      assert.deepEqual(f.openCalls, [
        { mode: "resume", sessionId: "s1" },
        { mode: "resume", sessionId: "s1" },
      ]);
      assert.equal(f.newSessions, 1);
    } finally {
      await f.chat.dispose();
    }
  });
});
