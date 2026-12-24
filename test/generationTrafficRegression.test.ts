import { noopLog } from "../src/util/log.js";
import { testV1Peer } from "./support/testInitialize.js";
import assert from "node:assert/strict";
import type { ChildProcess } from "node:child_process";
import { PassThrough } from "node:stream";
import type { ClientConnection } from "@agentclientprotocol/sdk/unstable";
import { createChatAggregate } from "../src/chat/chatAggregate.js";
import type { ChatAggregateDeps, ChatHooks } from "../src/chat/chatTypes.js";
import type { SpawnedAgent, CrashInfo } from "../src/connection/spawnTypes.js";
import type { InitializeResult } from "../src/connection/initializeTypes.js";
import { createAuthController } from "../src/connection/authController.js";
import { deferred } from "./support/deferred.js";
import { tick } from "./support/ticks.js";

const init = (name: string) => ({ authMethods: [{ id: name, name }], agentInfo: { name }, protocolVersion: 1 } as InitializeResult);
const update = { sessionId: "same", update: { sessionUpdate: "agent_message_chunk", messageId: "same", content: { type: "text", text: "retired" } } };

function fixture() {
  const owners: Array<{
    hooks: ChatHooks; stderr: (line: string) => void; crash: (info: CrashInfo) => void;
    handshake: ReturnType<typeof deferred<InitializeResult>>; kill: ReturnType<typeof deferred<void>>;
    kills: number; closes: number; request: (method: string) => Promise<unknown>;
  }> = [];
  const events: unknown[] = [];
  const deps: ChatAggregateDeps = {
    spawnAgent: () => {
      const owner = { hooks: undefined as unknown as ChatHooks, stderr: (_: string) => {}, crash: (_: CrashInfo) => {},
        handshake: deferred<InitializeResult>(), kill: deferred<void>(), kills: 0, closes: 0,
        request: async (method: string): Promise<unknown> => method === "session/new" ? { sessionId: "same" } : { stopReason: "end_turn" } };
      owners.push(owner);
      return {
        child: {} as ChildProcess,
        mechanism: "posix" as const,
        exited: new Promise<never>(() => {}),
        kill: () => { owner.kills++; return owner.kill.promise; },
        // Required force signature ahead of the public contract (28-05).
        forceKill: () => { owner.kills++; },
        onStderrLine: (cb) => { owner.stderr = cb; }, onCrash: (cb) => { owner.crash = cb; },
      } satisfies SpawnedAgent & { forceKill(): void };
    },
    createConnection: (_, hooks) => {
      const owner = owners[owners.length - 1]; owner.hooks = hooks;
      return { peer: testV1Peer({ agent: { request: (method: string) => owner.request(method), notify: () => {} } } as unknown as ClientConnection),
        close: () => { owner.closes++; } };
    },
    initialize: () => owners[owners.length - 1].handshake.promise,
    isAuthIntent: () => true,
    isAuthRequired: () => true, onRpcError: (e) => events.push(e), log: noopLog,
    emit: (e) => events.push(e), onStateChange: (s) => events.push(s),
  };
  const chat = createChatAggregate({ chatId: "chat-a", cwd: "/ws", agentDefinition: { command: "mock" }, deps });
  async function start() { const p = chat.start(); owners[0].handshake.resolve(init("old")); await p; }
  async function replace() {
    const p = chat.reconnect(); owners[0].kill.resolve(); await tick(); await tick();
    owners[1].handshake.resolve(init("new")); await p;
  }
  async function cleanup() { owners.forEach((o) => { o.kill.resolve(); o.handshake.resolve(init("cleanup")); }); await chat.dispose(); }
  return { chat, owners, events, start, replace, cleanup, deps };
}

describe("T-2-14 generation ownership", () => {
  for (const callback of ["stderr", "crash", "update"] as const) {
    it(`retired ${callback} cannot mutate a replacement with duplicate session IDs`, async () => {
      const f = fixture();
      try {
        await f.start(); await f.replace(); await f.chat.prompt("bind same session");
        const before = { state: f.chat.state(), snapshot: f.chat.snapshot(), events: f.events.length, kills: f.owners[1].kills };
        if (callback === "stderr") f.owners[0].stderr("retired");
        if (callback === "crash") f.owners[0].crash({ code: 1, signal: null, stderr: "retired" });
        if (callback === "update") f.owners[0].hooks.onUpdate(update);
        assert.deepStrictEqual({ state: f.chat.state(), snapshot: f.chat.snapshot(), events: f.events.length, kills: f.owners[1].kills }, before,
          "retired callback must not mutate replacement");
      } finally { await f.cleanup(); }
    });
  }
  for (const outcome of ["success", "rejection"] as const) {
    it(`late initialization ${outcome} cannot bind auth or retire replacement`, async () => {
      const f = fixture(); const first = f.chat.start().catch(() => {});
      try {
        await f.replace();
        const before = { state: f.chat.state(), auth: f.chat.authMethods(), events: f.events.length, kills: f.owners[1].kills, closes: f.owners[1].closes };
        if (outcome === "success") f.owners[0].handshake.resolve(init("retired"));
        else f.owners[0].handshake.reject(new Error("retired initialize"));
        f.owners[1].kill.resolve(); await first;
        assert.deepStrictEqual({ state: f.chat.state(), auth: f.chat.authMethods(), events: f.events.length, kills: f.owners[1].kills, closes: f.owners[1].closes }, before,
          "retired initialization must not change replacement");
      } finally { await f.cleanup(); }
    });
  }
  it("close during deferred reconnect retirement cannot spawn again", async () => {
    const f = fixture(); await f.start();
    const reconnect = f.chat.reconnect(); await tick(); const close = f.chat.close();
    f.owners[0].kill.resolve(); await tick(); await tick();
    f.owners.forEach((o) => { o.handshake.resolve(init("late")); o.kill.resolve(); });
    await Promise.all([reconnect, close]);
    assert.equal(f.owners.length, 1, "close must prevent post-retirement spawn");
    await f.cleanup();
  });
  it("retired inbound request settles only its supplied responder, not a duplicate current ID", async () => {
    const f = fixture();
    try {
      await f.start(); await f.replace();
      let currentResponses = 0, oldResponses = 0, oldCallbacks = 0;
      const current = f.owners[1].hooks.trackAgentRequest("same", { responder: { respond: () => currentResponses++, respondWithError: () => currentResponses++ }, cancelledResult: "cancelled" });
      const before = f.events.length;
      const retired = f.owners[0].hooks.trackAgentRequest("same", { responder: { respond: (r) => { assert.equal(r, "cancelled"); oldResponses++; }, respondWithError: () => oldResponses++ }, cancelledResult: "cancelled", onSettled: () => oldCallbacks++, onDismiss: () => oldCallbacks++ });
      assert.equal(oldResponses, 1, "retired responder must settle itself once");
      assert.equal(retired.settled, true); assert.notEqual(retired, current);
      assert.equal(oldCallbacks, 0); assert.equal(f.events.length, before); assert.equal(currentResponses, 0);
      assert.equal(retired.resolveOnce({ kind: "cancelled" }), false);
      current.resolveOnce({ kind: "result", result: "allowed" }); assert.equal(currentResponses, 1);
    } finally { await f.cleanup(); }
  });
  it("overlapping reconnects reserve ownership before awaits and retire only captured resources", async () => {
    const f = fixture(); await f.start();
    try {
      const first = f.chat.reconnect(); await tick();
      const second = f.chat.reconnect(); await tick(); await tick();
      assert.equal(f.owners.length, 2);
      f.owners[1].handshake.resolve(init("winner")); await second;
      f.owners[0].kill.resolve(); await first;
      assert.equal(f.owners.length, 2, "superseded reservation cannot spawn");
      assert.equal(f.owners[0].kills, 1); assert.equal(f.owners[0].closes, 1);
      assert.equal(f.owners[1].kills, 0); assert.equal(f.owners[1].closes, 0);
      assert.equal(f.chat.authMethods()[0].id, "winner");
      await f.chat.prompt("fresh generation remains usable");
    } finally { await f.cleanup(); }
  });
  it("active-turn close invalidates all callbacks and auth events before its first await", async () => {
    const f = fixture(); await f.start();
    const result = deferred<unknown>();
    f.owners[0].request = async (method) => method === "session/new" ? { sessionId: "same" } : result.promise;
    const prompt = f.chat.prompt("active"); await tick();
    const close = f.chat.close();
    const before = { snapshot: f.chat.snapshot(), state: f.chat.state(), events: f.events.length };
    f.owners[0].stderr("late"); f.owners[0].crash({ code: 1, signal: null, stderr: "late" });
    f.owners[0].hooks.onUpdate(update);
    f.chat.applyAuthEvent({ type: "authInitiated" });
    result.resolve({ stopReason: "end_turn" }); await prompt;
    assert.deepStrictEqual({ snapshot: f.chat.snapshot(), state: f.chat.state(), events: f.events.length }, before);
    await assert.rejects(f.chat.reconnect(), /disposed/);
    f.owners[0].kill.resolve(); await close; await f.cleanup();
    assert.equal(f.owners.length, 1); assert.equal(f.owners[0].kills, 1);
  });
  for (const outcome of ["success", "rejection"] as const) {
    it(`retired authentication ${outcome} is inert`, async () => {
      const f = fixture(); await f.start();
      try {
        const auth = deferred<unknown>(); f.owners[0].request = () => auth.promise;
        const pending = f.chat.authenticate("old"); await f.replace();
        const before = { state: f.chat.state(), auth: f.chat.authMethods(), events: f.events.length };
        if (outcome === "success") auth.resolve({}); else auth.reject(new Error("old auth"));
        await pending;
        assert.deepStrictEqual({ state: f.chat.state(), auth: f.chat.authMethods(), events: f.events.length }, before);
      } finally { await f.cleanup(); }
    });
  }
  it("retirement settlement/dismissal callbacks cannot mutate replacement state", async () => {
    const f = fixture(); await f.start();
    try {
      let responses = 0, callbacks = 0;
      const old = f.owners[0].hooks.trackAgentRequest("same", {
        responder: { respond: () => responses++, respondWithError: () => responses++ }, cancelledResult: "cancelled",
        onSettled: () => { callbacks++; f.chat.applyAuthEvent({ type: "authInitiated" }); }, onDismiss: () => callbacks++,
      });
      await f.replace();
      assert.equal(responses, 1); assert.equal(callbacks, 0); assert.equal(old.settled, true);
      assert.equal(f.chat.state().lifecycle.phase, "ready");
      const live = f.owners[1].hooks.trackAgentRequest("same", { responder: { respond: () => responses++, respondWithError: () => responses++ }, cancelledResult: "cancelled" });
      assert.equal(live.settled, false); live.resolveOnce({ kind: "result", result: "yes" });
      assert.equal(responses, 2);
    } finally { await f.cleanup(); }
  });
  it("late auth-controller completion cannot dispatch success into a replacement generation", async () => {
    const f = fixture(); await f.start();
    try {
      const auth = deferred<unknown>(); f.owners[0].request = () => auth.promise;
      const controller = createAuthController({ isAuthIntent: () => true, log: noopLog,
        createTerminal: () => { throw new Error("agent auth only"); }, onDidCloseTerminal() {}, captureShellEnv: () => ({}) });
      f.deps.onGenerationRetire = (identity) => controller.retire(identity.chatId);
      controller.notifyRpcError({ chatId: "chat-a", cwd: "/ws", agentDefinition: { command: "mock" },
        authMethods: [{ id: "old", name: "old", type: "agent" }], authenticate: f.chat.authenticate,
        applyAuthEvent: f.chat.applyAuthEvent, reconnect: f.chat.reconnect, close: f.chat.close }, new Error("auth"));
      await f.replace(); const before = f.events.length;
      auth.resolve({}); await tick(); await tick();
      assert.equal(f.events.length, before, "retired auth flow must not dispatch into replacement");
    } finally { await f.cleanup(); }
  });
});

// Capture the real activate-created host factory; only the editor/panel and OS launch are replaced.
function production() {
  const lines = new Map<string, string[]>();
  const settings = { logTraffic: true };
  let configCallback!: (event: { affectsConfiguration(key: string): boolean }) => void;
  let hostFactory!: () => Omit<ChatAggregateDeps, "emit" | "onStateChange">;
  const children: Array<{ child: ChildProcess; stdin: PassThrough; stdout: PassThrough }> = [];
  const vscode = {
    EventEmitter: class { event = () => ({ dispose: () => undefined }); fire() {} dispose() {} },
    languages: { registerCodeActionsProvider: () => ({ dispose() {} }) },
    CodeActionKind: { QuickFix: "quickfix" },
    workspace: { isTrusted: true, getConfiguration: () => ({ get: (key: string) => key === "logTraffic" ? settings.logTraffic : undefined }),
      registerFileSystemProvider: () => ({ dispose: () => undefined }),
      onDidCloseTextDocument: () => ({ dispose: () => undefined }),
      registerTextDocumentContentProvider: () => ({ dispose: () => undefined }),
      onDidChangeConfiguration: (cb: typeof configCallback) => { configCallback = cb; return { dispose() {} }; }, onDidChangeWorkspaceFolders: () => ({ dispose() {} }) },
    env: { createTelemetryLogger: () => ({ logUsage: () => undefined, logError: () => undefined }) },
    window: { createOutputChannel: (name: string) => { const own: string[] = []; lines.set(name, own); return { appendLine: (line: string) => own.push(line) }; },
      registerWebviewPanelSerializer: () => ({ dispose: () => undefined }),
      registerWebviewViewProvider: () => ({ dispose() {} }),
      onDidCloseTerminal: () => ({ dispose: () => undefined }),
      createTreeView: () => ({ dispose: () => undefined, reveal: () => undefined, onDidCollapseElement: () => ({ dispose: () => undefined }), onDidExpandElement: () => ({ dispose: () => undefined }) }) },
    commands: { registerCommand: () => ({ dispose() {} }), executeCommand: async () => {} },
  };
  const Module = require("node:module") as { _load: (...args: unknown[]) => unknown };
  const original = Module._load;
  const extensionPath = require.resolve("../src/extension.js");
  delete require.cache[extensionPath];
  Module._load = function (this: unknown, request: unknown, ...args: unknown[]) {
    if (request === "vscode") return vscode;
    if (request === "./application/chatApplication.js") {
      const real = original.apply(this, [request, ...args]) as {
        createChatApplication(d: { createHostDeps: typeof hostFactory }): unknown;
      };
      return {
        ...real,
        createChatApplication: (d: { createHostDeps: typeof hostFactory }) => {
          hostFactory = d.createHostDeps;
          return real.createChatApplication(d);
        },
      };
    }
    if (request === "./vscode/panel.js") return { PANEL_VIEW_ID: "panel", createPanel: () => ({
      overviewPort: {
                subscribe: () => () => undefined,
                snapshot: () => ({ overviewRev: 0, selection: { t: "none" }, cards: [], counts: { open: 0 } }),
                openChatIds: () => [],
                restartOfferedChatIds: () => [],
                childIdsByChat: () => ({}),
                childIntents: {
                  select: () => undefined,
                  toggleExpand: () => undefined,
                  toggleIdleGroup: () => undefined,
                  cancel: () => undefined,
                },
                actions: {
                  start: () => undefined,
                  find: () => undefined,
                  nextInput: () => undefined,
                  rename: () => undefined,
                  cancelTurn: () => undefined,
                  restartRequest: () => undefined,
                  closeRequest: () => undefined,
                  closeConfirm: () => undefined,
                  closeCancel: () => undefined,
                },
              },
      overview: {
        subscribe: () => () => undefined,
        snapshot: () => ({ overviewRev: 0, selection: { t: "none" }, cards: [], counts: { open: 0 } }),
        openChatIds: () => [],
      },
      onAuthFlowChange() {},
      // The chat's message port raises through the panel's center; this production wiring test has no bar.
      messages: { raise: () => undefined, clear: () => false, dismiss: () => false },
      flushMessageDismissals: async () => undefined,
      notify: () => undefined,
      reportFailure: () => undefined,
      commands: {},
    }) };
    if (request === "./connection/spawn.js") return { warmShellEnv: async () => {}, captureShellEnv: async () => ({}),
      spawnAgent: (): SpawnedAgent & { forceKill(): void } => {
      const stdin = new PassThrough(), stdout = new PassThrough(); const child = { stdin, stdout } as unknown as ChildProcess;
      let partial = "";
      stdin.on("data", (bytes: Buffer) => {
        partial += bytes.toString(); const frames = partial.split("\n"); partial = frames.pop()!;
        for (const frame of frames.filter(Boolean)) {
          const msg = JSON.parse(frame);
          if (msg.id !== undefined && msg.method) {
            const result = msg.method === "initialize" ? { protocolVersion: 1, agentCapabilities: {}, agentInfo: { name: "same", version: "1" }, authMethods: [] }
              : msg.method === "session/new" ? { sessionId: "same" } : { stopReason: "end_turn" };
            stdout.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result }) + "\n");
          }
        }
      });
      children.push({ child, stdin, stdout });
      return {
        child,
        mechanism: "posix" as const,
        exited: new Promise<never>(() => {}),
        kill: async () => { stdout.end(); },
        // Required force signature ahead of the public contract (28-05).
        forceKill() { stdout.end(); },
        onStderrLine() {},
        onCrash() {},
      };
    } };
    return original.apply(this, [request, ...args]);
  };
  try {
    const ext = require(extensionPath) as { activate(context: unknown): void };
    ext.activate({
      subscriptions: [],
      workspaceState: { get: () => undefined, update: async () => {} },
      extension: { packageJSON: { version: "9.9.9-traffic" } },
    });
  } finally { Module._load = original; delete require.cache[extensionPath]; }
  const make = (chatId: string) => createChatAggregate({ chatId, cwd: "/ws", agentDefinition: { command: "mock" }, deps: { ...hostFactory(), emit() {}, onStateChange() {} } });
  return { make, lines, children, disable: () => { settings.logTraffic = false; configCallback({ affectsConfiguration: (s) => s === "schaltpult.logTraffic" }); } };
}

describe("T-2-18 production traffic attribution", () => {
  it("activate binds chat and generation to identical initialize frames and reconnects", async () => {
    const p = production(); const a = p.make("chat-a"), b = p.make("chat-b");
    try {
      await Promise.all([a.start(), b.start()]);
      await Promise.all([a.prompt("identical"), b.prompt("identical")]);
      await a.reconnect();
      const traffic = p.lines.get("Schaltpult Traffic")!.slice(1);
      assert.ok(traffic.length >= 14, "actual production requests and responses observed");
      for (const line of traffic) assert.match(line, /^\[chat=(chat-a|chat-b) generation=\d+\] (client->agent|agent->client) (REQUEST|RESPONSE|NOTIFICATION) .*\{/, "every production frame needs immutable chat+generation identity and a class");
      const outgoing = traffic.filter((line) => line.includes('client->agent') && line.includes('"initialize"'));
      assert.equal(outgoing.length, 3);
      assert.match(outgoing[0], /chat-a generation=1/); assert.match(outgoing[1], /chat-b generation=1/); assert.match(outgoing[2], /chat-a generation=2/);
      assert.equal(outgoing[0].slice(outgoing[0].indexOf("{")), outgoing[1].slice(outgoing[1].indexOf("{")), "identical raw initialize payloads");
      for (const line of outgoing) {
        const frame = JSON.parse(line.slice(line.indexOf("{"))) as {
          params: { clientInfo?: { name?: string; version?: string } };
        };
        assert.equal(frame.params.clientInfo?.version, "9.9.9-traffic", "the packaged version reaches the wire");
        assert.equal(frame.params.clientInfo?.name, "vscode-schaltpult", "the client name stays stable");
      }
    } finally { await Promise.all([a.dispose(), b.dispose()]); }
  });
  it("production notifications, requests, responses and split final fragments retain identity and raw JSON", async () => {
    const p = production(); const a = p.make("chat-a"), b = p.make("chat-b");
    try {
      await Promise.all([a.start(), b.start()]);
      const notification = JSON.stringify({ jsonrpc: "2.0", method: "session/update", params: update });
      const request = JSON.stringify({ jsonrpc: "2.0", id: "same", method: "unknown", params: {} });
      const fragment = JSON.stringify({ jsonrpc: "2.0", method: "diagnostic", params: { text: "tail €" } });
      for (const child of p.children) {
        child.stdout.write(notification + "\n" + request + "\n");
        const bytes = Buffer.from(fragment); const split = bytes.indexOf(Buffer.from("€")) + 1;
        child.stdout.write(bytes.subarray(0, split)); child.stdout.end(bytes.subarray(split));
      }
      await tick(); await tick();
      const traffic = p.lines.get("Schaltpult Traffic")!;
      for (const id of ["chat-a", "chat-b"]) {
        const expected: Array<[string, string]> = [
          [notification, "NOTIFICATION session/update"],
          [request, "REQUEST unknown id=same"],
          [fragment, "NOTIFICATION diagnostic"],
        ];
        for (const [raw, cls] of expected) assert.ok(traffic.includes(`[chat=${id} generation=1] agent->client ${cls} ${raw}`), `${id} must retain exact raw ${raw}`);
        assert.ok(
          traffic.some((line) => line.startsWith(`[chat=${id} generation=1] client->agent `) && line.includes("RESPONSE id=same") && line.includes('"id":"same"') && line.includes('"error"')),
          "response identity",
        );
      }
    } finally { await Promise.all([a.dispose(), b.dispose()]); }
  });
  it("actual config disable suppresses retained production wires and decoder final completion synchronously", async () => {
    const p = production(); const a = p.make("chat-a"), b = p.make("chat-b");
    try {
      await Promise.all([a.start(), b.start()]);
      const fragment = JSON.stringify({ jsonrpc: "2.0", method: "diagnostic", params: { text: "off €" } });
      p.children[0].stdout.write(fragment);
      await tick();
      p.disable(); const before = p.lines.get("Schaltpult Traffic")!.length;
      await b.prompt("off");
      for (const child of p.children) child.stdout.end();
      await tick(); await tick();
      assert.equal(p.lines.get("Schaltpult Traffic")!.length, before, "disable must suppress both directions and final fragments");
    } finally { await Promise.all([a.dispose(), b.dispose()]); }
  });
});
