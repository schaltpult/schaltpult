import assert from "node:assert/strict";
import { createAuthController, type AuthController, type AuthChatHandle } from "../src/connection/authController.js";
import type { AuthTerminal, AuthFlowPhase } from "../src/connection/authFlow.js";
import { createChatRegistry } from "../src/chat/chatRegistry.js";
import type { ChatAggregateDeps } from "../src/chat/chatTypes.js";
import { settle } from "./support/ticks.js";
import { noopLog } from "../src/util/log.js";

const agent = { id: "a", name: "Agent", type: "agent" as const };
const terminalMethod = { id: "t", name: "Terminal", type: "terminal" as const };

function fixture(
  overrides: {
    createTerminalError?: Error;
    createTerminalHook?: () => void;
    onTerminalWaitingChange?: () => void;
  } = {},
) {
  let ctl: AuthController;
  const registry = createChatRegistry((id) => ctl.retire(id));
  let terminalClosed: (terminal: AuthTerminal) => void = () => {};
  const terminals: Array<AuthTerminal & { disposals: number }> = [];
  const changes: Array<string> = [];
  let onChange: (id: string) => void = () => {};
  let onDispose: () => void = () => {};
  let onCreate: () => void = () => {};
  ctl = createAuthController({
    isAuthIntent: () => true, log: noopLog, captureShellEnv: () => ({}),
    onDidCloseTerminal: (cb) => { terminalClosed = cb; },
    onFlowChange: (id, flow) => {
      if (flow?.state === "terminal-waiting") overrides.onTerminalWaitingChange?.();
      changes.push(id); onChange(id);
    },
    createTerminal: () => {
      overrides.createTerminalHook?.();
      if (overrides.createTerminalError) throw overrides.createTerminalError;
      const terminal = {
        exitStatus: { code: 0 }, disposals: 0,
        dispose() { this.disposals++; onDispose(); terminalClosed(this); },
      };
      terminals.push(terminal);
      onCreate();
      return terminal;
    },
  });
  function add(id: string, state: AuthFlowPhase) {
    const { chat } = registry.register({
      chatId: id, agentName: "test", cwd: "/ws", agentDefinition: { command: "test" },
      // These provisional aggregates never start a process or connection.
      deps: {
        emit: () => {}, onStateChange: () => {}, log: noopLog, isAuthIntent: () => true,
        isAuthRequired: () => true,
        spawnAgent: () => { throw new Error("unexpected spawn"); },
        createConnection: () => { throw new Error("unexpected connection"); },
        initialize: async () => { throw new Error("unexpected initialize"); },
      } satisfies ChatAggregateDeps,
    });
    const events: string[] = [];
    let resolve!: () => void;
    let reject!: (error: Error) => void;
    const pending = new Promise<void>((yes, no) => { resolve = yes; reject = no; });
    const calls = { reconnect: 0, close: 0, authenticate: 0 };
    const handle: AuthChatHandle = {
      chatId: id, agentDefinition: { command: "test" }, cwd: "/ws",
      authMethods: state === "waiting-pick" ? [agent, terminalMethod] : [state === "agent-running" ? agent : terminalMethod],
      applyAuthEvent: (event) => { events.push(event.type); chat.applyAuthEvent(event); },
      authenticate: () => { calls.authenticate++; return pending; },
      reconnect: async () => { calls.reconnect++; },
      close: () => { calls.close++; return registry.close(id); },
    };
    ctl.notifyRpcError(handle, new Error("auth required"));
    return { chat, handle, events, calls, resolve, reject };
  }
  return {
    registry, ctl, terminals, changes, add,
    terminalClosed: (t: AuthTerminal) => terminalClosed(t),
    onChange: (cb: (id: string) => void) => { onChange = cb; },
    onDispose: (cb: () => void) => { onDispose = cb; },
    onCreate: (cb: () => void) => { onCreate = cb; },
  };
}

describe("auth retirement at authoritative registry boundaries (T-2-06)", () => {
  for (const boundary of ["close", "shutdown"] as const) {
    for (const state of ["waiting-pick", "agent-running", "terminal-waiting"] as const) {
      it(`${boundary} synchronously retires ${state} before listener notification and first await`, async () => {
        const f = fixture();
        const a = f.add("a", state);
        const b = f.add("b", "waiting-pick");
        let observed: AuthFlowPhase | undefined;
        f.registry.onChatsChange(() => { observed = f.ctl.state("a"); });
        const done = boundary === "close" ? f.registry.close("a") : f.registry.shutdownAll(3000);
        assert.equal(f.ctl.state("a"), undefined, "removed chat must not retain an auth flow");
        assert.equal(observed, undefined, "listeners must observe auth already retired");
        assert.equal(f.terminals[0]?.disposals ?? 0, state === "terminal-waiting" ? 1 : 0);
        assert.equal(a.calls.reconnect, 0);
        assert.equal(a.calls.close, 0, "retirement must not recursively close");
        assert.equal(f.ctl.state("b"), boundary === "close" ? "waiting-pick" : undefined);
        const before = [...a.events];
        a.resolve();
        await settle();
        assert.deepEqual(a.events, before, "late success must be inert");
        await done;
        void b;
      });
    }
  }
  it("late agent rejection after ordinary close has no auth events, close calls or notifications", async () => {
    const f = fixture(); const a = f.add("a", "agent-running");
    await f.registry.close("a");
    const events = [...a.events]; const changes = [...f.changes];
    a.reject(new Error("late rejection")); await settle();
    assert.deepEqual(a.events, events);
    assert.deepEqual(f.changes, changes);
    assert.equal(a.calls.close, 0);
  });
  it("running cancel removes terminal ownership before synchronous disposal callback", async () => {
    const f = fixture(); const a = f.add("a", "terminal-waiting");
    f.ctl.cancel("a"); await settle();
    assert.equal(a.calls.reconnect, 0, "cancel must not interpret disposal as successful sign-in");
    assert.deepEqual(a.events, ["authInitiated", "authFailed"]);
    assert.equal(a.calls.close, 1); assert.equal(f.terminals[0].disposals, 1);
    f.ctl.cancel("a"); await f.registry.close("a");
    assert.equal(a.calls.close, 1); assert.equal(f.terminals[0].disposals, 1);
  });
  it("controller-originated terminal failure closes once despite synchronous disposal", async () => {
    const f = fixture(); const a = f.add("a", "terminal-waiting");
    f.terminals[0].exitStatus = { code: 1 }; f.terminalClosed(f.terminals[0]); await settle();
    assert.equal(a.calls.close, 1); assert.equal(a.calls.reconnect, 0);
    assert.equal(f.terminals[0].disposals, 1); assert.equal(f.registry.get("a"), undefined);
    assert.deepEqual(a.events, ["authInitiated", "authFailed"]);
  });
  it("normal terminal success reconnects once and repeated close callbacks are inert", async () => {
    const f = fixture(); const a = f.add("a", "terminal-waiting");
    f.terminalClosed(f.terminals[0]); f.terminalClosed(f.terminals[0]); await settle();
    assert.equal(a.calls.reconnect, 1); assert.equal(a.calls.close, 0);
    assert.equal(f.terminals[0].disposals, 1);
    assert.deepEqual(a.events, ["authInitiated", "authSucceeded"]);
  });
  it("flow-change close during creation cannot recreate a terminal flow", async () => {
    const f = fixture();
    f.onChange((id) => { if (f.ctl.state(id) !== undefined) void f.registry.close(id); });
    const a = f.add("a", "terminal-waiting"); await settle();
    assert.equal(f.ctl.state("a"), undefined);
    assert.equal(f.terminals.length, 0); assert.deepEqual(a.events, []);
  });

  it("direct retirement is idempotent, detaches before disposal and preserves another chat", async () => {
    const f = fixture(); const a = f.add("a", "terminal-waiting"); f.add("b", "waiting-pick");
    f.onDispose(() => {
      assert.equal(f.ctl.describe("a"), undefined);
      f.ctl.retire("a"); f.ctl.cancel("a");
      f.ctl.notifyRpcError(a.handle, new Error("reentered"));
    });
    const events = [...a.events];
    f.ctl.retire("a"); const changes = [...f.changes]; f.ctl.retire("a");
    assert.deepEqual(f.changes, changes); assert.deepEqual(a.events, events);
    assert.equal(f.terminals[0].disposals, 1); assert.equal(f.terminals.length, 1);
    assert.equal(a.calls.close, 0); assert.equal(a.calls.reconnect, 0);
    assert.equal(f.ctl.state("b"), "waiting-pick");
    await f.registry.shutdownAll(3000);
  });

  for (const callback of ["dispose", "notification"] as const) {
    it(`ordinary close reentered through completion ${callback} revokes success`, async () => {
      const f = fixture(); const a = f.add("a", "terminal-waiting");
      const close = () => { void f.registry.close("a"); };
      if (callback === "dispose") f.onDispose(close);
      else f.onChange(close);
      f.terminalClosed(f.terminals[0]); await settle();
      assert.deepEqual(a.events, ["authInitiated"]);
      assert.equal(a.calls.reconnect, 0); assert.equal(a.calls.close, 0);
      assert.equal(f.terminals[0].disposals, 1); assert.equal(f.ctl.state("a"), undefined);
    });
  }

  it("close reentered through terminal creation disposes the returned terminal without retaining it", async () => {
    const f = fixture(); f.onCreate(() => { void f.registry.close("a"); });
    const a = f.add("a", "terminal-waiting"); await settle();
    assert.equal(f.ctl.state("a"), undefined); assert.equal(f.terminals[0].disposals, 1);
    assert.equal(a.calls.reconnect, 0); assert.equal(a.calls.close, 0);
    assert.deepEqual(a.events, ["authInitiated"]);
  });

  it("agent-running notification can close before authenticate starts", async () => {
    const f = fixture();
    f.onChange((id) => { if (f.ctl.state(id) === "agent-running") void f.registry.close(id); });
    const a = f.add("a", "agent-running"); await settle();
    assert.equal(f.ctl.state("a"), undefined); assert.equal(a.calls.authenticate, 0);
    assert.deepEqual(a.events, []);
  });

  it("controller-originated agent failure closes only its own chat", async () => {
    const f = fixture(); const a = f.add("a", "agent-running"); f.add("b", "waiting-pick");
    a.reject(new Error("auth failed")); await settle();
    assert.equal(a.calls.close, 1); assert.equal(f.registry.get("a"), undefined);
    assert.equal(f.ctl.state("b"), "waiting-pick");
    assert.deepEqual(a.events, ["authInitiated", "authFailed"]);
    await f.registry.shutdownAll(3000);
  });

  it("shutdown makes both late success and late rejection inert", async () => {
    const f = fixture(); const a = f.add("a", "agent-running"); const b = f.add("b", "agent-running");
    await f.registry.shutdownAll(3000); const changes = [...f.changes];
    a.resolve(); b.reject(new Error("late")); await settle();
    assert.deepEqual(a.events, ["authInitiated"]); assert.deepEqual(b.events, ["authInitiated"]);
    assert.deepEqual(f.changes, changes); assert.equal(a.calls.close + b.calls.close, 0);
  });
});

describe("B12 setup exceptions and reentrancy (auth retirement)", () => {
  it("createTerminal throwing settles setup-failed without closing the chat or touching siblings", async () => {
    const f = fixture({ createTerminalError: new Error("no terminal") });
    const a = f.add("a", "terminal-waiting"); const b = f.add("b", "waiting-pick");
    await settle();
    assert.equal(f.ctl.state("a"), "setup-failed");
    assert.equal(a.calls.close, 0, "setup failure preserves the existing context");
    assert.equal(a.calls.reconnect, 0);
    assert.deepEqual(a.events, ["authInitiated"]);
    assert.equal(f.ctl.state("b"), "waiting-pick");
    await f.registry.shutdownAll(3000);
  });

  it("retirement reentered through the throwing setup seam cannot fail or notify afterwards", async () => {
    const f = fixture({
      createTerminalHook: () => { f.ctl.retire("a"); },
      createTerminalError: new Error("no terminal"),
    });
    const a = f.add("a", "terminal-waiting");
    await settle();
    assert.equal(f.ctl.state("a"), undefined, "retirement inside the seam wins over setup-failed");
    assert.equal(a.calls.close, 0);
    assert.deepEqual(a.events, ["authInitiated"]);
    const changes = [...f.changes];
    f.ctl.cancel("a"); await settle();
    assert.deepEqual(f.changes, changes, "no post-retirement notifications");
    assert.equal(a.calls.close, 0);
    await f.registry.shutdownAll(3000);
  });

  it("registry close reentered through a throwing terminal-waiting notification stays retired", async () => {
    let closed = false;
    const f = fixture({
      onTerminalWaitingChange: () => {
        if (closed) return;
        closed = true;
        void f.registry.close("a");
        throw new Error("notification boom");
      },
    });
    const a = f.add("a", "terminal-waiting");
    await settle();
    assert.equal(f.ctl.state("a"), undefined);
    assert.equal(f.terminals[0].disposals, 1, "acquired terminal cleaned up");
    assert.equal(a.calls.close, 0, "retirement must not recursively close");
    assert.equal(a.calls.reconnect, 0);
    assert.deepEqual(a.events, ["authInitiated"]);
  });
});
