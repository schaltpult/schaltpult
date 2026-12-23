// CON-09 wiring (plan 02-02 Task 3): deactivate() must return the budget-
// capped Thenable (liveDispose → registry.shutdownAll(3000)) and degrade to a
// safe resolved Thenable when activation never assigned liveDispose.
// Registry-level budget behavior is locked by test/shutdown.test.ts.

import { noopLog } from "../src/util/log.js";
import assert from "node:assert/strict";
import type { ChildProcess } from "node:child_process";
import type { ChatAggregate, ChatAggregateDeps } from "../src/chat/chatTypes.js";
import { isAuthRequired } from "../src/util/errors.js";
import { createMockAgent, DEFAULT_INITIALIZE_RESPONSE, type MockAgentOverrides } from "./mocks/agent.js";
import { TEST_CLIENT_VERSION } from "./support/testInitialize.js";
import { connectMockAgent } from "./support/agentFixtures.js";
import { spawnAgent } from "../src/connection/spawn.js";
import type { SpawnedAgent } from "../src/connection/spawnTypes.js";
import sinon from "sinon";
import type { AcpPeer } from "../src/protocol/peer.js";
import { settle } from "./support/ticks.js";

function createVscodeStub() {
  const vscodeApi: Record<string, unknown> = {
  EventEmitter: class { event = () => ({ dispose: () => undefined }); fire() {} dispose() {} },
    ConfigurationTarget: { Global: 1 },
    workspace: {
      registerFileSystemProvider: () => ({ dispose: () => undefined }),
      onDidCloseTextDocument: () => ({ dispose: () => undefined }),
      registerTextDocumentContentProvider: () => ({ dispose: () => undefined }),
      isTrusted: true,
      workspaceFolders: undefined,
      getConfiguration: () => ({
        get: () => undefined,
        update: async () => undefined,
      }),
      onDidChangeConfiguration: () => ({ dispose: () => undefined }),
      onDidChangeWorkspaceFolders: () => ({ dispose: () => undefined }),
    },
    env: { createTelemetryLogger: () => ({ logUsage: () => undefined, logError: () => undefined }) },
    window: {
      createOutputChannel: () => ({
        appendLine: () => undefined,
        show: () => undefined,
        dispose: () => undefined,
      }),
      showWarningMessage: async () => undefined,
      showWorkspaceFolderPick: async () => undefined,
      showOpenDialog: async () => undefined,
      onDidCloseTerminal: () => ({ dispose: () => undefined }),
      registerWebviewPanelSerializer: () => ({ dispose: () => undefined }),
      registerWebviewViewProvider: () => ({ dispose: () => undefined }),
      createTreeView: () => ({ dispose: () => undefined, reveal: () => undefined, onDidCollapseElement: () => ({ dispose: () => undefined }), onDidExpandElement: () => ({ dispose: () => undefined }) }),
    },
    commands: {
      registerCommand: () => ({ dispose: () => undefined }),
      executeCommand: async () => undefined,
    },
  };
  const context = {
    subscriptions: [] as unknown[],
    extension: { packageJSON: { version: "0.0.0-test" } },
    workspaceState: { get: () => undefined, update: async () => undefined },
  };
  return { vscodeApi, context };
}

type ExtensionModule = {
  activate(context: unknown): void;
  deactivate(): Thenable<void>;
};

type PopulatedExtensionModule = ExtensionModule & {
  __chatRegistryForTest(): ReturnType<typeof import("../src/chat/chatRegistry.js").createChatRegistry> | undefined;
  __discoveryForTest(): { dispose(): Promise<void> } | undefined;
  __historyStoreForTest(): ReturnType<typeof import("../src/chat/historyStore.js").createHistoryStore> | undefined;
  __workspaceStateForTest?(): { get(key: string): unknown; update(key: string, value: unknown): Thenable<void> | void } | undefined;
};

type OwnershipSeams = PopulatedExtensionModule & {
  __processOwnershipForTest?(): { size(): number } | undefined;
  __spawnAdaptersForTest?(): {
    discovery(agentDefinition: { command: string; args?: string[] }, cwd: string): SpawnedAgent;
    chat(agentName: string, agentDefinition: { command: string; args?: string[] }, cwd: string): SpawnedAgent;
  } | undefined;
};

/** In-process chat fixture (shutdown.test.ts pattern): real ChatAggregate +
 * real SDK pair over the shared mock agent, fake kill handle — no real child
 * processes, so the AGENTS.md setup-failure kill rule cannot be violated. */
function chatFixture(chatId: string, killLog: string[], overrides: MockAgentOverrides = {}) {
  const mock = createMockAgent({ newSession: () => ({ sessionId: `sess-${chatId}` }), ...overrides });
  const handle = { killCount: 0 };
  const deps: ChatAggregateDeps = {
    spawnAgent: (() => ({
      child: {} as ChildProcess,
      exited: new Promise(() => {}),
      async kill() {
        handle.killCount++;
        killLog.push(chatId);
      },
      onStderrLine: () => {},
      onCrash: () => {},
    })) as never,
    createConnection: connectMockAgent(mock, "deactivate-test", "raw"),
    initialize: (peer: AcpPeer) => peer.initialize(),
    isAuthIntent: isAuthRequired,
    isAuthRequired,
    log: noopLog,
    emit: () => {},
    onStateChange: () => {},
  };
  return { deps, mock, handle };
}


/** Real child that ignores the ordinary SIGTERM — only force retires it. */
const RESISTANT = "process.on('SIGTERM',()=>{});console.log('ready');process.stdin.resume();setInterval(()=>{},1000)";
const COOPERATIVE = "process.stdin.resume()";
const agentDefinitionFor = (script: string) => ({ command: process.execPath, args: ["-e", script] });
const realSetTimeout = globalThis.setTimeout;

function ready(agent: SpawnedAgent): Promise<void> {
  return new Promise((resolve, reject) => {
    const stream = agent.child.stdout;
    if (!stream) { reject(new Error("child has no stdout")); return; }
    let text = "";
    const timer = realSetTimeout(() => reject(new Error("child readiness deadline exceeded")), 10_000);
    stream.on("data", (bytes: Buffer) => {
      text += bytes.toString("utf8");
      if (text.includes("ready")) { clearTimeout(timer); resolve(); }
    });
    agent.child.once("exit", (code, signal) => {
      clearTimeout(timer);
      reject(new Error(`child exited before ready (code=${String(code)} signal=${String(signal)})`));
    });
  });
}

/** Fixture backstop: force, then wait a bounded time for exit. */
async function reap(agent: SpawnedAgent): Promise<void> {
  try { agent.forceKill(); } catch { /* already gone */ }
  await Promise.race([
    agent.exited.then(() => undefined, () => undefined),
    new Promise<void>((resolve) => realSetTimeout(resolve, 3000)),
  ]);
}

async function waitFor(predicate: () => boolean, timeoutMs = 3000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error("waitFor timed out");
    await new Promise<void>((resolve) => realSetTimeout(resolve, 25));
  }
}

/** Fresh module load under the stub; activate is the caller's decision. */
function loadCompiledExtension(activate: boolean) {
  const stub = createVscodeStub();
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const Module = require("node:module") as { _load: (...args: unknown[]) => unknown };
  const origLoad = Module._load;
  Module._load = function (this: unknown, request: string, ...rest: unknown[]) {
    if (request === "vscode") return stub.vscodeApi;
    return origLoad.apply(this, [request, ...rest]);
  } as typeof Module._load;
  try {
    const extPath = require.resolve("../src/extension.js");
    const panelPath = require.resolve("../src/vscode/panel.js");
    delete require.cache[extPath as keyof typeof require.cache];
    delete require.cache[panelPath as keyof typeof require.cache];
    const panelSurfacePath = require.resolve("../src/vscode/panelSurface.js");
    delete require.cache[panelSurfacePath as keyof typeof require.cache];
    const panelCommandsPath = require.resolve("../src/vscode/panelCommands.js");
    delete require.cache[panelCommandsPath as keyof typeof require.cache];
    const ext = require(extPath) as ExtensionModule;
    if (activate) ext.activate(stub.context);
    return ext;
  } finally {
    Module._load = origLoad;
  }
}

describe("deactivate() wiring (CON-09)", () => {
  it("returns a Thenable that resolves after activate (empty-registry fast path)", async () => {
    const ext = loadCompiledExtension(true);
    const result = ext.deactivate();
    assert.ok(result && typeof (result as Promise<void>).then === "function",
      "deactivate() must return a Thenable");
    await result; // resolves without error; empty registry → fast path
  });

  it("returns a Thenable that resolves safely when activate never ran", async () => {
    const ext = loadCompiledExtension(false);
    const result = ext.deactivate();
    assert.ok(result && typeof (result as Promise<void>).then === "function",
      "deactivate() must return a Thenable even without activate");
    await result;
  });

  it("B02/A02: populated deactivate starts every owned termination before it resolves", async () => {
    const ext = loadCompiledExtension(true) as PopulatedExtensionModule;
    const registry = ext.__chatRegistryForTest();
    assert.ok(registry, "activate() must expose its registry seam");
    const killLog: string[] = [];
    const never = new Promise<unknown>(() => {});
    // Established chat on a connection advertising sessionClose whose close
    // RPC never settles — B02's worst case at the adapter level.
    const a = chatFixture("a", killLog, {
      initialize: {
        ...DEFAULT_INITIALIZE_RESPONSE,
        agentCapabilities: { sessionCapabilities: { close: {} } },
      },
      closeSession: () => never,
    });
    const aReg = registry.register({
      chatId: "a", agentName: "mock", cwd: "/ws",
      agentDefinition: { command: "mock", args: [] }, deps: a.deps,
    });
    await aReg.chat.start();
    await aReg.chat.prompt("hi");
    // Active turn + pending permission owner.
    let finishTurn!: (value: { stopReason: "end_turn" }) => void;
    const turn = new Promise<{ stopReason: "end_turn" }>((resolve) => { finishTurn = resolve; });
    const b = chatFixture("b", killLog, { prompt: () => turn });
    const bReg = registry.register({
      chatId: "b", agentName: "mock", cwd: "/ws",
      agentDefinition: { command: "mock", args: [] }, deps: b.deps,
    });
    await bReg.chat.start();
    const pending = b.mock.requestPermission({
      sessionId: "sess-b",
      toolCall: { toolCallId: "t1" },
      options: [],
    } as never);
    await settle();
    // Discovery owners: dispose() is the termination entry the extension must
    // invoke (and start) before deactivate() resolves.
    const discovery = ext.__discoveryForTest();
    assert.ok(discovery, "activate() must expose its discovery seam");
    const started: string[] = [];
    const origDispose = discovery.dispose.bind(discovery);
    discovery.dispose = async () => { started.push("discovery"); await origDispose(); };

    const done = ext.deactivate();
    assert.deepStrictEqual(killLog.slice().sort(), ["a", "b"],
      "every chat kill started synchronously inside deactivate()'s prefix — despite the unanswered close RPC");
    assert.deepStrictEqual(started, ["discovery"], "discovery termination started before deactivate resolves");
    finishTurn({ stopReason: "end_turn" }); // late turn answer after retirement — inert
    await done;
    assert.strictEqual(a.handle.killCount, 1);
    assert.strictEqual(b.handle.killCount, 1);
    assert.deepStrictEqual(await pending, { outcome: { outcome: "cancelled" } },
      "pending interaction resolved exactly-once as cancelled");
    assert.deepStrictEqual(registry.all(), [], "registry emptied");
  });

  it("B02: a failing sibling close never strands the other owned terminations", async () => {
    const ext = loadCompiledExtension(true) as PopulatedExtensionModule;
    const registry = ext.__chatRegistryForTest();
    assert.ok(registry);
    const killLog: string[] = [];
    const a = chatFixture("a", killLog);
    const aReg = registry.register({
      chatId: "a", agentName: "mock", cwd: "/ws",
      agentDefinition: { command: "mock", args: [] }, deps: a.deps,
    });
    await aReg.chat.start();
    const c = chatFixture("c", killLog);
    const cReg = registry.register({
      chatId: "c", agentName: "mock", cwd: "/ws",
      agentDefinition: { command: "mock", args: [] }, deps: c.deps,
    });
    await cReg.chat.start();
    const origClose = cReg.chat.close.bind(cReg.chat);
    cReg.chat.close = (async (reason?: unknown) => {
      await origClose(reason as never);
      throw new Error("boom");
    }) as ChatAggregate["close"];

    const done = ext.deactivate();
    assert.deepStrictEqual(killLog.slice().sort(), ["a", "c"], "both kills started synchronously");
    await done; // must resolve despite chat c's close rejecting
    assert.strictEqual(a.handle.killCount, 1, "sibling termination unaffected");
    assert.strictEqual(c.handle.killCount, 1);
    assert.deepStrictEqual(registry.all(), []);
  });

  it("A04: populated shutdown starts kills synchronously and awaits deferred storage writes under the same budget", async () => {
    const ext = loadCompiledExtension(true) as PopulatedExtensionModule;
    const workspaceState = ext.__workspaceStateForTest?.();
    assert.ok(workspaceState, "activate() must expose its workspaceState seam");
    const history = ext.__historyStoreForTest?.();
    assert.ok(history, "activate() must expose its history store seam");
    // Deferred durable write: the real Memento update hangs until released.
    const durableWrites: string[] = [];
    let release!: () => void;
    workspaceState.update = (key) => {
      durableWrites.push(key);
      return new Promise<void>((resolve) => { release = resolve; });
    };
    history.upsert({ agentName: "demo-agent", cwd: "/ws", sessionId: "s1" });

    const registry = ext.__chatRegistryForTest();
    assert.ok(registry);
    const killLog: string[] = [];
    const a = chatFixture("a", killLog);
    const aReg = registry.register({
      chatId: "a", agentName: "mock", cwd: "/ws",
      agentDefinition: { command: "mock", args: [] }, deps: a.deps,
    });
    await aReg.chat.start();

    let settled = false;
    const done = ext.deactivate().then((v: void) => { settled = true; return v; });
    assert.deepStrictEqual(killLog, ["a"],
      "kill starts synchronously — BEFORE the deferred storage await");
    assert.ok(durableWrites.includes("schaltpult.history"),
      "the final history write was queued through the deferred seam");
    await settle();
    assert.equal(settled, false,
      "deactivate must not resolve while a deferred durable write is pending (single total budget)");
    release();
    await done;
    assert.equal(a.handle.killCount, 1);
    assert.deepStrictEqual(registry.all(), []);
  });
});

// FIX-15 (A-9): one activation-owned acquisition inventory and one shared
// 3000 ms deadline. Owners are registered by the REAL production spawn
// adapters before they are returned, remain tracked after maps drop them, and
// are forced synchronously before shutdown resolves at expiry.
describe("activation-owned process shutdown (FIX-15)", () => {
  it("an owner acquired after the empty drain observation is forced before completion", async () => {
    const ext = loadCompiledExtension(true) as OwnershipSeams;
    const ownership = ext.__processOwnershipForTest!()!;
    const adapters = ext.__spawnAdaptersForTest!()!;
    const registry = ext.__chatRegistryForTest!()!;
    const shutdown = registry.shutdownAll.bind(registry);
    registry.shutdownAll = (async (...args: Parameters<typeof shutdown>) => {
      late = adapters.chat("late", agentDefinitionFor(RESISTANT), process.cwd());
      return shutdown(...args);
    }) as typeof registry.shutdownAll;
    const clock = sinon.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"], shouldClearNativeTimers: true });
    let late: SpawnedAgent | undefined;
    try {
      const done = ext.deactivate();
      assert.ok(late);
      await ready(late);
      let completed = false;
      void done.then(() => { completed = true; });
      await clock.tickAsync(2999);
      assert.strictEqual(completed, false);
      await clock.tickAsync(1);
      await done;
      assert.strictEqual((await late.exited).signal, "SIGKILL");
      await waitFor(() => ownership.size() === 0);
    } finally {
      clock.restore();
      if (late) await reap(late);
    }
  });

  it("cooperative owners retire early without force or a surviving budget timer", async () => {
    const ext = loadCompiledExtension(true) as OwnershipSeams;
    const ownership = ext.__processOwnershipForTest!()!;
    const agent = ext.__spawnAdaptersForTest!()!.discovery(agentDefinitionFor(COOPERATIVE), process.cwd());
    const clock = sinon.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"], shouldClearNativeTimers: true });
    try {
      await ext.deactivate();
      assert.notStrictEqual((await agent.exited).signal, "SIGKILL");
      await waitFor(() => ownership.size() === 0);
      assert.strictEqual(clock.countTimers(), 0);
    } finally {
      clock.restore();
      await reap(agent);
    }
  });

  it("keeps the budget alive for a detached resistant discovery owner", async () => {
    const ext = loadCompiledExtension(true) as OwnershipSeams;
    const ownership = ext.__processOwnershipForTest!()!;
    const first = ext.__spawnAdaptersForTest!()!.discovery(agentDefinitionFor(RESISTANT), process.cwd());
    const sibling = spawnAgent(agentDefinitionFor(RESISTANT), process.cwd(), { baseEnv: process.env });
    try {
      await Promise.all([ready(first), ready(sibling)]);
      const clock = sinon.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"], shouldClearNativeTimers: true });
      try {
        let completed = false;
        let exited = false;
        void first.exited.then(() => { exited = true; });
        const done = ext.deactivate().then(() => { completed = true; });
        await Promise.resolve();
        assert.strictEqual(completed, false);
        assert.strictEqual(exited, false);
        await clock.tickAsync(2999);
        assert.strictEqual(completed, false, "ordinary work must not cancel the owner deadline");
        assert.strictEqual(exited, false);
        await clock.tickAsync(1);
        await done;
        assert.strictEqual((await first.exited).signal, "SIGKILL");
        assert.doesNotThrow(() => process.kill(sibling.child.pid!, 0));
        await waitFor(() => ownership.size() === 0);
        assert.strictEqual(ownership.size(), 0);
      } finally {
        clock.restore();
      }
    } finally {
      await reap(first);
      await reap(sibling);
    }
  });

  it("both production spawn adapters register before returning; detached owners are retired by deactivate", async () => {
    const ext = loadCompiledExtension(true) as OwnershipSeams;
    const ownership = ext.__processOwnershipForTest!()!;
    const adapters = ext.__spawnAdaptersForTest!()!;
    assert.ok(ownership, "activate() must expose its acquisition inventory");
    assert.ok(adapters, "activate() must expose both production spawn adapters");
    const agentDefinition = agentDefinitionFor(COOPERATIVE);
    const discoveryAgent = adapters.discovery(agentDefinition, process.cwd());
    const chatAgent = adapters.chat("mock", agentDefinition, process.cwd());
    try {
      assert.strictEqual(ownership.size(), 2, "both adapters registered their owner before returning");
      assert.strictEqual(
        ext.__chatRegistryForTest?.()?.all().length,
        0,
        "no chat-map entry references the raw acquisition — inventory is the authority",
      );
      await ext.deactivate();
      await Promise.all([discoveryAgent.exited, chatAgent.exited]);
      await waitFor(() => ownership.size() === 0);
      assert.strictEqual(ownership.size(), 0, "released on actual retirement, not on map removal");
    } finally {
      await reap(discoveryAgent);
      await reap(chatAgent);
    }
  });

  it("repeated deactivate joins one published shutdown completion", async () => {
    const ext = loadCompiledExtension(true);
    const first = ext.deactivate();
    const second = ext.deactivate();
    assert.strictEqual(first, second, "reentrant shutdown shares the one completion");
    await first;
  });

  it("generation replacement releases only the retired owner; the successor stays tracked", async () => {
    const ext = loadCompiledExtension(true) as OwnershipSeams;
    const ownership = ext.__processOwnershipForTest!()!;
    const chatSpawn = ext.__spawnAdaptersForTest!()!.chat;
    const first = chatSpawn("mock", agentDefinitionFor(COOPERATIVE), process.cwd());
    try {
      await first.kill();
      await first.exited;
      await waitFor(() => ownership.size() === 0);
      const successor = chatSpawn("mock", agentDefinitionFor(COOPERATIVE), process.cwd());
      try {
        assert.strictEqual(ownership.size(), 1, "the successor acquisition is tracked");
        await ext.deactivate();
        await successor.exited;
      } finally {
        await reap(successor);
      }
    } finally {
      await reap(first);
    }
  });

  it("shared expiry forces detached owners before resolving; a non-owned sibling survives", async () => {
    const ext = loadCompiledExtension(true) as OwnershipSeams;
    const ownership = ext.__processOwnershipForTest!()!;
    const adapters = ext.__spawnAdaptersForTest!()!;
    const first = adapters.discovery(agentDefinitionFor(RESISTANT), process.cwd());
    const sibling = spawnAgent(agentDefinitionFor(RESISTANT), process.cwd(), { baseEnv: process.env });
    await Promise.all([ready(first), ready(sibling)]);
    // Hold the ordinary path past the total budget with a real durable write.
    const workspaceState = ext.__workspaceStateForTest!()!;
    const history = ext.__historyStoreForTest!()!;
    let releaseDurable!: () => void;
    workspaceState.update = () => new Promise<void>((resolve) => { releaseDurable = resolve; });
    history.upsert({ agentName: "demo-agent", cwd: "/ws", sessionId: "s1" });

    const clock = sinon.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"], shouldClearNativeTimers: true });
    let second: SpawnedAgent | undefined;
    try {
      let firstExited = false;
      void first.exited.then(() => { firstExited = true; });
      const done = ext.deactivate();
      // Acquisition during shutdown must still be forced at expiry.
      second = adapters.chat("mock", agentDefinitionFor(RESISTANT), process.cwd());
      await ready(second);
      const secondAgent = second;
      let secondExited = false;
      void secondAgent.exited.then(() => { secondExited = true; });

      await clock.tickAsync(2999);
      assert.strictEqual(firstExited, false, "no force before the shared 3000 ms deadline");
      assert.strictEqual(secondExited, false);
      assert.strictEqual(
        process.kill(sibling.child.pid!, 0),
        true,
        "a non-owned sibling is untouched by the ordinary kill prefix",
      );

      await clock.tickAsync(1);
      await done;
      const [exitA, exitB] = await Promise.all([first.exited, secondAgent.exited]);
      assert.strictEqual(exitA.signal, "SIGKILL", "TERM-resistant owner retired by the force sweep");
      assert.strictEqual(exitB.signal, "SIGKILL", "owner acquired during shutdown was forced too");
      assert.strictEqual(
        process.kill(sibling.child.pid!, 0),
        true,
        "the non-owned sibling survives the force sweep",
      );
    } finally {
      clock.restore();
      releaseDurable?.();
      await reap(first);
      if (second !== undefined) await reap(second);
      await reap(sibling);
    }
  });

  it("an owner already retiring behind an unanswered optional close is forced at expiry", async () => {
    const ext = loadCompiledExtension(true) as OwnershipSeams;
    const registry = ext.__chatRegistryForTest!()!;
    const owner = ext.__spawnAdaptersForTest!()!.chat("mock", agentDefinitionFor(RESISTANT), process.cwd());
    await ready(owner);
    const never = new Promise<unknown>(() => {});
    const fixture = chatFixture("retiring", [], {
      initialize: {
        ...DEFAULT_INITIALIZE_RESPONSE,
        agentCapabilities: { sessionCapabilities: { close: {} } },
      },
      closeSession: () => never,
    });
    const deps = { ...fixture.deps, spawnAgent: () => owner };
    const { chat } = registry.register({
      chatId: "retiring", agentName: "mock", cwd: "/ws",
      agentDefinition: { command: "mock", args: [] }, deps,
    });
    await chat.start();
    await chat.prompt("hi");

    const clock = sinon.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"], shouldClearNativeTimers: true });
    try {
      // Interactive close: retirement waits on the never-settling session/close.
      void chat.close();
      await settle();
      const done = ext.deactivate();
      await clock.tickAsync(2999);
      await clock.tickAsync(1);
      await done;
      const exit = await owner.exited;
      assert.strictEqual(exit.signal, "SIGKILL", "pending optional close never blocks shutdown force");
    } finally {
      clock.restore();
      await reap(owner);
    }
  });
});
