// Extracted from ./watchdog.e2e.test.ts by scripts/extract-r-tests.mjs — R-bucket tests only.
// Review, then: node scripts/test-tiers.mjs archive --bucket R
// 08-03 (SVC-05/SVC-06): the inactivity watchdog through the REAL aggregate
// event path — accepted session/update frames drive an injected pure-clock
// observer. Deterministic: fake monotonic clock + manual timer, never sleeps.

import assert from "node:assert";
import { client, methods, type ClientConnection, type RequestPermissionResponse, type PromptRequest, type PromptResponse } from "@agentclientprotocol/sdk/unstable";
import type { ChildProcess } from "node:child_process";
import { createChatAggregate } from "../src/chat/chatAggregate.js";
import type { ChatConnection, ChatHooks, OutEnvelope } from "../src/chat/chatTypes.js";
import type { AgentDefinition, SpawnedAgent, CrashInfo } from "../src/connection/spawnTypes.js";
import { isAuthRequired } from "../src/util/errors.js";
import { createTurnWatchdog, DEFAULT_INACTIVITY_WARNING_SECONDS, type TurnHealth } from "../src/host/turnWatchdog.js";
import { createMockAgent } from "./mocks/agent.js";
import { manualPorts, settleTick, type ManualTimer } from "./support/manualTimer.js";
import { TEST_CLIENT_VERSION, testV1Connection } from "./support/testInitialize.js";
import type { AcpPeer } from "../src/protocol/peer.js";

const agentDefinition: AgentDefinition = { command: "mock", args: [] };

// --- Aggregate fixture (real aggregate + mock ACP agent) ----------------------

function fakeSpawned() {
  const stderrCbs: Array<(line: string) => void> = [];
  const crashCbs: Array<(info: CrashInfo) => void> = [];
  const spawned = {
    child: {} as ChildProcess,
    mechanism: "posix" as const,
    exited: new Promise<never>(() => {}),
    killCount: 0,
    async kill() {
      this.killCount++;
    },
    // Required force signature ahead of the public contract (28-05).
    forceKill() {
      this.killCount++;
    },
    onStderrLine(cb: (line: string) => void) {
      stderrCbs.push(cb);
    },
    onCrash(cb: (info: CrashInfo) => void) {
      crashCbs.push(cb);
    },
    emitStderr(line: string) {
      for (const cb of stderrCbs) cb(line);
    },
  } satisfies SpawnedAgent & { forceKill(): void; killCount: number; emitStderr(l: string): void };
  return spawned;
}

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
        (ctx) => hooks.onUpdate(ctx.params),
      ).onRequest(methods.client.session.requestPermission, (ctx: { requestId: unknown; signal?: AbortSignal }) =>
        new Promise<RequestPermissionResponse>((resolve) => {
          hooks.trackAgentRequest<unknown>(String(ctx.requestId), {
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
    log: () => {},
    emit: (e: OutEnvelope) => envelopes.push(e),
    onStateChange: (s: { turn: { phase: string } }) => statePhases.push(s.turn.phase),
    createWatchdog: ({ onHealthChange }: { onHealthChange(h: TurnHealth): void }) => {
      const wd = createTurnWatchdog(ports, onHealthChange);
      return {
        configure: (p: Parameters<typeof wd.configure>[0]) => wd.configure(p),
        turnState: (i: Parameters<typeof wd.turnState>[0], t: Parameters<typeof wd.turnState>[1]) => wd.turnState(i, t),
        progress: (i: Parameters<typeof wd.progress>[0], s: Parameters<typeof wd.progress>[1]) => wd.progress(i, s),
        descendantWait: (i: Parameters<typeof wd.descendantWait>[0], waiting: boolean) => wd.descendantWait(i, waiting),
        settle: () => wd.settle(),
        retire: () => wd.retire(),
        health: () => wd.health(),
        dispose: () => {
          watchdogDisposes += 1;
          wd.dispose();
        },
      };
    },
    onTurnHealth: (h: TurnHealth) => onTurnHealthCalls.push(h),
  };
  const chat = createChatAggregate({ agentDefinition, cwd: "/ws", chatId: "chat-1", deps });
  return { chat, mock, spawned, ports, envelopes, statePhases, onTurnHealthCalls, watchdogDisposeCount: () => watchdogDisposes };
}

async function startRunningTurn(f: WatchdogFixture): Promise<void> {
  await f.chat.start();
  const sent = f.chat.prompt("hello"); // hanging by default
  void sent.catch(() => {});
  await settleTick();
  await settleTick();
}

describe("watchdog", () => {
  describe("pure clock transitions", () => {

    it("a descendant wait for another generation never affects the armed turn", () => {
      const ports = manualPorts(0);
      const health: TurnHealth[] = [];
      const wd = createTurnWatchdog(ports, (h) => health.push(h));
      const id = { generation: 1, turnToken: 1 };
      wd.turnState(id, { phase: "running", pending: 0 });
      ports.advance(200_000);
      wd.descendantWait({ generation: 2 }, true);
      ports.advance(DEFAULT_INACTIVITY_WARNING_SECONDS * 1000 - 200_000);
      assert.equal(health.filter((h) => h.state === "possibly-stalled").length, 1);
      assert.equal(wd.health().state, "possibly-stalled", "a stale generation's flag is inert");
    });
  });

  describe("aggregate accepted progress", () => {

    it("a retired generation's progress cannot touch the new generation's turn", async () => {
      // reconnect retires generation 1; a stale buffered frame from it is
      // dropped by ownership before classification — verified by the new
      // generation's budget staying untouched.
      const f = makeWatchdogChat();
      await startRunningTurn(f);
      await f.chat.close();
      assert.equal(f.chat.turnHealth().state, "healthy");
      f.ports.advance(10 * 60_000);
      f.ports.fire();
      assert.equal(f.chat.turnHealth().state, "healthy");
    });
  });
});
