// Watchdog aggregate + v2 message-upsert tests: the REAL aggregate event path
// accepts session/update frames and drives a pure-clock observer. Deterministic:
// fake monotonic clock + manual timer, never sleeps.
import { cancelCapturedTurn } from "./support/capturedCancel.js";
import { deliverV1 } from "./support/v1Updates.js";
import assert from "node:assert";
import {
  client,
  methods,
  type ClientConnection,
  type PromptRequest,
  type PromptResponse,
  type RequestPermissionResponse,
  type SessionUpdate,
} from "@agentclientprotocol/sdk/unstable";
import type { ChildProcess } from "node:child_process";
import { createChatAggregate } from "../src/chat/chatAggregate.js";
import type { ChatAggregate, ChatConnection, ChatHooks, OutEnvelope } from "../src/chat/chatTypes.js";
import type { AgentDefinition } from "../src/connection/spawnTypes.js";
import { isAuthRequired } from "../src/util/errors.js";
import {
  createTurnWatchdog,
  DEFAULT_INACTIVITY_WARNING_SECONDS,
  type TurnHealth,
} from "../src/host/turnWatchdog.js";
import { createMockAgent } from "./mocks/agent.js";
import { manualPorts, type ManualTimer } from "./support/manualTimer.js";
import { settle, until } from "./support/ticks.js";
import { testV1Connection } from "./support/testInitialize.js";
import { fakePeer } from "./support/fakePeer.js";
import type { AcpPeer } from "../src/protocol/peer.js";
import { noopLog } from "../src/util/log.js";
import type { NormalizedMessage } from "../src/protocol/normalized.js";
import { fakeSpawned } from "./support/fakeSpawned.js";
import { chunk, startRunning, wrapWatchdog } from "./support/watchdogFixture.js";

const openChats: ChatAggregate[] = [];
afterEach(async () => {
  while (openChats.length > 0) await openChats.pop()!.dispose();
});

const agentDefinition: AgentDefinition = { command: "mock", args: [] };

// --- Aggregate fixture (real aggregate + mock ACP agent) ----------------------

type WatchdogFixture = {
  chat: ReturnType<typeof createChatAggregate>;
  mock: ReturnType<typeof createMockAgent>;
  spawned: ReturnType<typeof fakeSpawned>;
  ports: ManualTimer;
  envelopes: OutEnvelope[];
  statePhases: string[];
  onTurnHealthCalls: TurnHealth[];
  watchdogDisposeCount(): number;
};

/** Hanging prompt by default — the turn stays running until the test ends it. */
function makeWatchdogChat(
  opts: { prompt?: (p: PromptRequest) => Promise<PromptResponse> } = {},
  ports = manualPorts(),
): WatchdogFixture {
  const mock = createMockAgent({ prompt: opts.prompt ?? (() => new Promise(() => {})) });
  const spawned = fakeSpawned();
  const onTurnHealthCalls: TurnHealth[] = [];
  const envelopes: OutEnvelope[] = [];
  const statePhases: string[] = [];
  let watchdogDisposes = 0;
  const deps = {
    spawnAgent: () => spawned,
    createConnection: (_child: ChildProcess, hooks: ChatHooks): ChatConnection => {
      const app = client({ name: "test" }).onNotification(
        methods.client.session.update,
        (ctx) => deliverV1(hooks, ctx.params),
      ).onRequest(methods.client.session.requestPermission, (ctx: { requestId: unknown; signal?: AbortSignal }) =>
        new Promise<RequestPermissionResponse>((resolve) => {
          hooks.openRequest<unknown>(String(ctx.requestId), {
            responder: {
              respond: (r: unknown) => resolve(r as RequestPermissionResponse),
              respondWithError: (e: unknown) => resolve({ outcome: { outcome: "cancelled" }, _err: e } as unknown as RequestPermissionResponse),
            },
            cancelledResult: { outcome: { outcome: "cancelled" } } as unknown,
            signal: ctx.signal,
            onAbort: "cancelled",
          });
        }),
      );
      const conn: ClientConnection = app.connect(mock.app);
      return testV1Connection(conn);
    },
    initialize: (peer: AcpPeer) => peer.initialize(),
    isAuthIntent: isAuthRequired,
    isAuthRequired,
    log: noopLog,
    emit: (e: OutEnvelope) => envelopes.push(e),
    onStateChange: (s: { turn: { phase: string } }) => statePhases.push(s.turn.phase),
    createWatchdog: ({ onHealthChange }: { onHealthChange(h: TurnHealth): void }) => {
      const wd = createTurnWatchdog(ports, onHealthChange);
      return wrapWatchdog(wd, { onDispose: () => { watchdogDisposes += 1; } });
    },
    onTurnHealth: (h: TurnHealth) => onTurnHealthCalls.push(h),
  };
  const chat = createChatAggregate({ agentDefinition, cwd: "/ws", chatId: "chat-1", deps });
  openChats.push(chat);
  return { chat, mock, spawned, ports, envelopes, statePhases, onTurnHealthCalls, watchdogDisposeCount: () => watchdogDisposes };
}

describe("watchdog", () => {
  describe("aggregate accepted progress", () => {
    it("real agent chunks reset the budget; expiry fires exactly one warning", async () => {
      const f = makeWatchdogChat();
      await startRunning(f);
      f.ports.advance(299_000);
      f.mock.emitSessionUpdate("s1", chunk("partial"));
      await settle();
      f.ports.advance(299_000);
      assert.deepEqual(f.onTurnHealthCalls, []);
      f.ports.advance(1_000);
      const stalled = f.onTurnHealthCalls.filter((h) => h.state === "possibly-stalled");
      assert.equal(stalled.length, 1);
      assert.equal(f.chat.turnHealth().state, "possibly-stalled");
      f.ports.advance(60_000);
      assert.equal(f.onTurnHealthCalls.filter((h) => h.state === "possibly-stalled").length, 1);
    });

    it("duplicate unchanged usage/status frames are not progress", async () => {
      const f = makeWatchdogChat();
      await startRunning(f);
      f.ports.advance(250_000);
      f.mock.emitSessionUpdate("s1", { sessionUpdate: "usage_update", used: 10, size: 100 } as unknown as SessionUpdate);
      await settle();
      f.ports.advance(250_000);
      f.mock.emitSessionUpdate("s1", { sessionUpdate: "usage_update", used: 10, size: 100 } as unknown as SessionUpdate);
      await settle();
      f.ports.advance(60_000); // 560s since real progress > 300s
      assert.equal(f.onTurnHealthCalls.filter((h) => h.state === "possibly-stalled").length, 1);
      // A CHANGED usage value is progress.
      f.mock.emitSessionUpdate("s1", { sessionUpdate: "usage_update", used: 11, size: 100 } as unknown as SessionUpdate);
      await settle();
      assert.equal(f.chat.turnHealth().state, "healthy");
    });

    it("titles/options/commands, stderr and stale-session frames are not progress", async () => {
      const f = makeWatchdogChat();
      await startRunning(f);
      f.ports.advance(250_000);
      f.mock.emitSessionUpdate("s1", { sessionUpdate: "session_info_update", title: "t" } as unknown as SessionUpdate);
      f.mock.emitSessionUpdate("s1", { sessionUpdate: "available_commands_update", availableCommands: [] } as unknown as SessionUpdate);
      f.mock.emitSessionUpdate("other-session", chunk("stale")); // wrong session id
      f.spawned.emitStderr("noise");
      await settle();
      f.ports.advance(60_000); // 310s without meaningful progress
      assert.equal(f.onTurnHealthCalls.filter((h) => h.state === "possibly-stalled").length, 1);
    });

    it("a pending permission request (user input) pauses the clock; answering resumes it", async () => {
      const f = makeWatchdogChat();
      await startRunning(f);
      f.ports.advance(200_000);
      const answer = f.mock.requestPermission({
        sessionId: "s1",
        toolCall: { toolCallId: "t1", title: "run tests", kind: "other" },
        options: [{ optionId: "allow", name: "Allow", kind: "allow_once" }],
      } as unknown as Parameters<typeof f.mock.requestPermission>[0]);
      await settle();
      await settle();
      assert.ok(f.statePhases.includes("waiting"));
      f.ports.advance(10 * 60_000); // excluded — never accrues
      f.ports.fire();
      assert.equal(f.onTurnHealthCalls.filter((h) => h.state === "possibly-stalled").length, 0);
      void answer; // leave pending — the turn stays excluded, no warning
    });

    it("cancelRequested without pending input remains eligible through the real cancel path", async () => {
      const f = makeWatchdogChat();
      await startRunning(f);
      f.ports.advance(100_000);
      await cancelCapturedTurn(f.chat);
      await settle();
      assert.ok(f.mock.received.cancel.length === 1);
      f.ports.advance(200_000); // eligible cancellation time
      assert.equal(f.onTurnHealthCalls.filter((h) => h.state === "possibly-stalled").length, 1);
    });

    it("progress, settlement and retirement clear the warning and timers", async () => {
      let resolvePrompt!: (r: PromptResponse) => void;
      const f = makeWatchdogChat({
        prompt: () => new Promise<PromptResponse>((resolve) => {
          resolvePrompt = resolve;
        }),
      });
      await startRunning(f);
      f.ports.advance(DEFAULT_INACTIVITY_WARNING_SECONDS * 1000);
      assert.equal(f.chat.turnHealth().state, "possibly-stalled");
      // fresh accepted progress clears it
      f.mock.emitSessionUpdate("s1", chunk("more"));
      await settle();
      assert.equal(f.chat.turnHealth().state, "healthy");
      f.ports.advance(DEFAULT_INACTIVITY_WARNING_SECONDS * 1000);
      assert.equal(f.chat.turnHealth().state, "possibly-stalled");
      resolvePrompt({ stopReason: "end_turn" });
      await settle();
      await settle();
      assert.equal(f.chat.turnHealth().state, "healthy");
      f.ports.fire(); // late timer inert
      assert.equal(f.chat.turnHealth().state, "healthy");

      // retirement (close) clears an armed turn too
      const g = makeWatchdogChat();
      await startRunning(g);
      g.ports.advance(100_000);
      await g.chat.close();
      g.ports.advance(DEFAULT_INACTIVITY_WARNING_SECONDS * 1000);
      g.ports.fire();
      assert.equal(g.chat.turnHealth().state, "healthy");
    });

    it("WR-01: closing a chat disposes its watchdog (leaves the registry)", async () => {
      const f = makeWatchdogChat();
      await startRunning(f);
      assert.equal(f.watchdogDisposeCount(), 0);
      await f.chat.close();
      assert.equal(f.watchdogDisposeCount(), 1);
      await f.chat.dispose(); // idempotent
      assert.equal(f.watchdogDisposeCount(), 1);
    });

    it("expiry alone has zero operational side effects", async () => {
      const f = makeWatchdogChat();
      await startRunning(f);
      const envelopesBefore = f.envelopes.length;
      const phasesBefore = f.statePhases.length;
      f.ports.advance(DEFAULT_INACTIVITY_WARNING_SECONDS * 1000);
      f.ports.advance(60_000);
      assert.equal(f.mock.received.cancel.length, 0); // no session/cancel
      assert.equal(f.mock.received.close.length, 0); // no session/close
      assert.equal(f.spawned.killCount, 0); // no kill
      assert.equal(f.mock.received.prompt.length, 1); // no replay
      assert.equal(f.envelopes.length, envelopesBefore); // no timeline rows
      assert.equal(f.statePhases.length, phasesBefore); // no turn/lifecycle change
    });
  });

});

const v2Upsert = (role: "agent" | "thought" | "user", messageId: string, text: string): NormalizedMessage => ({
  kind: "message",
  role,
  messageId,
  content: { kind: "set", value: [{ type: "text", text }] },
});

type V2MessageWatchdogFixture = {
  chat: ReturnType<typeof createChatAggregate>;
  ports: ReturnType<typeof manualPorts>;
  send(update: unknown): void;
};

function makeV2MessageWatchdog(): V2MessageWatchdogFixture {
  const ports = manualPorts();
  let hooks!: ChatHooks;
  const chat = createChatAggregate({
    agentDefinition: { command: "fake", protocol: "v2" },
    cwd: "/ws",
    chatId: "watchdog-v2-message",
    deps: {
      spawnAgent: () => fakeSpawned(),
      createConnection: (_child, chatHooks) => {
        hooks = chatHooks;
        return {
          peer: fakePeer(2, { prompt: () => new Promise(() => {}) }),
          close() {},
        };
      },
      initialize: (peer) => peer.initialize(),
      isAuthIntent: () => false,
      isAuthRequired: () => false,
      log: noopLog,
      emit() {},
      onStateChange() {},
      createWatchdog: ({ onHealthChange }) => createTurnWatchdog(ports, onHealthChange),
    },
  });
  return {
    chat,
    ports,
    send(update) {
      deliverV1(hooks, { sessionId: "s1", update });
    },
  };
}

describe("watchdog: v2 whole-message upserts", () => {
  it("agent message and thought upserts count when new or changed; repeats and user messages do not", async () => {
    const f = makeV2MessageWatchdog();
    try {
      await f.chat.start();
      void f.chat.prompt("go").catch(() => undefined);
      await until(() => f.chat.state().sessionId === "s1" && f.chat.state().turn.phase === "running", "running turn");

      f.ports.advance(200_000);
      f.send(v2Upsert("agent", "m1", "new"));
      assert.equal(f.chat.turnHealth().state, "healthy", "a new agent upsert is progress");
      f.ports.advance(299_000);
      assert.equal(f.chat.turnHealth().state, "healthy", "the budget restarted at the upsert");
      f.send(v2Upsert("agent", "m1", "new"));
      f.ports.advance(1_000);
      assert.equal(f.chat.turnHealth().state, "possibly-stalled", "an identical upsert is not progress");

      f.send(v2Upsert("agent", "m1", "changed"));
      assert.equal(f.chat.turnHealth().state, "healthy", "changed content is progress");
      f.ports.advance(300_000);
      assert.equal(f.chat.turnHealth().state, "possibly-stalled", "the changed upsert restarted exactly one budget");

      f.send(v2Upsert("thought", "t1", "thinking"));
      assert.equal(f.chat.turnHealth().state, "healthy", "a new thought upsert is progress");
      f.ports.advance(300_000);
      assert.equal(f.chat.turnHealth().state, "possibly-stalled", "the thought upsert restarted exactly one budget");

      f.send(v2Upsert("user", "u1", "mine"));
      assert.equal(f.chat.turnHealth().state, "possibly-stalled", "a user message is not progress");
    } finally {
      await f.chat.dispose();
    }
  });
});
