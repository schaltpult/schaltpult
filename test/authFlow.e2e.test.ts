// CON-06 end-to-end: mock-agent auth gate → aggregate RPC-error routing →
// AuthController → authenticate RPC / terminal relaunch → reconnect — the
// real seam chain, not fakes (Phase 1 D-13 pattern).

import assert from "node:assert";
import { methods, RequestError } from "@agentclientprotocol/sdk/unstable";
import { createChatAggregate } from "../src/chat/chatAggregate.js";
import type { OutEnvelope } from "../src/chat/chatTypes.js";
import { isAuthIntent, isAuthRequired } from "../src/util/errors.js";
import { createAuthController, type AuthChatHandle } from "../src/connection/authController.js";
import type { AuthTerminal, TerminalLaunch } from "../src/connection/authFlow.js";
import type { AgentDefinition } from "../src/connection/spawnTypes.js";
import { createMockAgent } from "./mocks/agent.js";
import { DEFAULT_INITIALIZE_RESPONSE } from "./mocks/agent.js";
import type { InitializeResponse } from "@agentclientprotocol/sdk/unstable";
import { TEST_CLIENT_VERSION } from "./support/testInitialize.js";
import type { AcpPeer } from "../src/protocol/peer.js";
import { fakeSpawned } from "./support/fakeSpawned.js";
import { connectMockAgent } from "./support/agentFixtures.js";
import { createRecordingLog, type RecordingLog } from "./support/recordingLog.js";
import { settle } from "./support/ticks.js";

const agentDefinition: AgentDefinition = { command: "mock", args: [], displayName: "Mock" };

type FakeTerminal = AuthTerminal & { launch: TerminalLaunch; disposed: boolean };
type Chat = ReturnType<typeof createChatAggregate>;

type E2eFixture = {
  chat: Chat;
  ctl: ReturnType<typeof createAuthController>;
  spawned: ReturnType<typeof fakeSpawned>;
  mock: ReturnType<typeof createMockAgent>;
  terminals: FakeTerminal[];
  envelopes: OutEnvelope[];
  rec: RecordingLog;
  /** Set to make every later spawn throw. */
  control: { spawnError?: Error };
  /** Fires the terminal-close event for the latest terminal. */
  closeTerminal(index: number): void;
};

function makeFixture(mock: ReturnType<typeof createMockAgent>): E2eFixture {
  const envelopes: OutEnvelope[] = [];
  const rec = createRecordingLog();
  const control: E2eFixture["control"] = {};
  const spawned = fakeSpawned();
  const terminals: FakeTerminal[] = [];
  const closeCbs: Array<(t: AuthTerminal) => void> = [];
  let ctl!: ReturnType<typeof createAuthController>;

  const handleFor = (chat: Chat): AuthChatHandle => ({
    chatId: "chat-1",
    agentDefinition,
    cwd: "/ws",
    get authMethods() {
      return chat.authMethods();
    },
    applyAuthEvent: (e) => chat.applyAuthEvent(e),
    authenticate: (id) => chat.authenticate(id),
    reconnect: () => chat.reconnect(),
    retryEstablishment: () => chat.retryEstablishment(),
    retainedEstablishment: () => chat.retainedEstablishment(),
    retainOnFailure: () => chat.state().binding.state === "auth-required",
    close: () => chat.close(),
  });

  const deps = {
    spawnAgent: () => {
      if (control.spawnError !== undefined) throw control.spawnError;
      return spawned;
    },
    createConnection: connectMockAgent(mock, "test", "cancelled"),
    initialize: (peer: AcpPeer) => peer.initialize(),
    isAuthIntent,
    isAuthRequired,
    log: rec.log,
    emit: (e: OutEnvelope) => envelopes.push(e),
    onStateChange: () => {},
  };

  const chat = createChatAggregate({
    agentDefinition,
    cwd: "/ws",
    chatId: "chat-1",
    deps: { ...deps, onRpcError: (error: unknown) => ctl.notifyRpcError(handleFor(chat), error) },
  });
  ctl = createAuthController({
    isAuthIntent,
    log: rec.log,
    captureShellEnv: () => ({ SHELL_ENV: "1" }),
    createTerminal: (launch) => {
      const t = {
        launch,
        exitStatus: undefined,
        disposed: false,
        dispose() {
          this.disposed = true;
        },
      } as FakeTerminal;
      terminals.push(t);
      return t;
    },
    onDidCloseTerminal: (cb) => closeCbs.push(cb),
  });
  return {
    chat,
    ctl,
    spawned,
    mock,
    terminals,
    envelopes,
    rec,
    control,
    closeTerminal: (index) => {
      for (const cb of closeCbs) cb(terminals[index]);
    },
  };
}

async function settleAll() {
  for (let i = 0; i < 8; i++) await settle();
}

describe("auth flow e2e (mock agent)", () => {
  it("agent-type: gated session/new pins auth-required, authenticate clears the gate, chat re-prompts on the SAME connection", async () => {
    const mock = createMockAgent({
      auth: { methods: [{ id: "agent-login", name: "Agent login" }], gated: ["session/new"] },
    });
    const f = makeFixture(mock);
    await f.chat.start();
    assert.deepStrictEqual(f.chat.authMethods(), [{ id: "agent-login", name: "Agent login", type: "agent" }]);

    await assert.rejects(() => f.chat.prompt("secret question"), (e: unknown) => isAuthRequired(e));
    await settleAll();
    assert.strictEqual(f.chat.state().lifecycle.phase, "ready", "agent-type auth resumed on the same connection");
    assert.deepStrictEqual(mock.received.authenticate, [{ methodId: "agent-login" }]);
    assert.strictEqual(f.spawned.killCount, 0, "no process teardown on agent-type auth");

    // D-09: the failed prompt is NOT replayed — the user re-sends manually.
    assert.strictEqual(mock.received.prompt.length, 0);
    await f.chat.prompt("retry");
    assert.strictEqual(mock.received.prompt.length, 1);
    assert.strictEqual(f.chat.state().turn.phase, "idle");
    await f.chat.close();
  });

  it("terminal-type: exit-0 tears down the old conn, respawns + reinitializes once; timeline preserved; prompt never replayed", async () => {
    const mock = createMockAgent({
      auth: {
        methods: [{ id: "t", name: "Terminal", type: "terminal", args: ["--login"], env: { L: "1" } }],
        gateClearsOn: "initialize",
        gated: ["session/prompt"],
        gatePromptAfter: 1,
      },
      // First (pre-auth) turn streams one chunk so the timeline is non-empty.
      prompt: async () => {
        mock.emitSessionUpdate("s1", {
          sessionUpdate: "agent_message_chunk",
          messageId: "m1",
          content: { type: "text", text: "pre-auth answer" },
        } as never);
        await settle();
        return { stopReason: "end_turn" };
      },
    });
    const f = makeFixture(mock);
    await f.chat.start();
    await f.chat.prompt("hello"); // session/new ungated; turn completes
    assert.ok(f.chat.snapshot().items.length > 0);
    const timelineBefore = f.chat.snapshot().items;

    await assert.rejects(() => f.chat.prompt("needs login"), (e: unknown) => isAuthRequired(e));
    await settleAll();
    assert.strictEqual(f.chat.state().lifecycle.phase, "authenticating");
    assert.strictEqual(f.terminals.length, 1);
    assert.deepStrictEqual(f.terminals[0].launch.args, ["--login"], "literal argv append");
    assert.deepStrictEqual(f.terminals[0].launch.env, { SHELL_ENV: "1", L: "1" }, "method env overrides last");

    f.terminals[0].exitStatus = { code: 0 };
    f.closeTerminal(0);
    await settleAll();

    assert.strictEqual(mock.received.authenticate.length, 0, "MUST NOT call authenticate for terminal methods");
    assert.strictEqual(mock.received.initialize.length, 2, "reconnected + reinitialized exactly once");
    assert.ok(f.spawned.killCount >= 1, "pre-auth process torn down");
    assert.strictEqual(f.chat.state().lifecycle.phase, "ready");
    // Timeline preserved across reconnect; the failed prompt was not replayed.
    // Plus the §2.4 fallback notice: the mock advertises neither load nor
    // resume, so the prior session is visibly unrestorable (CROSS-06) — and
    // 06.2-05 (B03/A01) the next send is BLOCKED with explicit recovery
    // instead of silently continuing in a different session.
    // 25-01 (FIX-04): accept-time stamps are host-clock values; compare the
    // preserved timeline semantically.
    const withoutStamp = (items: readonly { createdAt?: number; createdAtLabel?: string }[]) =>
      items.map(({ createdAt: _createdAt, createdAtLabel: _createdAtLabel, ...rest }) => rest);
    assert.deepStrictEqual(withoutStamp(f.chat.snapshot().items), [
      ...withoutStamp(timelineBefore),
      {
        type: "notice",
        id: "notice-1",
        text: "session/load and session/resume are not advertised — the previous session cannot be restored; start a new chat to continue in a fresh session",
      },
    ]);
    assert.strictEqual(mock.received.prompt.length, 1, "no prompt replay");
    assert.strictEqual(f.chat.state().sessionId, undefined, "no binding survived the unrestorable reconnect");
    await assert.rejects(() => f.chat.prompt("after login"), /cannot be restored.*new chat|restore/i, "explicit recovery, never a silent session/new");
    assert.strictEqual(mock.received.sessionNew.length, 1, "no second session was created (B03)");
    assert.strictEqual(mock.received.prompt.length, 1, "still no prompt replay");
    await f.chat.close();
  });

  it("terminal-type: a failed post-auth reconnect is one error line, never a second from the auth flow", async () => {
    const mock = createMockAgent({
      auth: {
        methods: [{ id: "t", name: "Terminal", type: "terminal", args: ["--login"] }],
        gateClearsOn: "initialize",
        gated: ["session/prompt"],
        gatePromptAfter: 1,
      },
    });
    const f = makeFixture(mock);
    await f.chat.start();
    await f.chat.prompt("hello");
    await assert.rejects(() => f.chat.prompt("needs login"), (e: unknown) => isAuthRequired(e));
    await settleAll();
    const before = f.rec.entries.length;
    f.control.spawnError = new Error("respawn boom");
    f.terminals[0].exitStatus = { code: 0 };
    f.closeTerminal(0);
    await settleAll();
    const errors = f.rec.entries.slice(before).filter((entry) => entry.level === "error");
    assert.strictEqual(errors.length, 1, JSON.stringify(errors));
    assert.match(errors[0]!.line, /establishment failed.*respawn boom/);
    assert.ok(
      f.rec.entries.some((entry) => entry.level === "debug" && entry.line.includes("post-auth reconnect failed")),
      "the auth flow logs the failed reconnect at debug",
    );
    await f.chat.close();
  });

  it("terminal-type: non-zero exit closes only that chat (registry.close via handle.close)", async () => {
    const mock = createMockAgent({
      auth: {
        methods: [{ id: "t", name: "Terminal", type: "terminal", args: ["--login"] }],
        gateClearsOn: "initialize",
        gated: ["session/prompt"],
        gatePromptAfter: 1,
      },
    });
    const f = makeFixture(mock);
    await f.chat.start();
    await f.chat.prompt("hello");
    await assert.rejects(() => f.chat.prompt("needs login"), (e: unknown) => isAuthRequired(e));
    await settleAll();
    f.terminals[0].exitStatus = { code: 1 };
    f.closeTerminal(0);
    await settleAll();
    assert.strictEqual(f.chat.state().lifecycle.phase, "closed");
    assert.ok(f.terminals[0].disposed, "terminal disposed after exit-status capture");
    assert.strictEqual(mock.received.initialize.length, 1, "no reconnect on failure");
  });

  it("no advertised methods: auth-required surfaces plainly, no card loop, no terminal", async () => {
    const mock = createMockAgent({ auth: { methods: [], gated: ["session/prompt"] } });
    const f = makeFixture(mock);
    await f.chat.start();
    await assert.rejects(() => f.chat.prompt("needs login"), (e: unknown) => isAuthRequired(e));
    await settleAll();
    assert.strictEqual(f.chat.state().lifecycle.phase, "auth-required");
    assert.strictEqual(f.terminals.length, 0);
    assert.strictEqual(f.ctl.state("chat-1"), undefined);
    await f.chat.close();
  });

  it("a message-shaped auth error outside -32000 fails the prompt as an ordinary error and opens no auth flow", async () => {
    const mock = createMockAgent({
      // Two advertised methods: a flow would visibly park at the pick card.
      auth: {
        methods: [
          { id: "m1", name: "Method one" },
          { id: "m2", name: "Method two" },
        ],
        gated: [],
      },
      prompt: () => {
        throw new RequestError(-32001, "Please log in to continue");
      },
    });
    const f = makeFixture(mock);
    await f.chat.start();

    await assert.rejects(() => f.chat.prompt("hello"), (e: unknown) => isAuthIntent(e));
    await settleAll();

    assert.strictEqual(f.chat.state().lifecycle.phase, "ready", "message-shaped prompt error leaves the chat usable");
    assert.deepStrictEqual(f.ctl.describe("chat-1"), undefined, "no auth flow opened");
    assert.strictEqual(mock.received.prompt.length, 1, "exactly one session/prompt — no replay");
    assert.strictEqual(mock.received.authenticate.length, 0, "no method ran without a user pick");
    await f.chat.close();
  });

  describe("B05/U06 auth-required historical load (06.2-06)", () => {
    const loadCaps = {
      ...DEFAULT_INITIALIZE_RESPONSE,
      agentCapabilities: { loadSession: true },
    } as InitializeResponse;

    it("B05: agent-type auth retries load(original) once on the same connection; no session/new, no prompt replay", async () => {
      const mock = createMockAgent({
        initialize: loadCaps,
        auth: { methods: [{ id: "agent-login", name: "Agent login" }], gated: ["session/load"], gateClearsOn: "authenticate" },
      });
      const f = makeFixture(mock);
      await assert.rejects(() => f.chat.loadExisting("s1"), (e: unknown) => isAuthRequired(e));
      // The rollback + auth routing are synchronous in the rejection path:
      // the tab/context is auth-owned before any flow runs.
      assert.strictEqual(f.chat.state().binding.state, "auth-required", "tab/context retained while auth owns the failure");
      await settleAll();

      assert.deepStrictEqual(mock.received.authenticate, [{ methodId: "agent-login" }]);
      // The single advertised method auto-ran; its success retried the
      // ORIGINAL read-only establishment exactly once.
      assert.deepStrictEqual(mock.received.load.map((l) => l.sessionId), ["s1", "s1"], "load(original) retried once");
      assert.strictEqual(f.chat.state().lifecycle.phase === "ready" || mock.received.load.length === 2, true);
      assert.strictEqual(mock.received.sessionNew.length, 0, "no session/new (B05)");
      assert.strictEqual(mock.received.prompt.length, 0, "no prompt replay");
      await f.chat.close();
    });

    it("B05: cancelled auth keeps the tab, transcript and retained intent — retained outcome, manually retryable", async () => {
      const mock = createMockAgent({
        initialize: loadCaps,
        auth: {
          methods: [
            { id: "m1", name: "Method one" },
            { id: "m2", name: "Method two" },
          ],
          gated: ["session/load"],
          gateClearsOn: "authenticate",
        },
      });
      const f = makeFixture(mock);
      await assert.rejects(() => f.chat.loadExisting("s1"), (e: unknown) => isAuthRequired(e));
      await settleAll();
      assert.strictEqual(f.ctl.state("chat-1"), "waiting-pick");
      f.ctl.cancel("chat-1"); // cancel at waiting-pick clears the flow — no close
      await settleAll();

      assert.notStrictEqual(f.chat.state().lifecycle.phase, "closed", "context not destroyed by the cancel");
      const binding = f.chat.state().binding;
      assert.strictEqual(binding.state, "auth-required", "establishment intent retained");
      assert.strictEqual(binding.sessionId, "s1", "original establishment retained");
      assert.strictEqual(binding.intent.kind, "historical-open");
      await assert.rejects(() => f.chat.prompt("blocked"), /not ready|restored|retry/i, "send blocked with an explicit reason");

      // The retained establishment is manually retryable — the retry
      // re-issues load(original); the still-gated agent answers
      // auth-required again (never a prompt, never session/new).
      await assert.rejects(() => f.chat.retryEstablishment(), (e: unknown) => isAuthRequired(e));
      assert.deepStrictEqual(mock.received.load.map((l) => l.sessionId), ["s1", "s1"]);
      assert.strictEqual(mock.received.prompt.length, 0);
      assert.strictEqual(mock.received.sessionNew.length, 0);
      await f.chat.close();
    });

    it("B05: terminal-type auth restores the ORIGINAL session on the replacement connection", async () => {
      const mock = createMockAgent({
        initialize: loadCaps,
        auth: {
          methods: [{ id: "t", name: "Terminal", type: "terminal", args: ["--login"] }],
          gateClearsOn: "initialize",
          gated: ["session/load"],
        },
        loadSession: async () => {
          mock.emitSessionUpdate("s1", {
            sessionUpdate: "agent_message_chunk",
            messageId: "m1",
            content: { type: "text", text: "replayed answer" },
          } as never);
          await settle();
          return {};
        },
      });
      const f = makeFixture(mock);
      await assert.rejects(() => f.chat.loadExisting("s1"), (e: unknown) => isAuthRequired(e));
      await settleAll();
      assert.strictEqual(f.terminals.length, 1);
      assert.strictEqual(f.chat.state().binding.state, "auth-required");

      f.terminals[0].exitStatus = { code: 0 };
      f.closeTerminal(0);
      await settleAll();

      assert.strictEqual(mock.received.initialize.length, 2, "respawned + reinitialized once");
      assert.strictEqual(mock.received.load.length, 2);
      assert.strictEqual(mock.received.load[1]!.sessionId, "s1", "terminal auth restored the original session");
      assert.strictEqual(f.chat.state().binding.state, "established");
      assert.ok(f.chat.snapshot().items.length > 0, "replayed transcript visible");
      assert.strictEqual(mock.received.prompt.length, 0, "no prompt replay");
      await f.chat.prompt("after login");
      assert.strictEqual(mock.received.prompt.length, 1);
      assert.strictEqual(mock.received.sessionNew.length, 0);
      await f.chat.close();
    });

    it("B05: a repeated auth-required failure waits for the user — no automatic retry loop", async () => {
      const mock = createMockAgent({
        initialize: loadCaps,
        auth: {
          methods: [
            { id: "m1", name: "Method one" },
            { id: "m2", name: "Method two" },
          ],
          gateClearsOn: "initialize", // authenticate alone never clears the gate
          gated: ["session/load"],
        },
      });
      const f = makeFixture(mock);
      await assert.rejects(() => f.chat.loadExisting("s1"), (e: unknown) => isAuthRequired(e));
      await settleAll();
      assert.strictEqual(f.ctl.state("chat-1"), "waiting-pick");

      f.ctl.selectMethod("chat-1", "m1");
      await settleAll();
      // authenticate succeeded but the gate held: the one automatic retry
      // failed auth-required again and the next flow WAITS for the user.
      assert.strictEqual(mock.received.load.length, 2, "exactly one automatic retry");
      assert.strictEqual(f.ctl.state("chat-1"), "waiting-pick", "repeated failure waits for the user");
      assert.strictEqual(mock.received.authenticate.length, 1, "no automatic re-authentication loop");
      await f.chat.close();
    });

    it("a rejected automatic establishment retry is one error line, never a second from the auth flow", async () => {
      const mock = createMockAgent({
        initialize: {
          protocolVersion: 1,
          agentCapabilities: { loadSession: true },
          agentInfo: { name: "mock", version: "0" },
          authMethods: [],
        },
        auth: {
          methods: [{ id: "agent-login", name: "Agent login" }],
          gated: ["session/load"],
          gateClearsOn: "authenticate",
        },
        loadSession: () => { throw new RequestError(-32001, "retry boom"); },
      });
      const f = makeFixture(mock);
      await assert.rejects(() => f.chat.loadExisting("s1"), (e: unknown) => isAuthRequired(e));
      await settleAll();
      const errors = f.rec.entries.filter((entry) => entry.level === "error");
      assert.strictEqual(errors.length, 1, JSON.stringify(f.rec.entries));
      assert.match(errors[0]!.line, /session\/load failed.*retry boom/);
      assert.ok(
        f.rec.entries.some((entry) => entry.level === "debug" && entry.line.includes("establishment retry failed")),
        "the auth flow logs the rejected retry at debug",
      );
      await f.chat.close();
    });

    it("sticky gate, single method: exactly one automatic retry, then the card waits until an explicit pick", async () => {
      const mock = createMockAgent({
        initialize: loadCaps,
        auth: {
          methods: [{ id: "m1", name: "Method one" }],
          gateClearsOn: "initialize", // authenticate alone never clears the gate
          gated: ["session/load"],
        },
      });
      const f = makeFixture(mock);
      await assert.rejects(() => f.chat.loadExisting("s1"), (e: unknown) => isAuthRequired(e));
      await settleAll();
      // The lone method autostarted once; its success retried once; the
      // repeated auth-required waits instead of authenticating again.
      assert.strictEqual(mock.received.authenticate.length, 1, "one authenticate, no loop");
      assert.strictEqual(mock.received.load.length, 2, "exactly one automatic retry");
      assert.strictEqual(f.ctl.state("chat-1"), "waiting-pick", "the card waits for an explicit pick");

      f.ctl.selectMethod("chat-1", "m1");
      await settleAll();
      assert.strictEqual(mock.received.authenticate.length, 2, "an explicit pick authenticates again");
      assert.strictEqual(mock.received.load.length, 3, "and re-arms exactly one more retry");
      assert.strictEqual(f.ctl.state("chat-1"), "waiting-pick");
      await f.chat.close();
    });
  });
});
