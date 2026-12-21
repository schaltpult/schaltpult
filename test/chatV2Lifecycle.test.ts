// V4 E: a full v2 chat over the real v2 SDK. The fake agent (test/support/
// v2Agent.ts) runs in-process over the SDK's app pair; the aggregate uses the
// production v2 peer/handlers, so every wire shape here is the real one.
//
// Invariants asserted: the prompt response never settles the turn (idle does),
// the echo is reconciled by messageId in both orders, the cancel notice is
// emitted once, replay is staged and settled around replay_complete, and a v1
// definition still speaks v1.

import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { join } from "node:path";
import {
  client as v2Client,
  type ClientApp as V2ClientApp,
} from "@agentclientprotocol/sdk/experimental/v2/unstable";
import {
  client as v1Client,
  methods as v1Methods,
} from "@agentclientprotocol/sdk/unstable";
import { createChatAggregate } from "../src/chat/chatAggregate.js";
import type { ChatAggregate, ChatConnection, ChatHooks, OutEnvelope } from "../src/chat/chatTypes.js";
import { createV2Peer } from "../src/protocol/v2/peer.js";
import { connectV2Agent } from "../src/protocol/v2/connect.js";
import { registerV2ClientHandlers } from "../src/protocol/v2/handlers.js";
import { v2ClientProfile } from "../src/protocol/v2/initialize.js";
import { protocolOf } from "../src/protocol/peer.js";
import type { AcpPeer } from "../src/protocol/peer.js";
import type { AgentDefinition, CrashInfo, SpawnedAgent } from "../src/connection/spawnTypes.js";
import { isAuthRequired } from "../src/util/errors.js";
import type { InitializeResult } from "../src/connection/initializeTypes.js";
import { createMockAgent } from "./mocks/agent.js";
import { testV1Connection } from "./support/testInitialize.js";
import { createV2Agent, type V2Agent } from "./support/v2Agent.js";
import type { TimelineItem } from "../src/timeline/types.js";
import { noopLog } from "../src/util/log.js";
import { createRecordingLog, type RecordingLog } from "./support/recordingLog.js";
import { settle, until, untilTime } from "./support/ticks.js";


function fakeSpawned(): SpawnedAgent & {
  emitStderr(line: string): void;
  emitCrash(info: CrashInfo): void;
} {
  const stderr: Array<(line: string) => void> = [];
  const crash: Array<(info: CrashInfo) => void> = [];
  return {
    child: {} as ChildProcess,
    mechanism: "posix",
    exited: new Promise<never>(() => {}),
    async kill() {},
    forceKill() {},
    onStderrLine(cb) { stderr.push(cb); },
    onCrash(cb) { crash.push(cb); },
    emitStderr(line) { for (const cb of stderr) cb(line); },
    emitCrash(info) { for (const cb of crash) cb(info); },
  };
}

type Fixture = {
  chat: ChatAggregate;
  agent: V2Agent;
  envelopes: OutEnvelope[];
  states: Array<{ lifecycle: string; turn: string }>;
  v1: ReturnType<typeof createMockAgent> | undefined;
  spawns: AgentDefinition[];
  log: RecordingLog;
  spawned: ReturnType<typeof fakeSpawned>;
};

function makeFixture(options: { protocol?: "v1" | "v2" | "auto"; auth?: boolean } = {}): Fixture {
  const envelopes: OutEnvelope[] = [];
  const states: Array<{ lifecycle: string; turn: string }> = [];
  const spawns: AgentDefinition[] = [];
  const log = createRecordingLog();
  const spawned = fakeSpawned();
  const agent = createV2Agent({ auth: options.auth === true });
  const v1 = options.protocol === "v1" ? createMockAgent() : undefined;
  const definition: AgentDefinition = {
    command: "fake",
    ...(options.protocol !== undefined ? { protocol: options.protocol } : {}),
  };
  const deps = {
    spawnAgent: (launched: AgentDefinition) => {
      spawns.push(launched);
      return spawned;
    },
    createConnection: (_child: ChildProcess, hooks: ChatHooks, _identity: unknown, launched: AgentDefinition): ChatConnection => {
      if (protocolOf(launched) === 2) {
        const app: V2ClientApp = registerV2ClientHandlers(v2Client({ name: "test" }), hooks, { log: noopLog });
        const conn = app.connect(agent.app);
        const peer = createV2Peer(conn, v2ClientProfile("test", "1"), { clientVersion: "1", logLine: () => {} });
        return { peer, close: (error) => conn.close(error) };
      }
      assert.ok(v1 !== undefined, "a v1 definition needs the v1 mock");
      const app = v1Client({ name: "test" })
        .onNotification(v1Methods.client.session.update, (ctx) => hooks.onUpdate(ctx.params));
      return testV1Connection(app.connect(v1.app));
    },
    initialize: (peer: AcpPeer): Promise<InitializeResult> => peer.initialize(),
    isAuthIntent: isAuthRequired,
    isAuthRequired,
    log: log.log,
    emit: (envelope: OutEnvelope) => envelopes.push(envelope),
    onStateChange: (state: { lifecycle: { phase: string }; turn: { phase: string } }) =>
      states.push({ lifecycle: state.lifecycle.phase, turn: state.turn.phase }),
  };
  const chat = createChatAggregate({ agentDefinition: definition, cwd: "/ws", chatId: "chat-v2", deps });
  return { chat, agent, envelopes, states, v1, spawns, log, spawned };
}

const rows = (fixture: Fixture): TimelineItem[] => fixture.chat.snapshot().items;
const users = (fixture: Fixture) => rows(fixture).filter((item) => item.type === "user") as Array<{ text: string }>;
const agents = (fixture: Fixture) => rows(fixture).filter((item) => item.type === "agent") as Array<{ text: string }>;
const notices = (fixture: Fixture) => rows(fixture).filter((item) => item.type === "notice") as Array<{ text: string; tone?: string; subLine?: string }>;
const tools = (fixture: Fixture) => rows(fixture).filter((item) => item.type === "tool") as Array<{ title: string; status: string; content: string }>;
const idle = (fixture: Fixture) => fixture.chat.state().turn.phase === "idle";
const running = (fixture: Fixture) => fixture.chat.state().turn.phase === "running";

describe("v2 chat lifecycle (V4)", () => {
  it("responds at insertion, keeps the turn running, and settles only on idle", async () => {
    const f = makeFixture({ protocol: "v2" });
    await f.chat.start();
    const prompting = f.chat.prompt("hello");
    const noticesSeen = await prompting;
    assert.equal(noticesSeen, undefined);
    assert.ok(running(f), "the prompt response must not settle the turn");
    assert.deepEqual(users(f).map((row) => row.text), ["hello"]);
    await until(() => idle(f));
    assert.deepEqual(users(f).map((row) => row.text), ["hello"], "the user_message patched the echo, not a second row");
    assert.deepEqual(agents(f).map((row) => row.text), ["Answer to: hello"]);
    assert.deepEqual(f.agent.received.prompt.map((p) => p.text), ["hello"]);
    assert.equal(f.agent.received.prompt[0]!.prompt.length, 1);
  });

  it("reconciles a user_message that arrives before the prompt response", async () => {
    const f = makeFixture({ protocol: "v2" });
    await f.chat.start();
    await f.chat.prompt("echo-before: hi");
    await until(() => idle(f));
    assert.deepEqual(users(f).map((row) => row.text), ["echo-before: hi"]);
  });

  it("patches the echo from user_message_chunk updates keyed by messageId", async () => {
    const f = makeFixture({ protocol: "v2" });
    await f.chat.start();
    await f.chat.prompt("echo-chunks");
    await until(() => idle(f));
    assert.deepEqual(users(f).map((row) => row.text), ["hello echo"]);
  });

  it("keys a second prompt's echo after the response without leaking the previous turn", async () => {
    const f = makeFixture({ protocol: "v2" });
    await f.chat.start();
    await f.chat.prompt("first echo-rename-after");
    await until(() => idle(f));
    await f.chat.prompt("second echo-rename-after");
    await until(() => idle(f));
    assert.deepEqual(users(f).map((row) => row.text), [
      "renamed: first echo-rename-after",
      "renamed: second echo-rename-after",
    ]);
  });

  it("keys a second prompt's echo when its user_message arrives before the response", async () => {
    const f = makeFixture({ protocol: "v2" });
    await f.chat.start();
    await f.chat.prompt("first echo-rename-before");
    await until(() => idle(f));
    await f.chat.prompt("second echo-rename-before");
    await until(() => idle(f));
    assert.deepEqual(users(f).map((row) => row.text), [
      "renamed: first echo-rename-before",
      "renamed: second echo-rename-before",
    ]);
  });

  it("removes only the rejected second echo", async () => {
    const f = makeFixture({ protocol: "v2" });
    await f.chat.start();
    await f.chat.prompt("first echo-rename-after");
    await until(() => idle(f));
    await assert.rejects(f.chat.prompt("second reject"), (error: unknown) => (error as { code?: number }).code === -32602);
    assert.deepEqual(users(f).map((row) => row.text), ["renamed: first echo-rename-after"]);
  });

  it("reconnects after a crash with replayFrom and no duplicate transcript rows", async () => {
    const f = makeFixture({ protocol: "v2" });
    await f.chat.start();
    await f.chat.prompt("crash first");
    await until(() => idle(f));
    assert.deepEqual(agents(f).map((row) => row.text), ["Answer to: crash first"]);
    f.spawned.emitCrash({ code: 1, signal: null, stderr: "boom" });
    await until(() => f.chat.state().lifecycle.phase === "crashed");
    await f.chat.reconnect();
    assert.deepEqual(f.agent.received.resume.at(-1), {
      sessionId: "v2-session-1",
      cwd: "/ws",
      replayFrom: { type: "start" },
    });
    assert.equal(f.chat.state().sessionId, "v2-session-1");
    // The full replay replaces the retained transcript: one copy, not two.
    assert.deepEqual(users(f).map((row) => row.text), ["crash first"]);
    assert.deepEqual(agents(f).map((row) => row.text), ["Replayed answer"]);
  });

  it("patches an existing tool on later v2 upserts and appends content chunks", async () => {
    const f = makeFixture({ protocol: "v2" });
    await f.chat.start();
    await f.chat.prompt("tools");
    await until(() => idle(f));
    const toolRows = tools(f);
    assert.equal(toolRows.length, 1, "the first update creates, later updates patch the same row");
    assert.equal(toolRows[0]!.title, "Read file");
    assert.equal(toolRows[0]!.status, "done");
    assert.match(toolRows[0]!.content, /File looks good/);
  });

  it("requires_action while a permission is pending and resumes on allow", async () => {
    const f = makeFixture({ protocol: "v2" });
    await f.chat.start();
    await f.chat.prompt("please permission");
    await until(() => f.chat.pendingInteractions().length === 1);
    assert.equal(f.chat.state().turn.phase, "waiting");
    const card = f.chat.pendingInteractions()[0]!;
    assert.equal(card.kind, "permission");
    assert.equal((card as { title: string }).title, "Smoke permission\n\nThe agent wants to continue.");
    assert.deepEqual((card as { options: unknown[] }).options, [
      { optionId: "allow", name: "Allow", kind: "allow_once" },
      { optionId: "reject", name: "Reject", kind: "reject_once" },
    ]);
    assert.equal(f.chat.resolveInteraction(card.interactionId, { outcome: { outcome: "selected", optionId: "allow" } }), true);
    await until(() => idle(f));
    assert.deepEqual(tools(f).map((row) => row.status), ["done"]);
    assert.match(agents(f).map((row) => row.text).join(""), /Permission granted/);
  });

  it("Stop sends session/cancel once and the idle cancelled confirmation notices once", async () => {
    const f = makeFixture({ protocol: "v2" });
    await f.chat.start();
    await f.chat.prompt("please stop");
    await until(() => running(f) && f.agent.received.prompt.length === 1);
    const identity = f.chat.turnIdentity();
    assert.equal(identity.status, "active");
    if (identity.status !== "active") return;
    assert.equal(await f.chat.cancelTurn(identity), true);
    assert.equal(await f.chat.cancelTurn(identity), false, "a duplicate Stop sends nothing");
    await until(() => idle(f));
    assert.equal(f.agent.received.cancel.length, 1);
    assert.equal(notices(f).filter((row) => row.text === "turn cancelled").length, 1);
    assert.match(agents(f).map((row) => row.text).join(""), /stopped\./);
  });

  it("shows agent-initiated work as a running turn that Stop can cancel", async () => {
    const f = makeFixture({ protocol: "v2" });
    await f.chat.start();
    await f.chat.prompt("agent-work");
    await until(() => idle(f));
    // No prompt of ours is pending; the agent starts foreground work anyway.
    await until(() => running(f));
    assert.match(agents(f).map((row) => row.text).join(""), /Pursuing a background goal/);
    const identity = f.chat.turnIdentity();
    if (identity.status !== "active") throw new Error("no active turn");
    assert.equal(await f.chat.cancelTurn(identity), true);
    await until(() => idle(f));
    assert.equal(f.agent.received.cancel.length, 1);
    assert.match(agents(f).map((row) => row.text).join(""), /goal stopped\./);
  });

  it("withdraws the echo for a held prompt cancelled before insertion", async () => {
    const f = makeFixture({ protocol: "v2" });
    await f.chat.start();
    const prompting = f.chat.prompt("cancel-held").then(
      () => undefined,
      (error: unknown) => error,
    );
    await until(() => running(f) && f.agent.received.prompt.length === 1);
    const identity = f.chat.turnIdentity();
    if (identity.status !== "active") throw new Error("no active turn");
    assert.equal(await f.chat.cancelTurn(identity), true);
    await prompting;
    await until(() => idle(f));
    assert.deepEqual(users(f), [], "a never-inserted prompt leaves no user row");
    assert.equal(notices(f).filter((row) => row.text === "turn cancelled").length, 1);
  });

  it("reports an error after insertion as an error notice and keeps the echo", async () => {
    const f = makeFixture({ protocol: "v2" });
    await f.chat.start();
    await f.chat.prompt("error-after");
    await until(() => idle(f));
    assert.deepEqual(users(f).map((row) => row.text), ["error-after"]);
    // 4A: the fake agent's -32000 is the standard "auth required" code, so the row is that
    // headline (a warning) and the agent's own text moves to the row's detail.
    const failure = notices(f).find((row) => row.text === "The agent needs you to log in.");
    assert.equal(failure?.subLine, "the work failed");
    assert.equal(failure?.tone, "warning");
  });

  it("withdraws the echo on a pre-insertion rejection", async () => {
    const f = makeFixture({ protocol: "v2" });
    await f.chat.start();
    await assert.rejects(f.chat.prompt("reject"), (error: unknown) => (error as { code?: number }).code === -32602);
    assert.deepEqual(users(f), []);
    assert.ok(idle(f));
  });

  it("resumes with replay, settles the snapshot after replay_complete and keeps the transcript", async () => {
    const f = makeFixture({ protocol: "v2" });
    await f.chat.loadExisting("v2-history");
    assert.deepEqual(f.agent.received.resume.at(-1), {
      sessionId: "v2-history",
      cwd: "/ws",
      replayFrom: { type: "start" },
    });
    assert.ok(f.chat.state().binding.state === "established");
    assert.ok(
      f.log.entries.some((entry) => entry.level === "debug" && entry.line.includes("replay_complete ended the restore window")),
      "replay completion is a debug trace",
    );
    assert.deepEqual(users(f).map((row) => row.text), ["Earlier question"]);
    assert.deepEqual(agents(f).map((row) => row.text), ["Replayed answer"]);
    assert.equal(notices(f).some((row) => row.text.includes("Earlier messages unavailable")), false);
    assert.ok(idle(f));
    const options = f.chat.sessionOptions();
    assert.equal(options?.source, "configOptions");
    if (options?.source === "configOptions") {
      assert.deepEqual(options.options.map((option) => option.id), ["mode"], "boolean options are withheld this round");
      assert.equal(options.options[0]!.category, "mode");
    }
    assert.deepEqual(f.chat.availableCommands()?.map((command) => command.name), ["test"]);
  });

  it("rolls back the staged replay when the resume response fails", async () => {
    const f = makeFixture({ protocol: "v2" });
    await assert.rejects(f.chat.loadExisting("v2-fail"));
    // The pre-replay timeline is restored and the binding stays failed-open.
    // As on v1, a replayed frame whose message id the client had never seen
    // is retained as a new observation rather than discarded.
    assert.equal(f.chat.state().binding.state, "failed-open");
    assert.ok(
      f.log.entries.some((entry) => entry.level === "debug" && entry.line.includes("replay_complete ended the restore window")),
      "replay completion is a debug trace",
    );
    assert.ok(notices(f).some((row) => row.text.startsWith("Couldn't load this session:")));
    assert.deepEqual(users(f).map((row) => row.text), ["Earlier question"]);
  });

  it("classifies -32002 with data.sessionId as a gone session", async () => {
    const f = makeFixture({ protocol: "v2" });
    await assert.rejects(f.chat.loadExisting("v2-gone"), (error: unknown) => (error as { code?: number }).code === -32002);
    assert.ok(notices(f).some((row) => row.text.includes("no longer exists")));
    const binding = f.chat.state().binding;
    assert.equal(binding.state === "failed-open" ? binding.reason : undefined, "gone");
  });

  it("reopens without replay through resume and keeps the no-transcript notice", async () => {
    const f = makeFixture({ protocol: "v2" });
    await f.chat.resumeExisting("v2-history");
    assert.deepEqual(f.agent.received.resume.at(-1), { sessionId: "v2-history", cwd: "/ws" });
    assert.ok(notices(f).some((row) => row.text.includes("Earlier messages unavailable")));
    assert.deepEqual(users(f), []);
  });

  it("authenticates through auth/login", async () => {
    const f = makeFixture({ protocol: "v2", auth: true });
    await f.chat.start();
    assert.deepEqual(f.chat.authMethods().map((method) => method.id), ["agent-login"]);
    await f.chat.authenticate("agent-login");
    assert.equal(f.agent.received.login.length, 1);
  });

  it("holds a queued prompt until the turn settles, then delivers it (queue drain gate)", async () => {
    const f = makeFixture({ protocol: "v2" });
    await f.chat.start();
    await f.chat.prompt("slow first");
    await until(() => running(f) && f.agent.received.prompt.length === 1);
    f.chat.enqueuePrompt("queued");
    // The queue drains only after the turn settles; nothing is sent mid-turn.
    for (let i = 0; i < 20; i += 1) await settle();
    assert.equal(f.agent.received.prompt.length, 1, "the queued prompt waits for the turn to settle");
    assert.equal(f.chat.queuedProjection().count, 1);
    let released = f.agent.releaseSlow();
    for (let i = 0; i < 200 && !released; i += 1) {
      await settle();
      released = f.agent.releaseSlow();
    }
    assert.equal(released, true, "the slow work reached its release gate");
    await until(() => f.agent.received.prompt.length === 2, "queued prompt drained after idle", 400);
    assert.equal(f.agent.received.prompt[1]!.text, "queued");
    await until(() => users(f).length === 2);
    await until(() => agents(f).some((row) => row.text.includes("Answer to: queued")));
    await until(() => idle(f));
    assert.deepEqual(users(f).map((row) => row.text), ["slow first", "queued"], "queued prompts deliver after settlement");
  });

  it("drives a turn over a real child process and the NDJSON transport", async () => {
    const child = spawn(process.execPath, ["--no-warnings", join(process.cwd(), "test/support/v2Agent.ts")], {
      env: { ...process.env, ACP_V2_AGENT_CHILD: "1" },
      stdio: ["pipe", "pipe", "pipe"],
    });
    const exited = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolve) =>
      child.once("exit", (code, signal) => resolve({ code, signal })));
    let chat: ReturnType<typeof createChatAggregate> | undefined;
    try {
      const spawned: SpawnedAgent = {
        child,
        mechanism: "posix",
        exited,
        async kill() {
          child.kill("SIGTERM");
          await exited;
        },
        forceKill() {
          child.kill("SIGKILL");
        },
        onStderrLine(callback) {
          child.stderr?.on("data", (chunk: Buffer) => callback(String(chunk)));
        },
        onCrash(callback) {
          void exited.then((info) => {
            if (info.code !== null && info.code !== 0) callback({ ...info, stderr: "" });
          });
        },
      };
      const envelopes: OutEnvelope[] = [];
      chat = createChatAggregate({
        agentDefinition: { command: "child", protocol: "v2" },
        cwd: "/ws",
        chatId: "chat-v2-child",
        deps: {
          spawnAgent: () => spawned,
          createConnection: (connectionChild, hooks) => connectV2Agent({
            child: connectionChild,
            hooks,
            clientName: "test",
            clientVersion: "1",
            profile: v2ClientProfile("test", "1"),
            log: noopLog,
            logLine: () => {},
          }),
          initialize: (peer) => peer.initialize(),
          isAuthIntent: isAuthRequired,
          isAuthRequired,
          log: noopLog,
          emit: (envelope: OutEnvelope) => envelopes.push(envelope),
          onStateChange: () => {},
        },
      });
      await chat.start();
      await chat.prompt("hello child");
      await untilTime(() => chat!.state().turn.phase === "idle", 15_000, "real-child turn idle");
      const texts = chat.snapshot().items
        .filter((item) => item.type === "agent")
        .map((item) => (item as { text: string }).text);
      assert.deepEqual(texts, ["Answer to: hello child"]);
    } finally {
      await chat?.dispose().catch(() => {});
      if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
      await exited;
    }
  });

  it("still speaks v1 for a v1 definition", async () => {
    const f = makeFixture({ protocol: "v1" });
    await f.chat.start();
    await f.chat.prompt("hi");
    const init = f.v1!.received.initialize[0] as { protocolVersion: number; clientCapabilities?: unknown; clientInfo?: unknown; info?: unknown };
    assert.equal(init.protocolVersion, 1);
    assert.ok(init.clientCapabilities !== undefined);
    assert.equal(init.info, undefined);
    const newSession = f.v1!.received.sessionNew[0] as { mcpServers?: unknown };
    assert.deepEqual(newSession.mcpServers, []);
    assert.equal(f.spawns[0]!.protocol, "v1");
  });
});
