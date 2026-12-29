import { testV1Connection } from "./support/testInitialize.js";
// 08-02 Task 2 (SVC-06/CON-06/CHAT-08/AO-16, T-08-05): confirmed named-chat
// recovery that does NOT wait for a prompt/cancellation to settle. Explicit
// Restart is reachable while a turn is running or cancelling forever;
// confirmation captures the live chat/generation, rejecting has no effects,
// stale confirmations cannot kill a replacement, and no prompt is ever
// replayed.

import { cancelCapturedTurn } from "./support/capturedCancel.js";
import assert from "node:assert/strict";
import { client, type ClientConnection } from "@agentclientprotocol/sdk/unstable";
import {
  createConversationRecovery,
  type ConversationRecovery,
  type RecoveryPorts,
} from "../src/host/conversationRecovery.js";
import { mapPeerCapabilities } from "../src/connection/connection.js";
import { noopLog } from "../src/util/log.js";
import { createRecordingLog } from "./support/recordingLog.js";
import { fakeSpawned } from "./support/fakeSpawned.js";
import type { AcpPeer } from "../src/protocol/peer.js";
import { createChatAggregate } from "../src/chat/chatAggregate.js";
import type { ChatAggregateDeps, ChatHooks } from "../src/chat/chatTypes.js";
import { createMockAgent } from "./mocks/agent.js";
import {
  disposeHost,
  loadHostPanel,
  startChat,
} from "./support/panelHostHarness.js";
import { until } from "./support/ticks.js";

// --- Controller units (fake ports) -------------------------------------------

type FakeChatState = {
  live: boolean;
  generation: number;
  turn: "running" | "cancelRequested" | "other";
  prompts: number;
  restarts: string[];
};

function makeController() {
  const chats = new Map<string, FakeChatState>();
  const recorded = createRecordingLog();
  const ports: RecoveryPorts = {
    chatIds: () => [...chats.entries()].filter(([, s]) => s.live).map(([id]) => id),
    observe: (chatId) => {
      const s = chats.get(chatId);
      if (s === undefined || !s.live) return undefined;
      return { agentName: "agent-a", cwd: "/w", generation: s.generation, turn: s.turn };
    },
    displayTitle: (chatId) => `Conversation ${chatId}`,
    restart: async (chatId) => {
      chats.get(chatId)!.restarts.push(chatId);
      // The restart replaces the generation and resets the turn without
      // waiting for the cancelled prompt (which never settles here).
      const s = chats.get(chatId)!;
      s.generation += 1;
      s.turn = "other";
    },
    log: recorded.log,
  };
  const ctl: ConversationRecovery = createConversationRecovery(ports);
  return { chats, logEntries: recorded.entries, ctl };
}

describe("conversation recovery controller units", () => {
  it("Restart is offered exactly while the named chat's turn is running or cancelling — never as a failure label or timer", () => {
    const w = makeController();
    w.chats.set("a", { live: true, generation: 3, turn: "other", prompts: 0, restarts: [] });
    assert.equal(w.ctl.restartOffered("a"), false, "idle chat: nothing to recover");
    w.chats.get("a")!.turn = "running";
    assert.equal(w.ctl.restartOffered("a"), true);
    w.chats.get("a")!.turn = "cancelRequested";
    assert.equal(w.ctl.restartOffered("a"), true, "never-settling cancellation stays eligible");
    w.chats.get("a")!.live = false;
    assert.equal(w.ctl.restartOffered("a"), false);
    assert.equal(w.ctl.restartOffered("nope"), false);
  });

  it("arming captures the live chat and generation; rejecting has no effects", () => {
    const w = makeController();
    w.chats.set("a", { live: true, generation: 7, turn: "cancelRequested", prompts: 0, restarts: [] });
    assert.equal(w.ctl.requestRestart("a"), "armed");
    assert.deepEqual(w.ctl.pendingRestart(), { chatId: "a", generation: 7 });
    w.ctl.cancelRestart("a");
    assert.equal(w.ctl.pendingRestart(), undefined);
    assert.deepEqual(w.chats.get("a")!.restarts, [], "rejecting never restarts");
  });

  it("an idle chat cannot arm; an unknown chat cannot arm", () => {
    const w = makeController();
    w.chats.set("a", { live: true, generation: 1, turn: "other", prompts: 0, restarts: [] });
    assert.equal(w.ctl.requestRestart("a"), "ineligible");
    assert.equal(w.ctl.requestRestart("ghost"), "ineligible");
  });

  it("confirm consumes the lease and restarts the captured owner without waiting for the cancelled prompt", async () => {
    const w = makeController();
    w.chats.set("a", { live: true, generation: 4, turn: "running", prompts: 0, restarts: [] });
    w.ctl.requestRestart("a");
    const outcome = await w.ctl.confirmRestart("a");
    assert.equal(outcome, "started");
    assert.ok(
      w.logEntries.some((entry) => entry.level === "info" && entry.line.includes("restart confirmed")),
      "a confirmed restart is an info line",
    );
    assert.deepEqual(w.chats.get("a")!.restarts, ["a"]);
    assert.equal(w.ctl.pendingRestart(), undefined, "the lease is consumed exactly once");
    assert.equal(await w.ctl.confirmRestart("a"), "stale", "a repeated confirm cannot restart again");
    assert.deepEqual(w.chats.get("a")!.restarts, ["a"]);
  });

  it("a stale confirmation — generation replaced or chat closed — cannot kill the replacement", async () => {
    const w = makeController();
    w.chats.set("a", { live: true, generation: 1, turn: "cancelRequested", prompts: 0, restarts: [] });
    w.ctl.requestRestart("a");
    w.chats.get("a")!.generation = 2; // reconnect happened while the confirmation sat open
    assert.equal(await w.ctl.confirmRestart("a"), "stale");
    assert.ok(
      w.logEntries.some((entry) => entry.level === "warn" && entry.line.includes("stale restart confirmation")),
      "a stale confirmation is a warn line",
    );
    assert.deepEqual(w.chats.get("a")!.restarts, [], "the replacement generation survives");

    w.chats.get("a")!.generation = 3;
    w.ctl.requestRestart("a");
    w.chats.get("a")!.live = false; // chat closed while the confirmation sat open
    assert.equal(await w.ctl.confirmRestart("a"), "stale");
  });

  it("arming for another chat drops the previous unconsumed lease with no effects", () => {
    const w = makeController();
    w.chats.set("a", { live: true, generation: 1, turn: "running", prompts: 0, restarts: [] });
    w.chats.set("b", { live: true, generation: 1, turn: "running", prompts: 0, restarts: [] });
    w.ctl.requestRestart("a");
    w.ctl.requestRestart("b");
    assert.deepEqual(w.ctl.pendingRestart(), { chatId: "b", generation: 1 });
    void w.ctl.confirmRestart("a").then((outcome) => assert.equal(outcome, "stale"));
  });

  it("dispose makes every later call inert", async () => {
    const w = makeController();
    w.chats.set("a", { live: true, generation: 1, turn: "running", prompts: 0, restarts: [] });
    w.ctl.requestRestart("a");
    w.ctl.dispose();
    assert.equal(await w.ctl.confirmRestart("a"), "stale");
    assert.deepEqual(w.chats.get("a")!.restarts, []);
  });

  it("a deferred restart completing after newer activity disturbs nothing newer", async () => {
    const chats = new Map<string, FakeChatState>([
      ["a", { live: true, generation: 1, turn: "running", prompts: 0, restarts: [] }],
      ["b", { live: true, generation: 9, turn: "running", prompts: 0, restarts: [] }],
    ]);
    let release!: () => void;
    const slow = new Promise<void>((resolve) => { release = resolve; });
    const ctl = createConversationRecovery({
      chatIds: () => [...chats.keys()],
      observe: (chatId) => {
        const s = chats.get(chatId);
        return s === undefined || !s.live ? undefined
          : { agentName: "agent-a", cwd: "/w", generation: s.generation, turn: s.turn };
      },
      displayTitle: (chatId) => `Conversation ${chatId}`,
      restart: async (chatId) => {
        if (chatId === "a") {
          await slow; // the restore completes LATE
          chats.get("a")!.generation += 1;
          chats.get("a")!.turn = "other";
          chats.get("a")!.restarts.push("a");
          return;
        }
        chats.get(chatId)!.restarts.push(chatId);
      },
      log: noopLog,
    });
    assert.equal(ctl.requestRestart("a"), "armed");
    const confirming = ctl.confirmRestart("a");
    // While the restore hangs, the user arms a NEWER confirmation elsewhere.
    assert.equal(ctl.requestRestart("b"), "armed");
    assert.deepEqual(ctl.pendingRestart(), { chatId: "b", generation: 9 });
    release();
    assert.equal(await confirming, "started", "the deferred restart still retires only its captured generation");
    assert.deepEqual(ctl.pendingRestart(), { chatId: "b", generation: 9 }, "the newer lease is untouched");
    assert.deepEqual(chats.get("b")!.restarts, [], "no newer chat was affected");
  });
});

// --- Real-aggregate integration: hanging cancellation, restored session ------

describe("conversation recovery real-aggregate integration", () => {
  function aggregateFixture(resumeAdvertised: boolean) {
    const restarts: number[] = [];
    let hooks!: ChatHooks;
    const mock = createMockAgent({
      prompt: () => new Promise(() => {}), // NEVER settles — hanging turn
      resumeSession: async () => ({}),
    });
    const chat = createChatAggregate({ chatId: "c", agentDefinition: { command: "mock" }, cwd: "/ws", deps: {
      spawnAgent: () => fakeSpawned(),
      createConnection: (_child: unknown, h: ChatHooks) => {
        hooks = h;
        const conn = client({ name: "recovery" }).connect(mock.app) as unknown as ClientConnection;
        return testV1Connection(conn);
      },
      // SDK 2.1.0 gates session RPCs on a completed initialize handshake, so
      // the fixture must run the real initialize RPC before returning its
      // fabricated capability response.
      initialize: async (peer: AcpPeer) => {
        await peer.initialize();
        return {
          authMethods: [],
          protocolVersion: 1,
          agentInfo: { name: "fixture", version: "1" },
          capabilities: mapPeerCapabilities({
            sessionCapabilities: resumeAdvertised ? { resume: {} } : {},
          }),
        };
      },
      isAuthIntent: () => false,
      isAuthRequired: () => false,
      log: noopLog, emit() {}, onStateChange() {},
    } as unknown as ChatAggregateDeps });
    let generation = 0;
    const ctl = createConversationRecovery({
      chatIds: () => ["c"],
      observe: () => {
        const identity = chat.connectionIdentity();
        if (identity === undefined) return undefined;
        const phase = chat.state().turn.phase;
        return {
          agentName: "fixture", cwd: "/ws", generation: identity.generation,
          turn: phase === "running" || phase === "cancelRequested" ? phase : "other",
        };
      },
      displayTitle: () => "Fixture",
      restart: async () => {
        restarts.push(chat.connectionIdentity()!.generation);
        await chat.reconnect();
      },
      log: noopLog,
    });
    return { chat, mock, ctl, restarts, hooks: () => hooks, generationRef: () => generation };
  }

  it("confirmed Restart retires the hanging generation immediately and restores the same session without replaying a prompt", async () => {
    const f = aggregateFixture(true);
    await f.chat.start();
    const prompt = f.chat.prompt("hello"); // never settles
    await until(() => f.chat.state().turn.phase === "running", "turn running");
    const before = f.chat.connectionIdentity()!.generation;
    assert.equal(f.chat.state().turn.phase, "running");
    await cancelCapturedTurn(f.chat);
    assert.equal(f.chat.state().turn.phase, "cancelRequested", "cancellation never settles");
    assert.equal(f.ctl.requestRestart("c"), "armed");
    assert.equal(await f.ctl.confirmRestart("c"), "started");
    assert.equal(f.chat.connectionIdentity()!.generation, before + 1, "only the captured generation was retired");
    assert.deepEqual(f.restarts, [before]);
    const binding = f.chat.state().binding;
    assert.equal(binding.state, "established", "the replacement connection restored the session");
    assert.equal(binding.sessionId, "s1");
    assert.equal(f.mock.received.prompt.length, 1, "no prompt was replayed");
    assert.equal(f.mock.received.resume.length, 1, "restoration used the advertised session/resume");
    assert.equal(f.chat.state().turn.phase, "idle");
    void prompt;
    await f.chat.dispose();
  });

  it("when the replacement advertises no restore, the binding names the explicit fresh-session choice instead of replaying", async () => {
    const f = aggregateFixture(false);
    await f.chat.start();
    const prompt = f.chat.prompt("hello");
    await until(() => f.chat.state().turn.phase === "running", "turn running");
    await cancelCapturedTurn(f.chat);
    assert.equal(f.ctl.requestRestart("c"), "armed");
    assert.equal(await f.ctl.confirmRestart("c"), "started");
    const binding = f.chat.state().binding;
    assert.equal(binding.state, "failed-open");
    assert.equal((binding as { reason?: string }).reason, "unsupported");
    assert.equal(f.mock.received.prompt.length, 1, "no automatic prompt replay — a fresh session needs an explicit user send");
    void prompt;
    await f.chat.dispose();
  });
});

// --- Panel flow: reachable Restart controls while the prompt hangs -----------

describe("conversation recovery panel flow", () => {
  function hangingPanel() {
    const h = loadHostPanel(() => ({
      prompt: () => new Promise(() => {}), // cancellation never settles
    }));
    return h;
  }

  it("request arms the host lease and pushes the named confirmation; keep-waiting disarms it", async () => {
    const h = hangingPanel();
    const a = await startChat(h);
    await h.receive({ command: "chat/send", chatId: a, text: "hello" });
    const pushes = [...h.posts].filter((p) => p.t === "restart" && p.chatId === a);
    assert.ok(pushes.length >= 1, "restart pushes follow the turn state");
    assert.equal(pushes.some((p) => p.confirmRestart === true), false, "nothing is armed before the request");
    await h.receive({ command: "recovery/restart-request", chatId: a });
    const confirmPush = [...h.posts].filter((p) => p.t === "restart" && p.chatId === a).at(-1)!;
    assert.equal(confirmPush.confirmRestart, true, "the host-owned confirmation is armed");
    assert.equal(typeof confirmPush.agentName, "string");
    await h.receive({ command: "recovery/restart-cancel", chatId: a });
    const cancelled = [...h.posts].filter((p) => p.t === "restart" && p.chatId === a).at(-1)!;
    assert.notEqual(cancelled.confirmRestart, true, "keep-waiting disarms the confirmation");
    assert.equal(h.registry.get(a)!.chat.state().turn.phase, "running", "no restart happened");
    await disposeHost(h);
  });

  it("a confirmed Restart retires the hanging turn without waiting for it; the confirmation withdraws on the idle turn", async () => {
    const h = hangingPanel();
    const a = await startChat(h);
    await h.receive({ command: "chat/send", chatId: a, text: "hello" });
    await h.receive({ command: "recovery/restart-request", chatId: a });
    await h.receive({ command: "recovery/restart-confirm", chatId: a });
    await until(() =>
      h.registry.get(a)!.chat.state().turn.phase === "idle"
      && [...h.posts].filter((p) => p.t === "restart" && p.chatId === a).at(-1)?.confirmRestart !== true,
      "restart retired the turn and withdrew its confirmation");
    const state = h.registry.get(a)!.chat.state();
    assert.equal(state.turn.phase, "idle", "the turn is retired even though the prompt never settled");
    const last = [...h.posts].filter((p) => p.t === "restart" && p.chatId === a).at(-1)!;
    assert.notEqual(last.confirmRestart, true, "the confirmation withdraws once no turn is recoverable");
    // A repeated confirm for the consumed lease is rejected by the validator.
    await h.receive({ command: "recovery/restart-confirm", chatId: a });
    const stillIdle = h.registry.get(a)!.chat.state().turn.phase;
    assert.equal(stillIdle, "idle");
    await disposeHost(h);
  });
});
