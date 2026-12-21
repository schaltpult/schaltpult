// CON-06: AuthController — agent-type authenticate, terminal-type relaunch,
// retry policy, chat-scoped failure isolation.

import assert from "node:assert";
import { RequestError } from "@agentclientprotocol/sdk/unstable";
import { isAuthIntent } from "../src/util/errors.js";
import {
  createAuthController,
  type AuthChatHandle,
  type AuthController,
} from "../src/connection/authController.js";
import type { AuthTerminal, TerminalLaunch } from "../src/connection/authFlow.js";
import type { AuthMethodView } from "../src/connection/initializeTypes.js";
import type { AgentDefinition } from "../src/connection/spawnTypes.js";
import type { Log } from "../src/util/log.js";
const collectLog = (sink: (line: string) => void): Log => ({ error: sink, warn: sink, info: sink, debug: sink });

type FakeTerminal = AuthTerminal & {
  launch: TerminalLaunch;
  closedByUser(): void; // fires onDidCloseTerminal with current exitStatus
  disposed: boolean;
};

function makeDeps() {
  const terminals: FakeTerminal[] = [];
  const closeCbs: Array<(t: AuthTerminal) => void> = [];
  const lines: string[] = [];
  const throwers: { createTerminal?: Error; captureShellEnv?: Error; onFlowChangeStates?: string[] } = {};
  const deps = {
    isAuthIntent: (e: unknown) => e instanceof RequestError && e.code === -32000,
    log: collectLog((l) => lines.push(l)),
    captureShellEnv: () => ({ SHELL_ENV: "1", PATH: "/usr/bin" }),
    createTerminal(launch: TerminalLaunch): AuthTerminal {
      if (throwers.createTerminal) throw throwers.createTerminal;
      const t: FakeTerminal = {
        launch,
        exitStatus: undefined,
        disposed: false,
        dispose() {
          this.disposed = true;
        },
        closedByUser() {
          for (const cb of closeCbs) cb(this);
        },
      };
      terminals.push(t);
      return t;
    },
    onDidCloseTerminal(cb: (t: AuthTerminal) => void) {
      closeCbs.push(cb);
    },
    onFlowChange: undefined as unknown as (
      chatId: string,
      flow: { state: string } | undefined,
    ) => void,
  };
  return {
    deps,
    terminals,
    lines,
    throwers,
    fireClose(t: AuthTerminal) {
      for (const cb of closeCbs) cb(t);
    },
    onFlowChange(cb: (chatId: string, flow: { state: string } | undefined) => void) {
      deps.onFlowChange = (chatId, flow) => {
        if (flow && throwers.onFlowChangeStates?.includes(flow.state)) {
          throw new Error("notification boom");
        }
        cb(chatId, flow);
      };
    },
  };
}

type ChatState = "waiting-pick" | "agent-running" | "terminal-waiting";

function makeChat(overrides: Partial<AuthChatHandle> = {}) {
  const events: string[] = [];
  const calls = {
    authenticate: [] as string[],
    reconnect: 0,
    close: 0,
  };
  const chat: AuthChatHandle = {
    chatId: "chat-1",
    agentDefinition: { command: "demo-agent", args: ["serve"], env: { RECIPE_ENV: "1" }, displayName: "Demo Agent" },
    cwd: "/ws",
    authMethods: [],
    applyAuthEvent: (e) => events.push(e.type + ("freshConnection" in e ? `:${e.freshConnection}` : "")),
    authenticate: async (methodId) => {
      calls.authenticate.push(methodId);
    },
    reconnect: async () => {
      calls.reconnect++;
    },
    close: async () => {
      calls.close++;
    },
    ...overrides,
  };
  return { chat, events, calls };
}

const agentMethod: AuthMethodView = { id: "agent-login", name: "Agent login", type: "agent" };
const terminalMethod: AuthMethodView = {
  id: "terminal-login",
  name: "Terminal login",
  type: "terminal",
  args: ["--login"],
  env: { ACP_INTERACTIVE_LOGIN: "1" },
};

describe("AuthController", () => {
  let ctl: AuthController;
  let d: ReturnType<typeof makeDeps>;

  beforeEach(() => {
    d = makeDeps();
    ctl = createAuthController(d.deps);
  });

  it("non-auth errors and no-method auth-required are inert (no card loop)", () => {
    const { chat, calls } = makeChat({ authMethods: [] });
    ctl.notifyRpcError(chat, new Error("unrelated"));
    ctl.notifyRpcError(chat, new RequestError(-32000, "auth required"));
    assert.strictEqual(calls.close, 0);
    assert.strictEqual(d.terminals.length, 0);
    assert.strictEqual(ctl.state("chat-1"), undefined);
  });

  it("a message-shaped auth error with no advertised methods logs the plain line and opens no card", () => {
    d.deps.isAuthIntent = isAuthIntent;
    const { chat, calls } = makeChat({ authMethods: [] });
    ctl.notifyRpcError(chat, new RequestError(-32001, "Please log in to continue"));
    assert.deepStrictEqual(d.lines, [
      "authController: authentication required, agent advertised no authMethods",
    ]);
    assert.strictEqual(d.terminals.length, 0);
    assert.strictEqual(calls.authenticate.length, 0);
    assert.strictEqual(ctl.state("chat-1"), undefined);
  });

  it("agent-type, single method: authenticate runs immediately on the same connection; success → ready", async () => {
    const { chat, events } = makeChat({ authMethods: [agentMethod] });
    ctl.notifyRpcError(chat, new RequestError(-32000, "auth required"));
    await new Promise((r) => setImmediate(r));
    assert.deepStrictEqual(events, ["authInitiated", "authSucceeded:false"]);
    assert.strictEqual(ctl.state("chat-1"), undefined, "flow completed");
  });

  it("agent-type authenticate is sent with the advertised methodId", async () => {
    const { chat, calls } = makeChat({ authMethods: [agentMethod] });
    ctl.notifyRpcError(chat, new RequestError(-32000, "auth required"));
    await new Promise((r) => setImmediate(r));
    assert.deepStrictEqual(calls.authenticate, ["agent-login"]);
    assert.strictEqual(calls.reconnect, 0);
    assert.strictEqual(calls.close, 0);
  });

  it("multiple methods: waits for a pick; selectMethod runs the chosen one", async () => {
    const { chat, calls } = makeChat({ authMethods: [agentMethod, terminalMethod] });
    ctl.notifyRpcError(chat, new RequestError(-32000, "auth required"));
    await new Promise((r) => setImmediate(r));
    assert.strictEqual(ctl.state("chat-1"), "waiting-pick");
    assert.deepStrictEqual(calls.authenticate, []);
    ctl.selectMethod("chat-1", "agent-login");
    await new Promise((r) => setImmediate(r));
    assert.deepStrictEqual(calls.authenticate, ["agent-login"]);
    assert.strictEqual(ctl.state("chat-1"), undefined);
  });

  it("sticky gate: one automatic retry, then the card waits (no second authenticate) until an explicit pick", async () => {
    const retries: boolean[] = [];
    const { chat, calls } = makeChat({
      authMethods: [agentMethod],
      retainedEstablishment: () => true,
      retryEstablishment: async (auto) => {
        retries.push(auto === true);
        // the gate is sticky: the retried establishment answers auth-required again
        await new Promise((r) => setImmediate(r));
        ctl.notifyRpcError(chat, new RequestError(-32000, "auth required"));
      },
    });
    ctl.notifyRpcError(chat, new RequestError(-32000, "auth required"));
    for (let i = 0; i < 5; i++) await new Promise((r) => setImmediate(r));
    assert.deepStrictEqual(calls.authenticate, ["agent-login"], "one authenticate, no loop");
    assert.deepStrictEqual(retries, [true], "exactly one automatic retry");
    assert.strictEqual(ctl.state("chat-1"), "waiting-pick", "the card waits for an explicit pick");

    ctl.selectMethod("chat-1", "agent-login");
    for (let i = 0; i < 5; i++) await new Promise((r) => setImmediate(r));
    assert.deepStrictEqual(calls.authenticate, ["agent-login", "agent-login"], "a pick authenticates again");
    assert.deepStrictEqual(retries, [true, true], "and re-arms one more automatic retry");
    assert.strictEqual(ctl.state("chat-1"), "waiting-pick");
  });

  it("no retained establishment: sign-in success issues no automatic retry", async () => {
    const retries: boolean[] = [];
    const { chat } = makeChat({
      authMethods: [agentMethod],
      retainedEstablishment: () => false,
      retryEstablishment: async (auto) => {
        retries.push(auto === true);
      },
    });
    ctl.notifyRpcError(chat, new RequestError(-32000, "auth required"));
    for (let i = 0; i < 5; i++) await new Promise((r) => setImmediate(r));
    assert.deepStrictEqual(retries, []);
  });

  it("cancel re-arms the gate: after a spent retry, cancel then a repeated auth-required autostarts again", async () => {
    const { chat, calls } = makeChat({
      authMethods: [agentMethod],
      retainedEstablishment: () => true,
      retryEstablishment: async () => {
        await new Promise((r) => setImmediate(r));
        ctl.notifyRpcError(chat, new RequestError(-32000, "auth required"));
      },
    });
    ctl.notifyRpcError(chat, new RequestError(-32000, "auth required"));
    for (let i = 0; i < 5; i++) await new Promise((r) => setImmediate(r));
    assert.strictEqual(ctl.state("chat-1"), "waiting-pick");
    ctl.cancel("chat-1");
    assert.strictEqual(ctl.state("chat-1"), undefined);
    ctl.notifyRpcError(chat, new RequestError(-32000, "auth required"));
    for (let i = 0; i < 5; i++) await new Promise((r) => setImmediate(r));
    assert.strictEqual(calls.authenticate.length, 2, "the cancelled cycle may autostart once more");
  });

  it("terminal-type: launches <agent> (sign in) with appended args and overriding env; NEVER calls authenticate", async () => {
    const { chat, calls } = makeChat({ authMethods: [terminalMethod] });
    ctl.notifyRpcError(chat, new RequestError(-32000, "auth required"));
    await new Promise((r) => setImmediate(r));
    assert.strictEqual(ctl.state("chat-1"), "terminal-waiting");
    assert.deepStrictEqual(calls.authenticate, [], "authenticate MUST NOT be called for terminal methods");
    assert.strictEqual(d.terminals.length, 1);
    assert.deepStrictEqual(d.terminals[0].launch, {
      name: "Demo Agent (sign in)",
      cwd: "/ws",
      command: "demo-agent",
      args: ["serve", "--login"], // appended as literal array elements
      env: { SHELL_ENV: "1", PATH: "/usr/bin", RECIPE_ENV: "1", ACP_INTERACTIVE_LOGIN: "1" }, // method last
    });
  });

  it("terminal exit 0 → authSucceeded(fresh) → retire + reconnect exactly once; prompt never replayed", async () => {
    const { chat, events, calls } = makeChat({ authMethods: [terminalMethod] });
    ctl.notifyRpcError(chat, new RequestError(-32000, "auth required"));
    await new Promise((r) => setImmediate(r));
    d.terminals[0].exitStatus = { code: 0 };
    d.terminals[0].closedByUser();
    await new Promise((r) => setImmediate(r));
    await new Promise((r) => setImmediate(r));
    assert.deepStrictEqual(events, ["authInitiated", "authSucceeded:true"]);
    assert.strictEqual(calls.reconnect, 1);
    assert.strictEqual(calls.close, 0);
    assert.deepStrictEqual(calls.authenticate, []);
  });

  it("terminal exit 1 / missing exitStatus / cancellation → authFailed, terminal disposed, only that chat closes", async () => {
    for (const exitStatus of [{ code: 1 }, undefined] as Array<{ code: number } | undefined>) {
      const fresh = makeDeps();
      const c2 = createAuthController(fresh.deps);
      const a = makeChat({ chatId: "a", authMethods: [terminalMethod] });
      const b = makeChat({ chatId: "b", authMethods: [agentMethod] });
      c2.notifyRpcError(a.chat, new RequestError(-32000, "auth required"));
      c2.notifyRpcError(b.chat, new RequestError(-32000, "auth required"));
      await new Promise((r) => setImmediate(r));
      fresh.terminals[0].exitStatus = exitStatus;
      fresh.terminals[0].closedByUser();
      await new Promise((r) => setImmediate(r));
      assert.deepStrictEqual(a.events, ["authInitiated", "authFailed"], `exitStatus=${JSON.stringify(exitStatus)}`);
      assert.strictEqual(a.calls.close, 1, "failing auth closes that chat");
      assert.strictEqual(a.calls.reconnect, 0);
      assert.ok(fresh.terminals[0].disposed, "terminal disposed after exit-status capture");
      assert.strictEqual(b.calls.close, 0, "other chat untouched");
      assert.strictEqual(b.events[b.events.length - 1], "authSucceeded:false");
    }
  });

  it("cancel while terminal-waiting → authFailed + close; late terminal close is ignored", async () => {
    const { chat, events, calls } = makeChat({ authMethods: [terminalMethod] });
    ctl.notifyRpcError(chat, new RequestError(-32000, "auth required"));
    await new Promise((r) => setImmediate(r));
    ctl.cancel("chat-1");
    await new Promise((r) => setImmediate(r));
    assert.deepStrictEqual(events, ["authInitiated", "authFailed"]);
    assert.strictEqual(calls.close, 1);
    const eventsAfter = [...events];
    d.terminals[0].exitStatus = { code: 0 };
    d.terminals[0].closedByUser(); // late — retired flow must not settle anything
    await new Promise((r) => setImmediate(r));
    await new Promise((r) => setImmediate(r));
    assert.deepStrictEqual(events, eventsAfter);
    assert.strictEqual(calls.reconnect, 0);
  });

  it("cancel while waiting-pick clears state without closing the chat", () => {
    const { chat, calls } = makeChat({ authMethods: [agentMethod, terminalMethod] });
    ctl.notifyRpcError(chat, new RequestError(-32000, "auth required"));
    ctl.cancel("chat-1");
    assert.strictEqual(ctl.state("chat-1"), undefined);
    assert.strictEqual(calls.close, 0);
  });

  it("a second auth-required error while a flow is running does not restart it", async () => {
    const { chat, calls } = makeChat({ authMethods: [terminalMethod] });
    ctl.notifyRpcError(chat, new RequestError(-32000, "auth required"));
    await new Promise((r) => setImmediate(r));
    ctl.notifyRpcError(chat, new RequestError(-32000, "again"));
    await new Promise((r) => setImmediate(r));
    assert.strictEqual(d.terminals.length, 1, "no second terminal");
    assert.strictEqual(calls.close, 0);
  });

  it("terminal env values are never logged", async () => {
    const { chat } = makeChat({ authMethods: [terminalMethod] });
    ctl.notifyRpcError(chat, new RequestError(-32000, "auth required"));
    await new Promise((r) => setImmediate(r));
    d.terminals[0].exitStatus = { code: 1 };
    d.terminals[0].closedByUser();
    await new Promise((r) => setImmediate(r));
    for (const line of d.lines) {
      assert.ok(!line.includes("ACP_INTERACTIVE_LOGIN"), "auth env value must never be logged");
    }
  });
});

describe("B12 auth setup failure (auth controller)", () => {

  it("captureShellEnv throwing before any terminal acquisition also settles as setup-failed", async () => {
    const d = makeDeps();
    const ctl = createAuthController(d.deps);
    const { chat, calls } = makeChat({ authMethods: [terminalMethod] });
    d.deps.captureShellEnv = () => {
      throw new Error("env capture boom");
    };
    ctl.notifyRpcError(chat, new RequestError(-32000, "auth required"));
    await new Promise((r) => setImmediate(r));
    assert.strictEqual(ctl.state("chat-1"), "setup-failed");
    assert.strictEqual(d.terminals.length, 0);
    assert.strictEqual(calls.close, 0);
  });

  it("a throwing terminal-waiting notification disposes the acquired terminal", async () => {
    const d = makeDeps();
    const ctl = createAuthController(d.deps);
    const { chat } = makeChat({ authMethods: [terminalMethod] });
    d.onFlowChange(() => undefined);
    d.throwers.onFlowChangeStates = ["terminal-waiting"];
    ctl.notifyRpcError(chat, new RequestError(-32000, "auth required"));
    await new Promise((r) => setImmediate(r));
    assert.strictEqual(ctl.state("chat-1"), "setup-failed");
    assert.strictEqual(d.terminals.length, 1);
    assert.ok(d.terminals[0].disposed, "partial terminal cleaned up after notification failure");
  });

  it("retry after setup failure re-runs the method and succeeds", async () => {
    const d = makeDeps();
    const ctl = createAuthController(d.deps);
    const { chat, events, calls } = makeChat({ authMethods: [terminalMethod] });
    d.throwers.createTerminal = new Error("no terminal");
    ctl.notifyRpcError(chat, new RequestError(-32000, "auth required"));
    await new Promise((r) => setImmediate(r));
    d.throwers.createTerminal = undefined;
    ctl.selectMethod("chat-1", "terminal-login");
    await new Promise((r) => setImmediate(r));
    assert.strictEqual(ctl.state("chat-1"), "terminal-waiting");
    assert.strictEqual(d.terminals.length, 1, "retry acquires a fresh terminal");
    assert.strictEqual(calls.close, 0);
    d.terminals[0].exitStatus = { code: 0 };
    d.terminals[0].closedByUser();
    await new Promise((r) => setImmediate(r));
    await new Promise((r) => setImmediate(r));
    assert.deepStrictEqual(events, ["authInitiated", "authInitiated", "authSucceeded:true"]);
    assert.strictEqual(calls.reconnect, 1);
  });

  it("cancel after setup failure is an explicit close outcome, and late terminal closes stay inert", async () => {
    const d = makeDeps();
    const ctl = createAuthController(d.deps);
    const { chat, events, calls } = makeChat({ authMethods: [terminalMethod] });
    d.throwers.createTerminal = new Error("no terminal");
    ctl.notifyRpcError(chat, new RequestError(-32000, "auth required"));
    await new Promise((r) => setImmediate(r));
    ctl.cancel("chat-1");
    await new Promise((r) => setImmediate(r));
    assert.deepStrictEqual(events, ["authInitiated", "authFailed"]);
    assert.strictEqual(calls.close, 1);
    assert.strictEqual(ctl.state("chat-1"), undefined);
    const eventsAfter = [...events];
    const ghost = { exitStatus: { code: 0 }, dispose() { /* never owned */ } };
    d.fireClose(ghost); // a late close for a terminal the flow never owned
    await new Promise((r) => setImmediate(r));
    assert.deepStrictEqual(events, eventsAfter);
    assert.strictEqual(calls.reconnect, 0, "late close after failed setup never reconnects");
  });
});
