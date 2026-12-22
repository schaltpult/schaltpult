// N-6 characterisation: the connection-lifecycle and health branch arms that
// the existing aggregate tests never executed (found with an instrumented copy
// of the aggregate before the chatLifecycle/chatHealth move). Recorded against
// the UNCHANGED aggregate; the assertions pin observable facts only (rejection
// text, binding/lifecycle state, wire calls, logs), so the same file must stay
// green after the move.

import assert from "node:assert/strict";
import type { ChildProcess } from "node:child_process";
import { RequestError } from "@agentclientprotocol/sdk/unstable";
import { createChatAggregate } from "../src/chat/chatAggregate.js";
import type {
  ChatAggregate,
  ChatAggregateDeps,
  ChatConnection,
  ChatHooks,
  OutEnvelope,
} from "../src/chat/chatTypes.js";
import { ProtocolVersionMismatchError } from "../src/connection/connection.js";
import type { SessionBinding } from "../src/connection/sessionBinding.js";
import type { InitializeResult, PeerCapabilities } from "../src/connection/initializeTypes.js";
import type { AgentDefinition } from "../src/connection/spawnTypes.js";
import type { TurnHealth, TurnWatchdog } from "../src/host/turnWatchdog.js";
import { messageText } from "../src/messages/catalog.js";
import type { AcpPeer, OpenSessionParams, PromptResult } from "../src/protocol/peer.js";
import type { ProtocolVersion } from "../src/domain/agentProtocol.js";
import { noopLog, type Log } from "../src/util/log.js";
import { deferred } from "./support/deferred.js";
import { fakePeer } from "./support/fakePeer.js";
import { fakeSpawned } from "./support/fakeSpawned.js";
import { createRecordingLog, type RecordedLogLine } from "./support/recordingLog.js";
import { waitFor } from "./support/waitFor.js";

type Spawned = ReturnType<typeof fakeSpawned>;

const baseCapabilities = (): PeerCapabilities => ({
  loadSession: true,
  prompt: true,
  mcp: true,
  session: true,
  sessionList: true,
  sessionResume: true,
  sessionClose: true,
  auth: false,
  providers: false,
  nes: false,
  promptImage: true,
  promptAudio: true,
  promptEmbeddedContext: true,
  sessionDelete: false,
  sessionTitle: false,
  sessionFork: false,
  sessionOptions: false, authStatus: false, authLogout: false,
  additionalDirectories: true,
  mcpStdio: true,
  mcpHttp: true,
  heldPromptCancel: false,
});

const AUTH_FAILURE = new Error("auth-required");
const isAuth = (error: unknown): boolean => error === AUTH_FAILURE;
const response = (): PromptResult => ({ accepted: {}, completion: "response", stopReason: "end_turn" });

type FixtureOptions = {
  /** The definition's protocol setting; defaults to the peer version. */
  setting?: AgentDefinition["protocol"];
  version?: ProtocolVersion;
  /** Overrides what the peer's session/load|resume answers. */
  openSession?(params: OpenSessionParams): Promise<unknown>;
  /** Overrides the initialize answer for one attempt (negotiated version). */
  initialize?(attempt: number, version: ProtocolVersion | undefined): Promise<InitializeResult>;
  /** The spawn seam: wrap or replace the spawned double. */
  spawn?(spawned: Spawned, count: number): Spawned;
  /** Called synchronously inside every onStateChange publication. */
  onPublish?(count: number, phase: string): void;
  deferPrompts?: boolean;
  onLog?(line: string): void;
};

type Fixture = {
  chat: ChatAggregate;
  caps: PeerCapabilities;
  spawns: Spawned[];
  hooks: ChatHooks[];
  logs: string[];
  logEntries: RecordedLogLine[];
  openCalls: OpenSessionParams[];
  prompts: Array<ReturnType<typeof deferred<PromptResult>>>;
  publications: number;
  bindings: SessionBinding[];
  envelopes: OutEnvelope[];
};

function makeFixture(options: FixtureOptions = {}): Fixture {
  const version: ProtocolVersion = options.version ?? 1;
  const caps = baseCapabilities();
  const spawns: Spawned[] = [];
  const hooks: ChatHooks[] = [];
  const logs: string[] = [];
  const recorded = createRecordingLog();
  const log: Log = {
    error: (line) => { recorded.log.error(line); logs.push(line); options.onLog?.(line); },
    warn: (line) => { recorded.log.warn(line); logs.push(line); options.onLog?.(line); },
    info: (line) => { recorded.log.info(line); logs.push(line); options.onLog?.(line); },
    debug: (line) => { recorded.log.debug(line); logs.push(line); options.onLog?.(line); },
  };
  const openCalls: OpenSessionParams[] = [];
  const prompts: Fixture["prompts"] = [];
  let initializeAttempts = 0;
  const f = { caps, spawns, hooks, logs, logEntries: recorded.entries, openCalls, prompts, publications: 0, bindings: [], envelopes: [] } as unknown as Fixture;
  const peerFor = (peerVersion: ProtocolVersion): AcpPeer => ({
    ...fakePeer(peerVersion),
    initialize: async (): Promise<InitializeResult> => ({
      protocolVersion: peerVersion,
      agentInfo: { name: "fake", version: "1" },
      capabilities: caps,
      authMethods: [],
    }),
    openSession: async (params) => {
      openCalls.push(params);
      return options.openSession ? options.openSession(params) : {};
    },
    prompt: (_params) => {
      if (options.deferPrompts !== true) return Promise.resolve(response());
      const pending = deferred<PromptResult>();
      prompts.push(pending);
      return pending.promise;
    },
  });
  const definition: AgentDefinition = {
    command: "fake",
    protocol: options.setting ?? (version === 2 ? "v2" : "v1"),
  };
  const deps: ChatAggregateDeps = {
    spawnAgent: () => {
      const spawned = options.spawn ? options.spawn(fakeSpawned(), spawns.length) : fakeSpawned();
      spawns.push(spawned);
      return spawned;
    },
    createConnection: (_child: ChildProcess, chatHooks: ChatHooks, _identity, definition): ChatConnection => {
      hooks.push(chatHooks);
      // The lifecycle resolves the attempt's protocol into the definition it passes.
      return { peer: peerFor(definition.protocol === "v2" ? 2 : definition.protocol === "v1" ? 1 : version), close: () => {} };
    },
    initialize: (peer) => {
      initializeAttempts += 1;
      if (options.initialize !== undefined) return options.initialize(initializeAttempts, peer.protocolVersion);
      return peer.initialize();
    },
    isAuthIntent: isAuth,
    isAuthRequired: isAuth,
    log,
    emit: (envelope: OutEnvelope) => { f.envelopes.push(envelope); },
    onStateChange: (state) => {
      if (state.binding !== undefined) f.bindings.push(state.binding);
      f.publications += 1;
      options.onPublish?.(f.publications, state.lifecycle.phase);
    },
  };
  f.chat = createChatAggregate({ agentDefinition: definition, cwd: "/ws", chatId: "lifecycle-char", deps });
  return f;
}

describe("connection lifecycle characterisation (N-6)", () => {
  const open: ChatAggregate[] = [];
  const make = (options?: FixtureOptions): Fixture => {
    const fixture = makeFixture(options);
    open.push(fixture.chat);
    return fixture;
  };
  afterEach(async () => {
    while (open.length > 0) await open.pop()!.dispose();
  });

  describe("entry guards", () => {
    it("refuses a second start, a reopen on a started chat, and any start after dispose", async () => {
      const f = make();
      await f.chat.start();
      await assert.rejects(f.chat.start(), /chat already started/);
      await assert.rejects(f.chat.loadExisting("s1"), /chat already started/);
      await assert.rejects(f.chat.resumeExisting("s1"), /chat already started/);
      await f.chat.dispose();
      await assert.rejects(f.chat.start(), /chat disposed/);
      await assert.rejects(f.chat.loadExisting("s1"), /chat disposed/);
      await assert.rejects(f.chat.resumeExisting("s1"), /chat disposed/);
      assert.equal(f.spawns.length, 1, "no guard spawned a second process");
    });

    it("cancelLoad and retryEstablishment before start do nothing / refuse", async () => {
      const f = make();
      f.chat.cancelLoad();
      await assert.rejects(f.chat.retryEstablishment(), /chat disposed or not started/);
      assert.equal(f.spawns.length, 0);
    });

    it("refuses a retry with no retained intent on a live connection", async () => {
      const f = make();
      await f.chat.start();
      assert.equal(f.chat.retainedEstablishment(), false);
      await assert.rejects(f.chat.retryEstablishment(), /no retained establishment intent to retry/);
    });
  });

  describe("a chat disposed while establishment is mid-flight", () => {
    it("never spawns when dispose lands on the spawnStarted publication", async () => {
      let f!: Fixture;
      f = make({ onPublish: (count) => { if (count === 1) void f.chat.dispose(); } });
      await f.chat.start();
      assert.equal(f.spawns.length, 0, "establish returned before spawning");
    });

    it("kills a process spawned for a chat retired during the spawn", async () => {
      let f!: Fixture;
      f = make({ spawn: (spawned) => { void f.chat.dispose(); return spawned; } });
      await f.chat.start();
      assert.equal(f.spawns.length, 1);
      assert.ok(f.spawns[0]!.killCount >= 1, "the late process is killed");
      assert.equal(f.hooks.length, 0, "no connection was created");
    });

    it("kills a process whose chat retired while its crash callback was registered", async () => {
      let f!: Fixture;
      f = make({
        spawn: (spawned) => {
          const register = spawned.onCrash.bind(spawned);
          spawned.onCrash = (cb) => { register(cb); void f.chat.dispose(); };
          return spawned;
        },
      });
      await f.chat.start();
      assert.ok(f.spawns[0]!.killCount >= 1);
      assert.equal(f.hooks.length, 0, "no connection was created");
    });

    it("swallows an initialize failure when dispose lands on the error publication", async () => {
      let f!: Fixture;
      f = make({
        initialize: async () => { throw new Error("initialize-boom"); },
        onPublish: (_count, phase) => { if (phase === "error") void f.chat.dispose(); },
      });
      await f.chat.start();
      await f.chat.dispose();
      assert.equal(f.chat.state().lifecycle.phase, "closed");
    });

    it("loadExisting returns without a load RPC when dispose lands on the ready publication", async () => {
      let f!: Fixture;
      f = make({ onPublish: (_count, phase) => { if (phase === "ready") void f.chat.dispose(); } });
      await f.chat.loadExisting("s1");
      assert.equal(f.openCalls.length, 0);
    });

    it("drops the late load response of a chat disposed during the RPC", async () => {
      const gate = deferred<unknown>();
      const f = make({ openSession: () => gate.promise });
      const loading = f.chat.loadExisting("s1");
      await waitFor(() => f.openCalls.length === 1, "the load RPC");
      await f.chat.dispose();
      gate.resolve({});
      await loading;
      assert.equal(f.chat.state().binding.state, "opening-existing", "the late response committed nothing");
    });

    it("drops the late restore response of a chat disposed during reconnect", async () => {
      const gate = deferred<unknown>();
      let blocked = false;
      const f = make({ openSession: () => (blocked ? gate.promise : Promise.resolve({})) });
      await f.chat.start();
      await f.chat.prompt("first");
      blocked = true;
      const reconnecting = f.chat.reconnect();
      await waitFor(() => f.openCalls.length === 1, "the restore RPC");
      await f.chat.dispose();
      gate.resolve({});
      await reconnecting;
      assert.notEqual(f.chat.state().binding.state, "established");
    });

    it("reconnect stops at the authSucceeded publication when disposed there", async () => {
      let f!: Fixture;
      let armed = 0;
      f = make({ onPublish: (count) => { if (armed > 0 && count === armed) void f.chat.dispose(); } });
      await f.chat.start();
      armed = f.publications + 1;
      await f.chat.reconnect();
      assert.equal(f.spawns.length, 1, "no second spawn");
    });

    it("reconnect stops at the spawnStarted publication when disposed there", async () => {
      let f!: Fixture;
      let armed = 0;
      f = make({ onPublish: (count) => { if (armed > 0 && count === armed) void f.chat.dispose(); } });
      await f.chat.start();
      armed = f.publications + 2;
      await f.chat.reconnect();
      assert.equal(f.spawns.length, 1, "no second spawn");
    });
  });

  describe("the v1 fallback of an auto agent", () => {
    it("logs a failed kill of the discarded v2 attempt and stops if the chat closed at the fallback", async () => {
      let f!: Fixture;
      f = make({
        setting: "auto",
        version: 1,
        spawn: (spawned, count) => {
          if (count === 0) spawned.kill = async () => { throw new Error("kill-boom"); };
          return spawned;
        },
        initialize: async (attempt, peerVersion) => {
          if (attempt === 1) throw new ProtocolVersionMismatchError(1);
          return {
            protocolVersion: peerVersion ?? 1,
            agentInfo: { name: "fake", version: "1" },
            capabilities: f.caps,
            authMethods: [],
          };
        },
        onLog: (line) => { if (line.includes("reconnected with v1")) void f.chat.dispose(); },
      });
      await f.chat.start();
      assert.equal(f.spawns.length, 2, "exactly one fallback spawn");
      assert.ok(
        f.logs.some((line) => line.includes("chatAggregate: ownedRetirement: kill failed")),
        "the discarded attempt's kill failure is logged through the chat prefix",
      );
      assert.ok(
        f.logEntries.some((entry) => entry.level === "error" && entry.line.includes("chatAggregate: ownedRetirement: kill failed")),
        "the kill failure is logged at error level",
      );
      assert.ok(
        !f.chat.state().lifecycle.phase.startsWith("ready"),
        "the chat was closed before the fallback notice",
      );
    });
  });

  describe("reopen capability gates", () => {
    it("refuses a v2 load the agent cannot replay with the v2 sentence", async () => {
      const f = make({ version: 2 });
      f.caps.loadSession = false;
      await assert.rejects(f.chat.loadExisting("s1"), (error: Error) => error.message === messageText("session.reopen-unsupported-v2"));
      assert.equal(f.openCalls.length, 0);
      assert.equal(f.chat.state().binding.state, "failed-open");
    });

    it("refuses a resume the agent does not advertise", async () => {
      const f = make({ version: 1 });
      f.caps.sessionResume = false;
      await assert.rejects(f.chat.resumeExisting("s1"), (error: Error) => error.message === messageText("session.resume-unsupported"));
      assert.equal(f.openCalls.length, 0);
    });
  });

  describe("retryEstablishment", () => {
    it("refuses a retained reconnect-restore when the live record no longer offers load or resume", async () => {
      let failOpen = false;
      const f = make({ openSession: async () => { if (failOpen) throw AUTH_FAILURE; return {}; } });
      await f.chat.start();
      await f.chat.prompt("first");
      failOpen = true;
      await f.chat.reconnect();
      assert.equal(f.chat.state().binding.state, "auth-required");
      assert.equal(f.chat.retainedEstablishment(), true);
      f.caps.sessionResume = false;
      f.caps.loadSession = false;
      await assert.rejects(f.chat.retryEstablishment(), /session\/load and session\/resume are not advertised on this connection/);
      const binding = f.chat.state().binding;
      assert.equal(binding.state, "failed-open");
      assert.equal(binding.state === "failed-open" ? binding.reason : undefined, "unsupported");
    });

    it("logs one error line with the reason when a retry is refused for missing capabilities", async () => {
      let failOpen = false;
      const f = make({ openSession: async () => { if (failOpen) throw AUTH_FAILURE; return {}; } });
      await f.chat.start();
      await f.chat.prompt("first");
      failOpen = true;
      await f.chat.reconnect();
      f.caps.sessionResume = false;
      f.caps.loadSession = false;
      const before = f.logEntries.length;
      await assert.rejects(f.chat.retryEstablishment(), /session\/load and session\/resume are not advertised on this connection/);
      const errors = f.logEntries.slice(before).filter((entry) => entry.level === "error");
      assert.equal(errors.length, 1, errors.map((entry) => entry.line).join("\n"));
      assert.match(errors[0]!.line, /session\/load and session\/resume are not advertised on this connection/);
    });

    for (const scenario of [
      { name: "a v1 load", version: 1 as const, mode: "load" as const, drop: "loadSession" as const, text: "session/load is not advertised by this connection — the session cannot be reopened" },
      { name: "a v2 load", version: 2 as const, mode: "load" as const, drop: "loadSession" as const, text: "session/resume is not advertised by this connection — the session cannot be reopened" },
      { name: "a resume", version: 1 as const, mode: "resume" as const, drop: "sessionResume" as const, text: "session/resume is not advertised by this connection — the session cannot be resumed" },
    ]) {
      it(`refuses a retained historical open (${scenario.name}) that the live record no longer offers`, async () => {
        const f = make({ version: scenario.version, openSession: async () => { throw AUTH_FAILURE; } });
        const reopening = scenario.mode === "load" ? f.chat.loadExisting("s1") : f.chat.resumeExisting("s1");
        await assert.rejects(reopening, (error: unknown) => error === AUTH_FAILURE);
        assert.equal(f.chat.state().binding.state, "auth-required");
        f.caps[scenario.drop] = false;
        await assert.rejects(f.chat.retryEstablishment(), (error: Error) => error.message === scenario.text);
        const binding = f.chat.state().binding;
        assert.equal(binding.state, "failed-open");
        assert.equal(binding.state === "failed-open" ? binding.reason : undefined, "unsupported");
      });
    }
  });

  describe("crash handling", () => {
    it("stops handling a crash when dispose lands on the processExited publication", async () => {
      let f!: Fixture;
      f = make({
        deferPrompts: true,
        onPublish: (_count, phase) => { if (phase === "crashed") void f.chat.dispose(); },
      });
      await f.chat.start();
      void f.chat.prompt("running").catch(() => {});
      await waitFor(() => f.prompts.length === 1, "the running turn");
      f.spawns[0]!.emitCrash({ code: 1, signal: null, stderr: "boom" });
      await f.chat.dispose();
      assert.equal(f.chat.state().lifecycle.phase, "closed");
    });

    it("stops handling a crash when a pending request's teardown response disposes the chat", async () => {
      const f = make();
      await f.chat.start();
      f.hooks[0]!.trackAgentRequest("req-1", {
        responder: { respond: () => { void f.chat.dispose(); }, respondWithError: () => {} },
        cancelledResult: { outcome: { outcome: "cancelled" } },
      });
      f.spawns[0]!.emitCrash({ code: 1, signal: null, stderr: "boom" });
      await f.chat.dispose();
      assert.equal(f.chat.state().lifecycle.phase, "closed");
    });
  });

  describe("stall dismissal", () => {
    it("reports a stale target when a stall is current but no live turn owns it", async () => {
      let onHealth!: (health: TurnHealth) => void;
      const watchdog: TurnWatchdog = {
        configure: () => {},
        turnState: () => {},
        progress: () => {},
        descendantWait: () => {},
        settle: () => {},
        retire: () => {},
        health: () => ({ state: "healthy" }),
        dispose: () => {},
      };
      const chat = createChatAggregate({
        agentDefinition: { command: "fake", protocol: "v1" },
        cwd: "/ws",
        chatId: "health-char",
        deps: {
          spawnAgent: () => fakeSpawned(),
          createConnection: (): ChatConnection => ({ peer: fakePeer(1), close: () => {} }),
          initialize: (peer) => peer.initialize(),
          isAuthIntent: isAuth,
          isAuthRequired: isAuth,
          log: noopLog,
          emit: () => {},
          onStateChange: () => {},
          createWatchdog: (inputs) => { onHealth = inputs.onHealthChange; return watchdog; },
        },
      });
      open.push(chat);
      assert.equal(chat.dismissHealth(), "no-stall");
      onHealth({ state: "possibly-stalled", secondsSinceProgress: 90, thresholdSeconds: 60 });
      assert.equal(chat.turnHealth().state, "possibly-stalled");
      assert.equal(chat.dismissHealth(), "stale", "an idle chat has no live turn to dismiss a stall for");
      assert.equal(chat.healthDismissed(), false);
    });
  });
});


describe("establishment failure table (failure helpers)", () => {
  const open: ChatAggregate[] = [];
  const make = (options?: FixtureOptions): Fixture => {
    const fixture = makeFixture(options);
    open.push(fixture.chat);
    return fixture;
  };
  afterEach(async () => {
    while (open.length > 0) await open.pop()!.dispose();
  });

  const failureErrors = {
    auth: AUTH_FAILURE,
    gone: new RequestError(-32002, "Resource not found", { sessionId: "s1" }),
    other: new Error("boom-other"),
  } as const;

  const expectedFinalBinding = (
    path: "open" | "restore",
    kind: "auth" | "gone" | "other",
  ): SessionBinding => {
    const intent = path === "open"
      ? { kind: "historical-open" as const, mode: "load" as const }
      : { kind: "reconnect-restore" as const };
    if (kind === "auth") return { state: "auth-required", sessionId: "s1", intent };
    return {
      state: "failed-open",
      sessionId: "s1",
      reason: kind === "gone" ? "gone" : "error",
      intent,
    };
  };

  const expectedNotices = (path: "open" | "restore", kind: "auth" | "gone" | "other") => {
    if (kind === "auth") return [];
    if (kind === "gone") {
      return [{
        text: messageText(path === "open" ? "session.gone-open" : "session.gone-restore"),
        tone: "error",
      }];
    }
    return [{
      text: messageText(path === "open" ? "session.open-failed" : "session.restore-failed", { reason: "boom-other" }),
      tone: "error",
    }];
  };

  for (const path of ["open", "restore"] as const) {
    for (const kind of ["auth", "gone", "other"] as const) {
      it(`${path} failure ${kind}: bindings, notices and rethrow`, async () => {
        const error = failureErrors[kind];
        const f = make({
          version: 1,
          openSession: async () => { throw error; },
        });
        if (path === "open") {
          await assert.rejects(f.chat.loadExisting("s1"), (thrown: unknown) => thrown === error);
        } else {
          await f.chat.start();
          await f.chat.prompt("seed");
          f.bindings.length = 0;
          f.envelopes.length = 0;
          await f.chat.reconnect();
        }
        const transitions: SessionBinding[] = [];
        for (const binding of f.bindings) {
          if (transitions.length === 0 || JSON.stringify(transitions.at(-1)) !== JSON.stringify(binding)) {
            transitions.push(binding);
          }
        }
        const expectedTransitions: SessionBinding[] = path === "open"
          ? [
              { state: "provisional", intent: { kind: "first-send" } },
              { state: "opening-existing", sessionId: "s1", intent: { kind: "historical-open", mode: "load" } },
              expectedFinalBinding(path, kind),
            ]
          : [
              { state: "established", sessionId: "s1", intent: { kind: "first-send" } },
              {
                state: "restoration-required",
                sessionId: "s1",
                intent: { kind: "reconnect-restore" },
                transcript: "retain",
              },
              expectedFinalBinding(path, kind),
            ];
        assert.deepEqual(transitions, expectedTransitions);
        const notices = f.envelopes
          .filter((envelope: OutEnvelope) => envelope.op.kind === "append" && envelope.op.item.type === "notice")
          .map((envelope: OutEnvelope) => {
            const item = envelope.op.kind === "append" ? envelope.op.item : undefined;
            return {
              text: (item as { text: string }).text,
              tone: (item as { tone?: string }).tone,
            };
          });
        assert.deepEqual(notices, expectedNotices(path, kind));
      });
    }
  }
});
