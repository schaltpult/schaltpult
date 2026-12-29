// CON-09: bounded 3 s parallel shutdown of all chats — budget, parallelism,
// completeness (disposed + pending interactions cancelled), empty registry.
// Real ChatAggregates over an in-process SDK pair with fake kill handles
// (the Phase 1 D-13 argv/observer pattern; no real processes here).

import assert from "node:assert";
import { deliverV1 } from "./support/v1Updates.js";
import {
  client,
  methods,
  type ClientConnection,
  type RequestPermissionResponse,
} from "@agentclientprotocol/sdk/unstable";
import type { ChildProcess } from "node:child_process";
import sinon from "sinon";
import { createChatRegistry } from "../src/chat/chatRegistry.js";
import type { ChatAggregate, ChatAggregateDeps, ChatConnection, ChatHooks } from "../src/chat/chatTypes.js";
import { isAuthRequired } from "../src/util/errors.js";
import { createMockAgent, DEFAULT_INITIALIZE_RESPONSE, type MockAgentOverrides } from "./mocks/agent.js";
import { TEST_CLIENT_VERSION, testV1Connection } from "./support/testInitialize.js";
import type { AcpPeer } from "../src/protocol/peer.js";
import { noopLog } from "../src/util/log.js";
import { createHistoryStore, HISTORY_STORAGE_KEY } from "../src/chat/historyStore.js";
import { createShutdown, resetShutdownCompletion } from "../src/vscode/shutdown.js";
import { createVersionedStores } from "../src/vscode/versionedStores.js";
import { fakeSpawned } from "./support/fakeSpawned.js";
import { permissionRequest } from "./support/sessionUpdates.js";
import { settle } from "./support/ticks.js";
import type { ProcessOwnership } from "../src/host/processOwnership.js";

type KillHandle = { killCount: number };

/** In-process fixture: real ChatAggregate + real SDK pair, fake kill handle. */
function chatFixture(
  chatId: string,
  killLog: string[],
  hangKill: boolean,
  killDelayMs = 0,
  opts: {
    overrides?: MockAgentOverrides;
    onRetire?: () => void;
    onSettled?: () => void;
    kill?: () => Promise<void>;
  } = {},
) {
  const mock = createMockAgent({
    newSession: () => ({ sessionId: `sess-${chatId}` }),
    ...opts.overrides,
  });
  const handle: KillHandle = { killCount: 0 };
  const deps: ChatAggregateDeps = {
    spawnAgent: () => fakeSpawned({
      onKill: () => {
        handle.killCount++;
        killLog.push(chatId);
      },
      kill: opts.kill ?? (() => {
        if (hangKill) return new Promise<void>(() => {});
        if (killDelayMs > 0) return new Promise<void>((r) => setTimeout(r, killDelayMs));
        return undefined;
      }),
      // Required force signature ahead of the public contract (28-05); force
      // shares the double's termination record.
      onForceKill: () => {
        handle.killCount++;
        killLog.push(chatId);
      },
    }),
    createConnection: (_child: ChildProcess, hooks: ChatHooks): ChatConnection => {
      const app = client({ name: "shutdown-test" })
        .onNotification(methods.client.session.update, (ctx) => deliverV1(hooks, ctx.params))
        .onRequest(methods.client.session.requestPermission, (ctx) =>
          new Promise((resolve) => {
            hooks.openRequest<RequestPermissionResponse>(String(ctx.requestId), {
              responder: { respond: (r) => resolve(r), respondWithError: (e) => resolve(e as unknown as RequestPermissionResponse) },
              cancelledResult: { outcome: { outcome: "cancelled" } },
              signal: ctx.signal,
              onAbort: "cancelled",
              onSettled: () => opts.onSettled?.(),
            });
          }),
        );
      const conn: ClientConnection = app.connect(mock.app);
      return testV1Connection(conn);
    },
    initialize: (peer: AcpPeer) => peer.initialize(),
    isAuthIntent: isAuthRequired,
    isAuthRequired,
    onGenerationRetire: opts.onRetire ? () => opts.onRetire!() : undefined,
    log: noopLog,
    emit: () => {},
    onStateChange: () => {},
  };
  return { deps, mock, handle };
}

type RegisterChatOptions = Parameters<typeof chatFixture>[4] & {
  hangKill?: boolean;
  killDelayMs?: number;
};

function registerChat(
  registry: ReturnType<typeof createChatRegistry>,
  chatId: string,
  killLog: string[],
  opts: RegisterChatOptions = {},
): ReturnType<typeof chatFixture> & { chat: ChatAggregate } {
  const { hangKill = false, killDelayMs = 0, ...fixtureOptions } = opts;
  const f = chatFixture(chatId, killLog, hangKill, killDelayMs, fixtureOptions);
  const { chat } = registry.register({
    chatId, agentName: "mock", cwd: "/ws",
    agentDefinition: { command: "mock", args: [] }, deps: f.deps,
  });
  return { ...f, chat };
}

function registerStartedChat(
  registry: ReturnType<typeof createChatRegistry>,
  chatId: string,
  killLog: string[],
  hangKill = false,
): ReturnType<typeof chatFixture> & { chat: ChatAggregate } {
  const f = registerChat(registry, chatId, killLog, { hangKill });
  void f.chat.start();
  return f;
}

function idleOwnership(): ProcessOwnership {
  return {
    acquire: () => {},
    release: () => {},
    size: () => 0,
    settled: async () => {},
    killAll: () => {},
    forceAll: () => {},
  };
}

describe("shutdownAll (CON-09)", () => {
  it("N chats whose kills each take 5 s: resolves within the 3 s budget with all teardowns already started (fake timers)", async () => {
    const registry = createChatRegistry();
    const killLog: string[] = [];
    const chats = ["a", "b", "c"].map((id) => registerStartedChat(registry, id, killLog, true));
    await settle();

    const clock = sinon.useFakeTimers();
    try {
      const done = registry.shutdownAll(3000);
      await clock.tickAsync(0); // flush the pre-kill immediates
      assert.deepStrictEqual(killLog.sort(), ["a", "b", "c"], "every teardown started before the budget elapsed (parallel)");
      await clock.tickAsync(3000);
      await done;
      assert.strictEqual(clock.now, 3000, "resolved exactly at the budget, not at 5 s+ per kill");
    } finally {
      clock.restore();
    }
    assert.deepStrictEqual(registry.all(), [], "registry emptied regardless of pending kills");
    for (const c of chats) assert.strictEqual(c.handle.killCount, 1, "each kill invoked exactly once");
  });

  it("all chats end disposed; pending interactions resolve as cancelled; no leaked resolvers", async () => {
    const registry = createChatRegistry();
    const killLog: string[] = [];
    const a = registerStartedChat(registry, "a", killLog);
    const b = registerStartedChat(registry, "b", killLog);
    await settle();

    // A pending agent→client permission request must settle as cancelled.
    const pending = a.mock.requestPermission(permissionRequest("sess-a", { options: [] }));
    await settle();

    await registry.shutdownAll(3000);
    await settle();

    assert.strictEqual(a.chat.state().lifecycle.phase, "closed");
    assert.strictEqual(b.chat.state().lifecycle.phase, "closed");
    assert.strictEqual(a.handle.killCount, 1);
    assert.strictEqual(b.handle.killCount, 1);
    const answer = await pending;
    assert.deepStrictEqual(answer, { outcome: { outcome: "cancelled" } }, "tracked request resolved cancelled, not left hanging");
    assert.deepStrictEqual(registry.all(), []);
  });

  it("shutdownAll on an empty registry resolves immediately", async () => {
    const registry = createChatRegistry();
    const changes: unknown[] = [];
    registry.onChatsChange((c) => changes.push(c));
    const t0 = Date.now();
    await registry.shutdownAll(3000);
    assert.ok(Date.now() - t0 < 100, "no budget wait when there is nothing to close");
    assert.deepStrictEqual(changes, [], "no spurious change events");
  });

  it("a rejecting close never rejects the sweep; the emptied registry is still announced", async () => {
    const registry = createChatRegistry();
    const killLog: string[] = [];
    const { chat } = registerStartedChat(registry, "a", killLog);
    await settle();
    const changes: { entries: unknown[]; focusedId: string | undefined }[] = [];
    registry.onChatsChange((c) => changes.push({ entries: c.entries, focusedId: c.focusedId }));
    const origClose = chat.close.bind(chat);
    chat.close = async () => {
      await origClose();
      throw new Error("boom");
    };

    await registry.shutdownAll(3000);

    assert.deepStrictEqual(registry.all(), [], "registry emptied despite the close failure");
    assert.ok(
      changes.some((c) => c.entries.length === 0),
      "listeners observe the emptied registry even without a focused chat",
    );
  });

  it("B02: an advertised, never-settling session/close cannot delay shutdown kill initiation", async () => {
    const registry = createChatRegistry();
    const killLog: string[] = [];
    const never = new Promise<unknown>(() => {});
    const f = registerChat(registry, "a", killLog, {
      overrides: {
        initialize: {
          ...DEFAULT_INITIALIZE_RESPONSE,
          agentCapabilities: { sessionCapabilities: { close: {} } },
        },
        closeSession: () => never,
      },
    });
    await f.chat.start();
    await f.chat.prompt("hi"); // establish the session the close RPC would target

    const clock = sinon.useFakeTimers();
    try {
      const done = registry.shutdownAll(3000);
      await clock.tickAsync(0); // flush immediates only — no budget time
      assert.deepStrictEqual(killLog, ["a"], "kill initiated synchronously, before any flush/close-RPC await");
      assert.deepStrictEqual(f.mock.received.close, [], "shutdown skips the optional session/close RPC entirely (B02)");
      await clock.tickAsync(3000);
      await done;
      assert.strictEqual(f.handle.killCount, 1, "exactly one kill");
    } finally {
      clock.restore();
    }
  });

  it("A02: duplicate and reentrant shutdown return one completion with exactly one kill", async () => {
    const registry = createChatRegistry();
    const killLog: string[] = [];
    const holder: { chat?: ChatAggregate } = {};
    const f = registerChat(registry, "a", killLog, {
      // Reenter close() from inside revoke — the retirement completion must
      // already be published, so the reentrant call joins it (one kill).
      onRetire: () => { void holder.chat?.close("shutdown"); },
    });
    holder.chat = f.chat;
    await f.chat.start();

    const first = f.chat.close("shutdown");
    const again = f.chat.close();
    assert.strictEqual(again, first, "duplicate shutdown shares the one completion");
    await Promise.all([first, again]);
    assert.strictEqual(f.handle.killCount, 1, "reentrant retirement joined — exactly one kill");
    assert.deepStrictEqual(killLog, ["a"]);
    assert.strictEqual(f.chat.state().lifecycle.phase, "closed");
  });

  it("A02: retirement stays tracked after the registry entry is gone (kill settles later)", async () => {
    const registry = createChatRegistry();
    const killLog: string[] = [];
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const f = registerChat(registry, "a", killLog, { kill: () => gate });
    const { chat } = f;
    await chat.start();

    const clock = sinon.useFakeTimers();
    let late: Promise<void>;
    try {
      const done = registry.shutdownAll(3000);
      await clock.tickAsync(0);
      assert.deepStrictEqual(killLog, ["a"], "kill started before the budget elapsed");
      await clock.tickAsync(3000);
      await done; // budget resolved while the kill is still pending
      assert.deepStrictEqual(registry.all(), [], "registry emptied immediately");
      late = chat.close(); // the aggregate still owns the tracked retirement
    } finally {
      clock.restore();
    }
    release();
    await late; // completes exactly when the kill settles — never dropped
    assert.strictEqual(f.handle.killCount, 1);
  });

  it("A02: retired callbacks lose authority before teardown dismissals execute", async () => {
    const registry = createChatRegistry();
    const events: string[] = [];
    const f = registerChat(registry, "a", [], {
      onRetire: () => events.push("revoke"),
      onSettled: () => events.push("settled"),
    });
    await f.chat.start();
    const pending = f.mock.requestPermission(permissionRequest("sess-a", { options: [] }));
    await settle();

    await registry.shutdownAll(3000);
    await settle();

    assert.deepStrictEqual(events, ["revoke"], "authority revoked first; the retired owner's onSettled never runs");
    assert.deepStrictEqual(await pending, { outcome: { outcome: "cancelled" } });
  });
});

// FIX-15 (A-9)/T-28-08: the registry's production shutdown policy awaits real
// retirement and owns no timer. Stand-alone numeric callers keep a bounded,
// referenced wait whose timer is cleared when ordinary work wins — so a nested
// registry race can never resolve the extension's effective total budget
// without the activation's force sweep.
describe("shutdownAll policy (FIX-15)", () => {

  it("await-retirement creates no budget timer (fake clock cannot end it early)", async () => {
    const registry = createChatRegistry();
    const killLog: string[] = [];
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const f = registerChat(registry, "a", killLog, { kill: () => gate });
    await f.chat.start();

    const clock = sinon.useFakeTimers();
    try {
      let settled = false;
      const done = registry.shutdownAll({ kind: "await-retirement" }).then(() => { settled = true; });
      await clock.tickAsync(60_000);
      assert.strictEqual(settled, false, "no timer may resolve await-retirement");
      release();
      await done;
    } finally {
      clock.restore();
    }
  });

  it("numeric policy keeps a bounded referenced timer and clears it when the sweep wins", async () => {
    const registry = createChatRegistry();
    const killLog: string[] = [];
    registerStartedChat(registry, "a", killLog);
    await settle();

    const clock = sinon.useFakeTimers();
    try {
      const done = registry.shutdownAll(60_000);
      await clock.runAllAsync();
      await done;
      assert.strictEqual(clock.countTimers(), 0, "the budget timer is cleared once the sweep won");
    } finally {
      clock.restore();
    }
  });

  it("numeric policy resolves at its budget when a stalled sweep never retires", async () => {
    const registry = createChatRegistry();
    const killLog: string[] = [];
    const never = new Promise<void>(() => {});
    const f = registerChat(registry, "a", killLog, { kill: () => never });
    await f.chat.start();
    await settle();

    const clock = sinon.useFakeTimers();
    try {
      let settled = false;
      const done = registry.shutdownAll(1_000).then(() => { settled = true; });
      await clock.tickAsync(0);
      assert.ok(clock.countTimers() > 0, "a referenced budget timer is pending while the sweep stalls");
      await clock.tickAsync(1_000);
      await done;
      assert.strictEqual(settled, true, "the bounded wait resolves at the budget");
    } finally {
      clock.restore();
    }
  });
});

describe("extension shutdown: history", () => {
  it("activity recorded while the chats close is saved before shutdown completes", async () => {
    const saved = new Map<string, unknown>();
    const historyStore = createHistoryStore(
      { get: (key) => saved.get(key), update: (key, value) => { saved.set(key, value); } },
      { flushMs: 60_000 },
    );
    const flushed = { flush: async () => {}, latch: () => {} };
    resetShutdownCompletion();
    try {
      await createShutdown({
        ownership: idleOwnership(),
        discovery: { dispose: async () => {} },
        registry: {
          shutdownAll: async () => {
            await settle();
            historyStore.upsert({ agentName: "mock", cwd: "/ws", sessionId: "late" });
          },
        },
        stores: createVersionedStores({
          history: historyStore,
          unsent: { ...flushed, close: async () => {} },
          capabilityCache: flushed,
          optionsCache: flushed,
          modelFavorites: flushed,
          promptHistory: flushed,
          savedPrompts: flushed,
          permissionRules: flushed,
          commandsCache: flushed,
          consent: flushed,
          displayModes: { latch: () => {} },
          location: { latch: () => {} },
          panel: { flushMessageDismissals: async () => {}, latchMessageDismissals: () => {} },
        }),
        log: noopLog,
      })();
    } finally {
      resetShutdownCompletion();
    }
    const stored = saved.get(HISTORY_STORAGE_KEY) as { entries: { sessionId: string }[] } | undefined;
    assert.deepStrictEqual(stored?.entries.map((entry) => entry.sessionId), ["late"]);
  });
});
