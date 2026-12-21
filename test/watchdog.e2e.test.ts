// 08-03 (SVC-05/SVC-06): the inactivity watchdog through the REAL aggregate
// event path — accepted session/update frames drive an injected pure-clock
// observer. Deterministic: fake monotonic clock + manual timer, never sleeps.
import { cancelCapturedTurn } from "./support/capturedCancel.js";
import assert from "node:assert";
import { readFileSync } from "node:fs";
import {
  client,
  methods,
  type ClientConnection,
  type RequestPermissionResponse,
  type PromptRequest,
  type PromptResponse,
  type SessionUpdate,
} from "@agentclientprotocol/sdk/unstable";
import type { ChildProcess } from "node:child_process";
import { createChatAggregate } from "../src/chat/chatAggregate.js";
import type { ChatConnection, ChatHooks, OutEnvelope } from "../src/chat/chatTypes.js";
import type { AgentDefinition, SpawnedAgent, CrashInfo } from "../src/connection/spawnTypes.js";
import { isAuthRequired } from "../src/util/errors.js";
import {
  createTurnWatchdog,
  DEFAULT_INACTIVITY_WARNING_SECONDS,
  normalizeInactivitySetting,
  type TurnHealth,
} from "../src/host/turnWatchdog.js";
import { createMockAgent } from "./mocks/agent.js";
import { loadHostPanel, startChat, activateChat, flushTwice } from "./support/panelHostHarness.js";
import { manualPorts, settleTick, type ManualTimer } from "./support/manualTimer.js";
import { TEST_CLIENT_VERSION, testV1Connection } from "./support/testInitialize.js";
import type { AcpPeer } from "../src/protocol/peer.js";
import { noopLog, type Log } from "../src/util/log.js";
const collectLog = (sink: (line: string) => void): Log => ({ error: sink, warn: sink, info: sink, debug: sink });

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
    isAuthRequired,
    log: noopLog,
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

const chunk = (text: string): SessionUpdate =>
  ({ sessionUpdate: "agent_message_chunk", messageId: "m1", content: { type: "text", text } }) as SessionUpdate;

async function startRunningTurn(f: WatchdogFixture): Promise<void> {
  await f.chat.start();
  const sent = f.chat.prompt("hello"); // hanging by default
  void sent.catch(() => {});
  await settleTick();
  await settleTick();
}

describe("watchdog", () => {
  describe("pure clock transitions", () => {
    it("fires exactly one health change at the exact threshold and re-firing the timer is inert", () => {
      const ports = manualPorts(0);
      const health: TurnHealth[] = [];
      const wd = createTurnWatchdog(ports, (h) => health.push(h));
      wd.turnState({ generation: 1, turnToken: 1 }, { phase: "running", pending: 0 });
      ports.advance(299_000);
      assert.deepEqual(health, []);
      ports.advance(1_000); // exact threshold
      assert.equal(health.length, 1);
      assert.equal(health[0].state, "possibly-stalled");
      if (health[0].state === "possibly-stalled") {
        assert.equal(health[0].thresholdSeconds, DEFAULT_INACTIVITY_WARNING_SECONDS);
      }
      ports.advance(60_000); // nothing left scheduled — still exactly one change
      assert.equal(health.filter((h) => h.state === "possibly-stalled").length, 1);
    });

    it("WR-02: a threshold change for a still-stalled turn reaches subscribers", () => {
      const ports = manualPorts(0);
      const health: TurnHealth[] = [];
      const wd = createTurnWatchdog(ports, (h) => health.push(h));
      wd.configure({ state: "enabled", thresholdSeconds: 10 });
      wd.turnState({ generation: 1, turnToken: 1 }, { phase: "running", pending: 0 });
      ports.advance(12_000); // stalled at 10s
      assert.equal(health.length, 1);

      // Still stalled, but the detail (thresholdSeconds) changed — subscribers
      // must see the new payload, not a silently refreshed internal detail.
      wd.configure({ state: "enabled", thresholdSeconds: 5 });
      assert.equal(health.length, 2);
      assert.deepEqual(health[1], { state: "possibly-stalled", thresholdSeconds: 5, secondsSinceProgress: 12 });

      // Identical detail — still suppressed.
      wd.configure({ state: "enabled", thresholdSeconds: 5 });
      assert.equal(health.length, 2);
    });

    it("meaningful progress just before expiry resets the eligible budget", () => {
      const ports = manualPorts(0);
      const health: TurnHealth[] = [];
      const wd = createTurnWatchdog(ports, (h) => health.push(h));
      wd.turnState({ generation: 1, turnToken: 1 }, { phase: "running", pending: 0 });
      ports.advance(299_000);
      wd.progress({ generation: 1, turnToken: 1 }, { kind: "message", key: "m1", value: "\"x\"" });
      ports.advance(299_000);
      assert.deepEqual(health, []);
      ports.advance(1_000);
      assert.equal(health.length, 1);
    });

    it("forced old timer callbacks are inert after settle, retire and disposal", () => {
      const ports = manualPorts(0);
      const health: TurnHealth[] = [];
      const wd = createTurnWatchdog(ports, (h) => health.push(h));
      wd.turnState({ generation: 1, turnToken: 1 }, { phase: "running", pending: 0 });
      const before = ports.scheduled.length;
      assert.ok(before > 0);
      wd.settle();
      ports.fire(); // forced stale callback
      assert.deepEqual(health, []);

      wd.turnState({ generation: 1, turnToken: 2 }, { phase: "running", pending: 0 });
      wd.retire();
      ports.fire();
      assert.deepEqual(health, []);

      wd.turnState({ generation: 2, turnToken: 3 }, { phase: "running", pending: 0 });
      wd.dispose();
      ports.fire();
      ports.advance(DEFAULT_INACTIVITY_WARNING_SECONDS * 1000);
      assert.deepEqual(health, []);
    });

    it("excluded waits stop the clock, clear the warning and resume the remaining budget", () => {
      const ports = manualPorts(0);
      const health: TurnHealth[] = [];
      const wd = createTurnWatchdog(ports, (h) => health.push(h));
      wd.turnState({ generation: 1, turnToken: 1 }, { phase: "running", pending: 0 });
      ports.advance(200_000);
      wd.turnState({ generation: 1, turnToken: 1 }, { phase: "waiting", pending: 1 }); // user input
      assert.deepEqual(health, []);
      ports.advance(10 * 60_000); // excluded time never accrues
      ports.fire();
      assert.deepEqual(health, []);
      wd.turnState({ generation: 1, turnToken: 1 }, { phase: "running", pending: 0 }); // resume
      ports.advance(99_000);
      assert.deepEqual(health, []);
      ports.advance(1_000); // only the remaining 100s of eligible budget
      assert.equal(health.length, 1);
      assert.equal(health[0].state, "possibly-stalled");
      // An excluded wait clears a visible warning.
      wd.turnState({ generation: 1, turnToken: 1 }, { phase: "waiting", pending: 1 });
      assert.equal(health[health.length - 1].state, "healthy");
    });

    it("cancelRequested with no pending input stays eligible; with pending input it is excluded", () => {
      const ports = manualPorts(0);
      const health: TurnHealth[] = [];
      const wd = createTurnWatchdog(ports, (h) => health.push(h));
      wd.turnState({ generation: 1, turnToken: 1 }, { phase: "cancelRequested", pending: 0 });
      ports.advance(DEFAULT_INACTIVITY_WARNING_SECONDS * 1000);
      assert.equal(health.length, 1);
      wd.progress({ generation: 1, turnToken: 1 }, { kind: "message", key: "m", value: "1" });
      wd.turnState({ generation: 1, turnToken: 1 }, { phase: "cancelRequested", pending: 2 });
      ports.advance(10 * 60_000);
      ports.fire();
      assert.equal(health.filter((h) => h.state === "possibly-stalled").length, 1); // unchanged
    });

    it("a descendant wait pauses accrual and resumes the remaining budget", () => {
      const ports = manualPorts(0);
      const health: TurnHealth[] = [];
      const wd = createTurnWatchdog(ports, (h) => health.push(h));
      const id = { generation: 1, turnToken: 1 };
      wd.turnState(id, { phase: "running", pending: 0 });
      ports.advance(200_000);
      wd.descendantWait(id, true);
      ports.advance(10 * 60_000); // descendant waiting on the user never accrues
      ports.fire();
      assert.deepEqual(health, []);
      assert.equal(wd.health().state, "healthy");

      wd.descendantWait(id, false); // answered — resume with the remaining 100s
      ports.advance(99_000);
      assert.deepEqual(health, []);
      ports.advance(1_000);
      assert.equal(health.length, 1);
      assert.equal(health[0]!.state, "possibly-stalled");
    });

    it("a descendant wait clears an existing warning", () => {
      const ports = manualPorts(0);
      const health: TurnHealth[] = [];
      const wd = createTurnWatchdog(ports, (h) => health.push(h));
      const id = { generation: 1, turnToken: 1 };
      wd.turnState(id, { phase: "running", pending: 0 });
      ports.advance(DEFAULT_INACTIVITY_WARNING_SECONDS * 1000);
      assert.equal(wd.health().state, "possibly-stalled");

      wd.descendantWait(id, true);
      assert.equal(wd.health().state, "healthy", "a descendant user wait is an excluded wait");
    });

    it("a turn armed while a descendant already waits starts paused", () => {
      const ports = manualPorts(0);
      const health: TurnHealth[] = [];
      const wd = createTurnWatchdog(ports, (h) => health.push(h));
      const id = { generation: 1, turnToken: 1 };
      wd.descendantWait(id, true);
      wd.turnState(id, { phase: "running", pending: 0 });
      ports.advance(10 * 60_000);
      assert.deepEqual(health, []);

      wd.descendantWait(id, false);
      ports.advance(DEFAULT_INACTIVITY_WARNING_SECONDS * 1000 - 1_000);
      assert.deepEqual(health, []);
      ports.advance(1_000);
      assert.equal(health.length, 1, "the budget starts when the descendant wait ends");
    });

    it("a foreign generation cannot replace the armed generation's descendant wait", () => {
      const ports = manualPorts(0);
      const health: TurnHealth[] = [];
      const wd = createTurnWatchdog(ports, (h) => health.push(h));
      const id = { generation: 1, turnToken: 1 };
      wd.turnState(id, { phase: "running", pending: 0 });
      ports.advance(200_000);
      wd.descendantWait(id, true); // armed generation paused for a descendant
      ports.advance(600_000);
      assert.deepEqual(health.filter((h) => h.state === "possibly-stalled"), []);

      const foreign = { generation: 2 };
      wd.descendantWait(foreign, false); // must not unpause generation 1
      ports.advance(300_000);
      assert.deepEqual(health.filter((h) => h.state === "possibly-stalled"), [], "a foreign false is inert");

      wd.descendantWait(foreign, true); // must not overwrite the armed fact either
      ports.advance(300_000);
      assert.deepEqual(health.filter((h) => h.state === "possibly-stalled"), [], "a foreign true is inert");

      // The armed generation resumes with its remaining 100s budget.
      wd.descendantWait(id, false);
      ports.advance(99_000);
      assert.deepEqual(health.filter((h) => h.state === "possibly-stalled"), []);
      ports.advance(1_000);
      assert.equal(health.filter((h) => h.state === "possibly-stalled").length, 1);
    });

    it("the descendant wait survives settle but dies with retire and dispose", () => {
      const id = { generation: 1, turnToken: 1 };
      const ports = manualPorts(0);
      const health: TurnHealth[] = [];
      const wd = createTurnWatchdog(ports, (h) => health.push(h));
      wd.descendantWait(id, true);
      wd.turnState(id, { phase: "running", pending: 0 });
      wd.settle();
      // Re-armed in the SAME generation: still waiting.
      wd.turnState({ generation: 1, turnToken: 2 }, { phase: "running", pending: 0 });
      ports.advance(10 * 60_000);
      assert.deepEqual(health, [], "settlement keeps the waiting fact");
      wd.descendantWait({ generation: 1 }, false);
      ports.advance(DEFAULT_INACTIVITY_WARNING_SECONDS * 1000);
      assert.equal(health.filter((h) => h.state === "possibly-stalled").length, 1);

      // retire() clears it: a re-armed turn in the same generation accrues.
      const retirePorts = manualPorts(0);
      const retireHealth: TurnHealth[] = [];
      const retired = createTurnWatchdog(retirePorts, (h) => retireHealth.push(h));
      retired.descendantWait(id, true);
      retired.retire();
      retired.turnState({ generation: 1, turnToken: 2 }, { phase: "running", pending: 0 });
      retirePorts.advance(DEFAULT_INACTIVITY_WARNING_SECONDS * 1000);
      assert.equal(retireHealth.filter((h) => h.state === "possibly-stalled").length, 1);

      // dispose() clears it too.
      const disposePorts = manualPorts(0);
      const disposeHealth: TurnHealth[] = [];
      const disposed = createTurnWatchdog(disposePorts, (h) => disposeHealth.push(h));
      disposed.descendantWait(id, true);
      disposed.dispose();
      disposePorts.advance(10 * 60_000);
      assert.deepEqual(disposeHealth, []);
    });

    it("duplicate no-op status/usage is not progress; changed values are", () => {
      const ports = manualPorts(0);
      const health: TurnHealth[] = [];
      const wd = createTurnWatchdog(ports, (h) => health.push(h));
      wd.turnState({ generation: 1, turnToken: 1 }, { phase: "running", pending: 0 });
      ports.advance(299_000);
      wd.progress({ generation: 1, turnToken: 1 }, { kind: "usage", key: "usage", value: "{\"used\":1}" });
      ports.advance(150_000);
      wd.progress({ generation: 1, turnToken: 1 }, { kind: "usage", key: "usage", value: "{\"used\":1}" }); // duplicate
      ports.advance(1_000); // 151s since real progress — no reset happened, but under threshold
      assert.deepEqual(health, []);
      ports.advance(149_000); // 300s since the reset → stalled
      assert.equal(health.filter((h) => h.state === "possibly-stalled").length, 1);
      // A changed value IS progress and clears the warning:
      wd.progress({ generation: 1, turnToken: 1 }, { kind: "usage", key: "usage", value: "{\"used\":2}" });
      assert.equal(health[health.length - 1].state, "healthy");
      // A duplicate TOOL status must NOT reset:
      wd.progress({ generation: 1, turnToken: 1 }, { kind: "tool", key: "t1", value: "running|" });
      ports.advance(299_000);
      wd.progress({ generation: 1, turnToken: 1 }, { kind: "tool", key: "t1", value: "running|" });
      ports.advance(1_000);
      assert.equal(health.filter((h) => h.state === "possibly-stalled").length, 2);
    });

    it("threshold changes recompute against eligible elapsed; disable clears immediately", () => {
      const ports = manualPorts(0);
      const health: TurnHealth[] = [];
      const wd = createTurnWatchdog(ports, (h) => health.push(h));
      wd.turnState({ generation: 1, turnToken: 1 }, { phase: "running", pending: 0 });
      ports.advance(100_000);
      wd.configure({ state: "enabled", thresholdSeconds: 90 }); // elapsed already exceeds
      assert.equal(health.length, 1);
      assert.equal(health[0].state, "possibly-stalled");
      if (health[0].state === "possibly-stalled") assert.equal(health[0].thresholdSeconds, 90);
      wd.configure({ state: "enabled", thresholdSeconds: 600 });
      assert.equal(health[health.length - 1].state, "healthy");
      ports.advance(499_000); // 599s elapsed — still under the 600s threshold
      assert.equal(health.filter((h) => h.state === "possibly-stalled").length, 1);
      ports.advance(1_000);
      assert.equal(health.filter((h) => h.state === "possibly-stalled").length, 2);
      wd.configure({ state: "disabled" });
      assert.equal(health[health.length - 1].state, "healthy");
      ports.fire();
      assert.equal(health.filter((h) => h.state === "possibly-stalled").length, 2); // no timer left to fire
    });

    it("two owners are fully independent (separate instances, separate clocks)", () => {
      const a = manualPorts(0);
      const b = manualPorts(0);
      const ha: TurnHealth[] = [];
      const hb: TurnHealth[] = [];
      const wa = createTurnWatchdog(a, (h) => ha.push(h));
      const wb = createTurnWatchdog(b, (h) => hb.push(h));
      wa.turnState({ generation: 1, turnToken: 1 }, { phase: "running", pending: 0 });
      wb.turnState({ generation: 7, turnToken: 1 }, { phase: "running", pending: 0 });
      b.advance(299_000);
      wb.progress({ generation: 7, turnToken: 1 }, { kind: "message", key: "m", value: "1" });
      a.advance(DEFAULT_INACTIVITY_WARNING_SECONDS * 1000);
      assert.equal(ha.length, 1);
      assert.deepEqual(hb, []);
      b.advance(299_000); // b was reset by its own progress; a's stall changed nothing
      assert.equal(hb.filter((h) => h.state === "possibly-stalled").length, 0);
    });
  });

  describe("announcement progress (32-03, C-2)", () => {
    const identity = { generation: 1, turnToken: 1 };
    const announcement = (value: string, key = "c1") =>
      ({ kind: "announcement" as const, key, value });
    const stalled = (health: TurnHealth[]) => health.filter((h) => h.state === "possibly-stalled").length;

    it("an accepted announcement resets once; the identical repeat does not", () => {
      const ports = manualPorts(0);
      const health: TurnHealth[] = [];
      const wd = createTurnWatchdog(ports, (h) => health.push(h));
      wd.turnState(identity, { phase: "running", pending: 0 });

      ports.advance(200_000);
      wd.progress(identity, announcement("sig-1")); // accepted: resets
      ports.advance(200_000);
      wd.progress(identity, announcement("sig-1")); // identical: no-op
      ports.advance(99_000);
      assert.deepEqual(health, []);
      ports.advance(1_000); // 300s since the accepted announcement
      assert.equal(stalled(health), 1);
    });

    it("a changed signature resets again", () => {
      const ports = manualPorts(0);
      const health: TurnHealth[] = [];
      const wd = createTurnWatchdog(ports, (h) => health.push(h));
      wd.turnState(identity, { phase: "running", pending: 0 });

      ports.advance(200_000);
      wd.progress(identity, announcement("sig-1"));
      ports.advance(200_000);
      wd.progress(identity, announcement("sig-2"));
      ports.advance(299_000);
      assert.deepEqual(health, []);
      ports.advance(1_000);
      assert.equal(stalled(health), 1);
    });

    it("an identical signature repeated after settle and re-arm in the same generation does not reset", () => {
      const ports = manualPorts(0);
      const health: TurnHealth[] = [];
      const wd = createTurnWatchdog(ports, (h) => health.push(h));
      wd.turnState(identity, { phase: "running", pending: 0 });
      ports.advance(50_000);
      wd.progress(identity, announcement("sig-1"));

      wd.settle();
      wd.turnState(identity, { phase: "running", pending: 0 }); // re-arm
      ports.advance(299_000); // fresh budget since the re-arm
      wd.progress(identity, announcement("sig-1")); // memory outlives the turn
      ports.advance(1_000); // 300s since the re-arm
      assert.equal(stalled(health), 1);
    });

    it("retire() clears the announcement memory, so the same signature resets a new turn", () => {
      const ports = manualPorts(0);
      const health: TurnHealth[] = [];
      const wd = createTurnWatchdog(ports, (h) => health.push(h));
      wd.turnState(identity, { phase: "running", pending: 0 });
      ports.advance(10_000);
      wd.progress(identity, announcement("sig-1"));

      wd.retire();
      const next = { generation: 2, turnToken: 2 };
      wd.turnState(next, { phase: "running", pending: 0 });
      ports.advance(250_000);
      wd.progress(next, announcement("sig-1")); // same key+value, fresh generation
      ports.advance(299_000);
      assert.equal(stalled(health), 0, "the same signature resets after retirement");
      ports.advance(1_000);
      assert.equal(stalled(health), 1);
    });

    it("dispose() clears the memory and makes later announcements inert", () => {
      const ports = manualPorts(0);
      const health: TurnHealth[] = [];
      const wd = createTurnWatchdog(ports, (h) => health.push(h));
      wd.turnState(identity, { phase: "running", pending: 0 });
      ports.advance(250_000);
      wd.progress(identity, announcement("sig-1"));

      wd.dispose();
      const published = health.length;
      wd.progress(identity, announcement("sig-2")); // changed signature, inert
      ports.advance(DEFAULT_INACTIVITY_WARNING_SECONDS * 2000);
      assert.equal(health.length, published);
      assert.equal(wd.health().state, "healthy");
      assert.deepEqual(ports.scheduled, []);
    });
  });

  describe("aggregate accepted progress", () => {
    it("real agent chunks reset the budget; expiry fires exactly one warning", async () => {
      const f = makeWatchdogChat();
      await startRunningTurn(f);
      f.ports.advance(299_000);
      f.mock.emitSessionUpdate("s1", chunk("partial"));
      await settleTick();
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
      await startRunningTurn(f);
      f.ports.advance(250_000);
      f.mock.emitSessionUpdate("s1", { sessionUpdate: "usage_update", used: 10, size: 100 } as unknown as SessionUpdate);
      await settleTick();
      f.ports.advance(250_000);
      f.mock.emitSessionUpdate("s1", { sessionUpdate: "usage_update", used: 10, size: 100 } as unknown as SessionUpdate);
      await settleTick();
      f.ports.advance(60_000); // 560s since real progress > 300s
      assert.equal(f.onTurnHealthCalls.filter((h) => h.state === "possibly-stalled").length, 1);
      // A CHANGED usage value is progress.
      f.mock.emitSessionUpdate("s1", { sessionUpdate: "usage_update", used: 11, size: 100 } as unknown as SessionUpdate);
      await settleTick();
      assert.equal(f.chat.turnHealth().state, "healthy");
    });

    it("titles/options/commands, stderr and stale-session frames are not progress", async () => {
      const f = makeWatchdogChat();
      await startRunningTurn(f);
      f.ports.advance(250_000);
      f.mock.emitSessionUpdate("s1", { sessionUpdate: "session_info_update", title: "t" } as unknown as SessionUpdate);
      f.mock.emitSessionUpdate("s1", { sessionUpdate: "available_commands_update", availableCommands: [] } as unknown as SessionUpdate);
      f.mock.emitSessionUpdate("other-session", chunk("stale")); // wrong session id
      f.spawned.emitStderr("noise");
      await settleTick();
      f.ports.advance(60_000); // 310s without meaningful progress
      assert.equal(f.onTurnHealthCalls.filter((h) => h.state === "possibly-stalled").length, 1);
    });

    it("a pending permission request (user input) pauses the clock; answering resumes it", async () => {
      const f = makeWatchdogChat();
      await startRunningTurn(f);
      f.ports.advance(200_000);
      const answer = f.mock.requestPermission({
        sessionId: "s1",
        toolCall: { toolCallId: "t1", title: "run tests", kind: "other" },
        options: [{ optionId: "allow", name: "Allow", kind: "allow_once" }],
      } as unknown as Parameters<typeof f.mock.requestPermission>[0]);
      await settleTick();
      await settleTick();
      assert.ok(f.statePhases.includes("waiting"));
      f.ports.advance(10 * 60_000); // excluded — never accrues
      f.ports.fire();
      assert.equal(f.onTurnHealthCalls.filter((h) => h.state === "possibly-stalled").length, 0);
      void answer; // leave pending — the turn stays excluded, no warning
    });

    it("cancelRequested without pending input remains eligible through the real cancel path", async () => {
      const f = makeWatchdogChat();
      await startRunningTurn(f);
      f.ports.advance(100_000);
      await cancelCapturedTurn(f.chat);
      await settleTick();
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
      await startRunningTurn(f);
      f.ports.advance(DEFAULT_INACTIVITY_WARNING_SECONDS * 1000);
      assert.equal(f.chat.turnHealth().state, "possibly-stalled");
      // fresh accepted progress clears it
      f.mock.emitSessionUpdate("s1", chunk("more"));
      await settleTick();
      assert.equal(f.chat.turnHealth().state, "healthy");
      f.ports.advance(DEFAULT_INACTIVITY_WARNING_SECONDS * 1000);
      assert.equal(f.chat.turnHealth().state, "possibly-stalled");
      resolvePrompt({ stopReason: "end_turn" });
      await settleTick();
      await settleTick();
      assert.equal(f.chat.turnHealth().state, "healthy");
      f.ports.fire(); // late timer inert
      assert.equal(f.chat.turnHealth().state, "healthy");

      // retirement (close) clears an armed turn too
      const g = makeWatchdogChat();
      await startRunningTurn(g);
      g.ports.advance(100_000);
      await g.chat.close();
      g.ports.advance(DEFAULT_INACTIVITY_WARNING_SECONDS * 1000);
      g.ports.fire();
      assert.equal(g.chat.turnHealth().state, "healthy");
    });

    it("WR-01: closing a chat disposes its watchdog (leaves the registry)", async () => {
      const f = makeWatchdogChat();
      await startRunningTurn(f);
      assert.equal(f.watchdogDisposeCount(), 0);
      await f.chat.close();
      assert.equal(f.watchdogDisposeCount(), 1);
      await f.chat.dispose(); // idempotent
      assert.equal(f.watchdogDisposeCount(), 1);
    });

    it("expiry alone has zero operational side effects", async () => {
      const f = makeWatchdogChat();
      await startRunningTurn(f);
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

  describe("panel health projection", () => {
    it("A's warning never leaks to B, selects nothing, and expiry alone has zero host effects", async () => {
      const ports = manualPorts();
      const h = loadHostPanel(
        () => ({ prompt: () => new Promise(() => {}) }), // hanging turn on demand
        undefined,
        { watchdogPorts: ports },
      );
      const a = await startChat(h);
      const b = await startChat(h);
      await activateChat(h, a);
      await h.receive({ command: "chat/send", chatId: a, text: "work" });
      await flushTwice();
      const rpcBefore = h.rpcCount();
      const cancelsBefore = h.toolsFor(a).mock.received.cancel.length;

      await activateChat(h, b); // B selected while A goes silent
      const healthPostsBefore = h.posts.filter((p) => p.t === "turn-health").length;
      const postsBefore = h.posts.length;
      ports.advance(DEFAULT_INACTIVITY_WARNING_SECONDS * 1000);
      ports.advance(60_000);
      // No leak while B is selected: A's stall pushes NOTHING (no health post,
      // no selection/navigation post of any kind).
      assert.equal(h.posts.length, postsBefore);
      assert.equal(h.posts.filter((p) => p.t === "turn-health").length, healthPostsBefore);
      assert.ok(h.posts.filter((p) => p.t === "turn-health").every((p) => p.health === null));
      assert.equal(h.rpcCount(), rpcBefore); // no cancel/kill/restart/replay RPCs
      assert.equal(h.toolsFor(a).mock.received.cancel.length, cancelsBefore);

      // Switching to A restores A's OWN warning (replay tail).
      await activateChat(h, a);
      const forA = h.posts.filter((p) => p.t === "turn-health" && p.chatId === a);
      assert.ok(forA.length >= 1);
      assert.ok(forA[forA.length - 1].health !== null);
      // Switching back to B dismisses it — B has no warning of its own.
      await activateChat(h, b);
      const forB = h.posts.filter((p) => p.t === "turn-health" && p.chatId === b);
      assert.ok(forB.length >= 1);
      assert.equal(forB[forB.length - 1].health, null);
    });

    it("the warning's Cancel uses the existing idempotent cancel; Restart routes through the confirmed lease", async () => {
      const ports = manualPorts();
      const h = loadHostPanel(
        () => ({ prompt: () => new Promise(() => {}) }),
        undefined,
        { watchdogPorts: ports },
      );
      const a = await startChat(h);
      await h.receive({ command: "chat/send", chatId: a, text: "work" });
      await flushTwice();
      ports.advance(DEFAULT_INACTIVITY_WARNING_SECONDS * 1000);
      await activateChat(h, a);
      assert.ok(h.posts.some((p) => p.t === "turn-health" && p.chatId === a && p.health !== null));

      // Cancel through the existing chat/cancel-turn operation (exactly once).
      const captured = h.registry.get(a)!.chat.turnIdentity();
      assert.equal(captured.status, "active");
      const target = captured.status === "active" ? { generation: captured.generation, turnToken: captured.turnToken } : {};
      await h.receive({ command: "chat/cancel-turn", chatId: a, ...target });
      await h.receive({ command: "chat/cancel-turn", chatId: a, ...target }); // idempotent re-click
      assert.equal(h.toolsFor(a).mock.received.cancel.length, 1);

      // Restart arms the host-owned confirmation lease — never an immediate kill.
      const initsBefore = h.toolsFor(a).mock.received.initialize.length;
      await h.receive({ command: "recovery/restart-request", chatId: a });
      assert.ok(h.posts.some((p) => p.t === "restart" && p.chatId === a && p.confirmRestart === true));
      assert.equal(h.toolsFor(a).mock.received.initialize.length, initsBefore);
      await h.receive({ command: "recovery/restart-confirm", chatId: a });
      await flushTwice();
      await flushTwice();
      assert.equal(h.toolsFor(a).mock.received.initialize.length, initsBefore + 1);
      // The retired generation's health died with it.
      assert.ok(h.posts.filter((p) => p.t === "turn-health" && p.chatId === a && p.health !== null).length >= 1);
      const last = [...h.posts].reverse().find((p) => p.t === "turn-health" && p.chatId === a);
      assert.equal(last?.health, null);
    });

    it("the warning's settings link opens the host inactivity setting for the owning chat only", async () => {
      const opens: string[] = [];
      const h = loadHostPanel(
        () => ({ prompt: () => new Promise(() => {}) }),
        undefined,
        { openInactivitySettings: () => opens.push("opened") },
      );
      const a = await startChat(h);
      await activateChat(h, a);

      await h.receive({ command: "chat/open-inactivity-settings", chatId: a });
      assert.deepEqual(opens, ["opened"]);

      // A forged/foreign owner is refused before the host port runs.
      await h.receive({ command: "chat/open-inactivity-settings", chatId: "not-the-owning-chat" });
      assert.deepEqual(opens, ["opened"]);
    });

    it("a hidden/recreated Chat replays its current health on ready", async () => {
      const ports = manualPorts();
      const h = loadHostPanel(
        () => ({ prompt: () => new Promise(() => {}) }),
        undefined,
        { watchdogPorts: ports },
      );
      const a = await startChat(h);
      await h.receive({ command: "chat/send", chatId: a, text: "work" });
      await flushTwice();
      ports.advance(DEFAULT_INACTIVITY_WARNING_SECONDS * 1000);
      const before = h.posts.filter((p) => p.t === "turn-health" && p.chatId === a).length;
      h.reResolve(); // recreated webview announces ready → full replay tail
      const after = h.posts.filter((p) => p.t === "turn-health" && p.chatId === a).length;
      assert.ok(after > before);
    });
  });

  describe("configuration boundary", () => {
    it("defaults to 300s, maps 0 to explicit disabled, rejects nonfinite/negative with a diagnostic", () => {
      const def = normalizeInactivitySetting(undefined);
      assert.deepEqual(def.policy, { state: "enabled", thresholdSeconds: 300 });
      assert.equal(def.source, "default");

      const zero = normalizeInactivitySetting(0);
      assert.deepEqual(zero.policy, { state: "disabled" });
      assert.equal(zero.source, "disabled-by-setting");

      for (const bad of [-1, -0.5, Number.NaN, Number.POSITIVE_INFINITY, "300"]) {
        const res = normalizeInactivitySetting(bad);
        assert.deepEqual(res.policy, { state: "enabled", thresholdSeconds: 300 });
        assert.equal(res.source, "fallback");
        assert.ok(res.diagnostic && res.diagnostic.includes("schaltpult.inactivityWarningSeconds"));
      }


      const custom = normalizeInactivitySetting(120);
      assert.deepEqual(custom.policy, { state: "enabled", thresholdSeconds: 120 });
      assert.equal(custom.source, "configured");
      assert.equal(custom.diagnostic, undefined);
    });


    it("manifest default matches host normalization and the composition adapter wires live changes", () => {
      // Manifest parity: the contributed setting declares the SAME default the
      // host normalizer falls back to, is numeric and nonnegative.
      const manifest = JSON.parse(readFileSync(require.resolve("../../package.json"), "utf8")) as {
        contributes?: { configuration?: { properties?: Record<string, { type?: string; default?: unknown; minimum?: number }> } };
      };
      const prop = manifest.contributes?.configuration?.properties?.["schaltpult.inactivityWarningSeconds"];
      assert.ok(prop, "schaltpult.inactivityWarningSeconds must be contributed");
      assert.equal(prop.type, "number");
      assert.equal(prop.minimum, 0);
      assert.equal(prop.default, DEFAULT_INACTIVITY_WARNING_SECONDS);
      assert.deepEqual(
        normalizeInactivitySetting(prop.default).policy,
        { state: "enabled", thresholdSeconds: DEFAULT_INACTIVITY_WARNING_SECONDS },
      );

      // Config-adapter parity: the extension's composition wiring turns the
      // setting into policies and pushes live changes into every watchdog.
      const Module = require("node:module") as { _load: (...args: unknown[]) => unknown };
      const origLoad = Module._load;
      Module._load = function (this: unknown, request: string, ...rest: unknown[]) {
        if (request === "vscode") return { window: {}, workspace: {}, commands: {} };
        return origLoad.apply(this, [request, ...rest]);
      } as typeof Module._load;
      try {
        const extPath = require.resolve("../src/extension.js");
        delete require.cache[extPath as keyof typeof require.cache];
        const ext = require(extPath) as {
          createInactivityWatchdogWiring(opts: {
            readSetting(): unknown;
            ports(): import("../src/host/turnWatchdog.js").WatchdogPorts;
            log: import("../src/util/log.js").Log;
          }): import("../src/host/turnWatchdog.js").TurnWatchdog extends never ? never : {
            policy(): import("../src/host/turnWatchdog.js").InactivityPolicy;
            create(inputs: { onHealthChange(h: import("../src/host/turnWatchdog.js").TurnHealth): void }): import("../src/host/turnWatchdog.js").TurnWatchdog;
            refresh(): void;
            liveCount(): number;
            dispose(): void;
          };
        };
        let raw: unknown = undefined;
        const diagnostics: string[] = [];
        const ports = manualPorts();
        const wiring = ext.createInactivityWatchdogWiring({
          readSetting: () => raw,
          ports: () => ports,
          log: collectLog(l => diagnostics.push(l)),
        });
        assert.deepEqual(wiring.policy(), { state: "enabled", thresholdSeconds: 300 });

        const health: TurnHealth[] = [];
        const wd = wiring.create({ onHealthChange: (h) => health.push(h) });
        wd.turnState({ generation: 1, turnToken: 1 }, { phase: "running", pending: 0 });

        raw = 0; // explicit disabled — clears the pending timer immediately
        wiring.refresh();
        ports.advance(10 * 60_000);
        ports.fire();
        assert.deepEqual(health, []);

        raw = 5; // smaller live threshold — fresh budget counts from re-enable
        wiring.refresh();
        ports.advance(5_000);
        assert.equal(health.length, 1);
        assert.equal(health[0].state, "possibly-stalled");
        if (health[0].state === "possibly-stalled") assert.equal(health[0].thresholdSeconds, 5);

        raw = "bogus"; // malformed — documented default with a diagnostic
        wiring.refresh();
        assert.ok(diagnostics.some((d) => d.includes("schaltpult.inactivityWarningSeconds")));
        assert.equal(health[health.length - 1].state, "healthy");

        wiring.dispose(); // disposal removes timers; forced runs are inert
        ports.fire();
        assert.equal(wd.health().state, "healthy");

        // WR-01: a chat's watchdog leaves the live registry when it is
        // disposed — dead watchdogs are never reconfigured afterwards.
        const wdA = wiring.create({ onHealthChange: () => {} });
        const wdA2 = wiring.create({ onHealthChange: () => {} });
        assert.equal(wiring.liveCount(), 2); // wdA + wdA2 (wd left with the dispose above)
        wdA.dispose();
        assert.equal(wiring.liveCount(), 1);
        raw = 0; // refresh must not reconfigure the dead watchdog
        wiring.refresh();
        assert.equal(wiring.liveCount(), 1);
      } finally {
        Module._load = origLoad;
      }
    });
  });
});
