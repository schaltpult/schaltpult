// Quick 261007-h2w: pre-session option picks (record-then-apply). A fresh
// chat accepts model/reasoning picks before the first message; the first
// send applies them between session/new and session/prompt; failures report
// through onOptionError without aborting the turn; established sessions
// never inherit stale picks.

import assert from "node:assert/strict";
import { deliverV1 } from "./support/v1Updates.js";
import { client, methods, RequestError, type ClientConnection } from "@agentclientprotocol/sdk/unstable";
import type { ChildProcess } from "node:child_process";
import { createChatAggregate } from "../src/chat/chatAggregate.js";
import type { ChatAggregate, ChatConnection, ChatHooks, OutEnvelope } from "../src/chat/chatTypes.js";
import type { AgentDefinition, CrashInfo, SpawnedAgent } from "../src/connection/spawnTypes.js";
import type { SessionOptionsView } from "../src/domain/acpProjection.js";
import { agentProtocolFingerprint } from "../src/protocol/negotiate.js";
import { isAuthRequired } from "../src/util/errors.js";
import { createMockAgent, DEFAULT_INITIALIZE_RESPONSE, type MockAgentOverrides } from "./mocks/agent.js";
import { TEST_CLIENT_VERSION, testV1Connection } from "./support/testInitialize.js";
import type { AcpPeer } from "../src/protocol/peer.js";
import { deferred } from "./support/deferred.js";
import { settle } from "./support/ticks.js";
import { noopLog } from "../src/util/log.js";

/** The configOptions branch of a view, or undefined for any other source. */
function configs(view: SessionOptionsView | undefined) {
  return view?.source === "configOptions" ? view : undefined;
}

const agentDefinition: AgentDefinition = { command: "mock", args: [] };

const MODE_OPTION = {
  id: "thought_level_anna", name: "Thought", category: "thought_level", type: "select" as const, currentValue: "low",
  options: [{ value: "low", name: "Low" }, { value: "high", name: "High" }],
};
const MODEL_OPTION = {
  id: "model", name: "Model", category: "model", type: "select" as const, currentValue: "x",
  options: [{ value: "x", name: "Small" }, { value: "y", name: "Large" }],
};
const withOptions = () => ({
  sessionId: "s1",
  configOptions: [MODE_OPTION, MODEL_OPTION],
});

type Fixture = {
  chat: ChatAggregate;
  spawned: ReturnType<typeof fakeSpawned>;
  mock: ReturnType<typeof createMockAgent>;
  optionsViews: SessionOptionsView[];
  fingerprints: string[];
  optionErrors: { configId: string; reason: string }[];
  metaCount(): number;
};

function fakeSpawned(): SpawnedAgent & { forceKill(): void } {
  const spawned = {
    child: {} as ChildProcess,
    mechanism: "posix" as const,
    exited: new Promise<never>(() => {}),
    async kill() {},
    // Required force signature ahead of the public contract (28-05).
    forceKill() {},
    onStderrLine(_cb: (line: string) => void) {},
    onCrash(_cb: (info: CrashInfo) => void) {},
  };
  return spawned;
}

function makeFixture(overrides: MockAgentOverrides = {}, launchDefinition?: AgentDefinition): Fixture {
  const mock = createMockAgent(overrides);
  const spawned = fakeSpawned();
  const optionsViews: SessionOptionsView[] = [];
  const fingerprints: string[] = [];
  const optionErrors: { configId: string; reason: string }[] = [];
  let metas = 0;
  const deps = {
    spawnAgent: () => spawned,
    createConnection: (_child: ChildProcess, hooks: ChatHooks): ChatConnection => {
      const app = client({ name: "test" }).onNotification(
        methods.client.session.update,
        (ctx) => deliverV1(hooks, ctx.params),
      );
      const conn: ClientConnection = app.connect(mock.app);
      return testV1Connection(conn);
    },
    initialize: (peer: AcpPeer) => peer.initialize(),
    isAuthIntent: isAuthRequired,
    isAuthRequired,
    log: noopLog,
    emit: (_e: OutEnvelope) => {},
    onStateChange: () => {},
    ...(launchDefinition === undefined
      ? {}
      : { resolveLaunchAgentDefinition: () => ({ kind: "available" as const, agentDefinition: launchDefinition }) }),
    onSessionOptions: (v: SessionOptionsView, fingerprint: string) => {
      optionsViews.push(v);
      fingerprints.push(fingerprint);
    },
    onSessionInfo: (info: { meta?: boolean }) => { if (info.meta) metas++; },
    onOptionError: (configId: string, reason: string) => void optionErrors.push({ configId, reason }),
  };
  const chat = createChatAggregate({ agentDefinition, cwd: "/ws", chatId: "chat-1", deps });
  return { chat, spawned, mock, optionsViews, fingerprints, optionErrors, metaCount: () => metas };
}


describe("sessionStartOptions (Quick 261007-h2w)", () => {
  it("a pre-session pick resolves ok with no RPC sent", async () => {
    const f = makeFixture({ newSession: () => withOptions() as never });
    await f.chat.start();
    const result = await f.chat.setOption("thought_level_anna", "high");
    assert.deepEqual(result, { ok: true });
    assert.equal(f.mock.received.sessionNew.length, 0, "picking never spawns a session");
    assert.equal(f.mock.received.setConfigOption.length, 0);
    await f.chat.dispose();
  });

  it("first send order: session/new → set_config_option → session/prompt", async () => {
    const order: string[] = [];
    const f = makeFixture({
      newSession: () => { order.push("new"); return withOptions() as never; },
      setConfigOption: (p) => {
        order.push(`set:${(p as { configId: string; value: string }).configId}`);
        return { configOptions: [{ ...MODE_OPTION, currentValue: "high" }, MODEL_OPTION] } as never;
      },
      prompt: () => { order.push("prompt"); return { stopReason: "end_turn" as const }; },
    });
    await f.chat.start();
    await f.chat.setOption("thought_level_anna", "high");
    await f.chat.prompt("hello");
    assert.deepEqual(order, ["new", "set:thought_level_anna", "prompt"]);
    await f.chat.dispose();
  });

  it("the first emitted options view already shows the picked value", async () => {
    const f = makeFixture({
      newSession: () => withOptions() as never,
      setConfigOption: () => ({ configOptions: [{ ...MODE_OPTION, currentValue: "high" }, MODEL_OPTION] }) as never,
    });
    await f.chat.start();
    await f.chat.setOption("thought_level_anna", "high");
    await f.chat.prompt("hello");
    const first = f.optionsViews[0];
    assert.ok(first && first.source === "configOptions");
    assert.equal(
      first.options.find((o) => o.id === "thought_level_anna")?.currentValue,
      "high",
      "merged before the first onSessionOptions emit",
    );
    await f.chat.dispose();
  });

  it("a refused first-send pick rewrites the cache to the restored view and pushes meta once", async () => {
    const f = makeFixture({
      newSession: () => withOptions() as never,
      setConfigOption: () => { throw new RequestError(-32003, "agent refused"); },
    });
    await f.chat.start();
    await f.chat.setOption("thought_level_anna", "high");
    const metasBefore = f.metaCount();
    const viewsBefore = f.optionsViews.length;
    await f.chat.prompt("hello");
    assert.equal(f.metaCount() - metasBefore, 2, "one meta after the merge, exactly one for the failure");
    assert.equal(f.optionsViews.length - viewsBefore, 2, "merged view, then the restored view");
    assert.equal(f.optionsViews.at(-1), f.chat.sessionOptions(), "the cache ends equal to the live view");
    assert.equal(
      configs(f.optionsViews.at(-1))?.options.find((o) => o.id === "thought_level_anna")?.currentValue,
      "low",
      "the refused value never stays cached",
    );
    await f.chat.dispose();
  });

  it("a successful first-send pick leaves the cache holding the post-RPC replacement view", async () => {
    const f = makeFixture({
      newSession: () => withOptions() as never,
      setConfigOption: () => ({ configOptions: [{ ...MODE_OPTION, currentValue: "high" }, MODEL_OPTION, { ...MODEL_OPTION, id: "speed", name: "Speed" }] }) as never,
    });
    await f.chat.start();
    await f.chat.setOption("thought_level_anna", "high");
    const metasBefore = f.metaCount();
    await f.chat.prompt("hello");
    // Merge commit + the RPC's own authoritative commit (the replacement view) — nothing else.
    assert.equal(f.metaCount() - metasBefore, 2, "one meta after the merge, one for the authoritative response");
    assert.equal(f.optionsViews.length, 2, "merged view, then the RPC response");
    assert.deepEqual(f.optionsViews.at(-1), f.chat.sessionOptions(), "the cache ends equal to the live view");
    assert.equal(configs(f.optionsViews.at(-1))?.options.length, 3, "the replacement list is cached");
    await f.chat.dispose();
  });

  it("a first send without picks pushes exactly one meta", async () => {
    const f = makeFixture({ newSession: () => withOptions() as never });
    await f.chat.start();
    const before = f.metaCount();
    await f.chat.prompt("hello");
    assert.equal(f.metaCount() - before, 1, "capture + commit, nothing else");
    assert.deepEqual(f.optionsViews, [f.chat.sessionOptions()]);
    await f.chat.dispose();
  });

  it("two picks on the same configId keep only the last; different ids both apply", async () => {
    const f = makeFixture({
      newSession: () => withOptions() as never,
      setConfigOption: () => ({ configOptions: [MODE_OPTION, MODEL_OPTION] }) as never,
    });
    await f.chat.start();
    await f.chat.setOption("thought_level_anna", "high");
    await f.chat.setOption("thought_level_anna", "low");
    await f.chat.prompt("hello");
    assert.deepEqual(
      f.mock.received.setConfigOption.map((p) => [p.configId, p.value]),
      [["thought_level_anna", "low"]],
      "last write wins — one RPC",
    );
    await f.chat.dispose();

    const g = makeFixture({
      newSession: () => withOptions() as never,
      setConfigOption: () => ({ configOptions: [MODE_OPTION, MODEL_OPTION] }) as never,
    });
    await g.chat.start();
    await g.chat.setOption("thought_level_anna", "high");
    await g.chat.setOption("model", "y");
    await g.chat.prompt("hello");
    assert.deepEqual(
      g.mock.received.setConfigOption.map((p) => p.configId),
      ["thought_level_anna", "model"],
      "both queued picks apply",
    );
    await g.chat.dispose();
  });

  it("dispose with unsent picks sends no session/new and no option RPC", async () => {
    const f = makeFixture({ newSession: () => withOptions() as never });
    await f.chat.start();
    await f.chat.setOption("thought_level_anna", "high");
    await f.chat.dispose();
    await settle();
    assert.equal(f.mock.received.sessionNew.length, 0);
    assert.equal(f.mock.received.setConfigOption.length, 0);
    assert.equal(f.mock.received.setMode.length, 0);
  });

  it("a retained pick survives a failed first send and applies on the resend", async () => {
    let failNew = true;
    const f = makeFixture({
      newSession: () => { if (failNew) throw new RequestError(-32003, "boom"); return withOptions() as never; },
      setConfigOption: () => ({ configOptions: [{ ...MODE_OPTION, currentValue: "high" }, MODEL_OPTION] }) as never,
    });
    await f.chat.start();
    await f.chat.setOption("thought_level_anna", "high");
    await assert.rejects(() => f.chat.prompt("hello"), /boom/);
    failNew = false;
    await f.chat.prompt("retry");
    assert.deepEqual(
      f.mock.received.setConfigOption.map((p) => [p.configId, p.value]),
      [["thought_level_anna", "high"]],
     "the pick stays queued through the failed-open retry",
    );
    assert.equal(f.mock.received.prompt.length, 1, "the retried prompt sends");
    await f.chat.dispose();
  });

  it("retryEstablishment after a failed restore discards stale pre-session picks", async () => {
    let failLoad = true;
    const initialize = {
      ...DEFAULT_INITIALIZE_RESPONSE,
      agentCapabilities: { loadSession: true },
    };
    const f = makeFixture({
      initialize,
      newSession: () => withOptions() as never,
      loadSession: () => { if (failLoad) throw new Error("restore failed"); return withOptions() as never; },
      setConfigOption: () => ({ configOptions: [{ ...MODE_OPTION, currentValue: "high" }, MODEL_OPTION] }) as never,
    });
    await f.chat.start();
    await f.chat.prompt("first"); // session s1 established
    await f.chat.reconnect(); // restore fails → failed-open reconnect-restore
    // A pick queued on the sessionless chat must not leak into the restored session.
    await f.chat.setOption("thought_level_anna", "high");
    failLoad = false;
    await f.chat.retryEstablishment(); // restore succeeds — captured state wins
    await f.chat.prompt("after restore");
    assert.equal(
      f.mock.received.setConfigOption.length,
      0,
      "the stale pick was cleared — no set_config_option for it",
    );
    assert.equal(f.mock.received.prompt.length, 2, "the post-restore prompt still sends");
    await f.chat.dispose();
  });
});

describe("option-error forwarding (Quick 261007-h2w, task 2)", () => {
  it("chatService forwards onOptionError to the attached view, detach-guarded", async () => {
    const { createChatService } = await import("../src/application/chatService.js");
    const seen: { configId: string; reason: string }[] = [];
    const service = createChatService({
      registry: {
        get: () => undefined,
        register: () => ({ chatId: "c1" }),
        close: () => undefined,
        findBySession: () => undefined,
        reserveBySession: () => undefined,
      } as never,
      catalog: () => [],
      consent: { has: () => true },
      resolveCwd: async () => ({ dir: "/w" }),
      createHostDeps: (() => ({})) as never,
      log: noopLog,
    });
    const detach = service.attach({
      makeView: () => ({
        emit: () => {},
        onStateChange: () => {},
        onSessionInfo: () => {},
        onInteractionsChange: () => {},
        onOptionError: (configId, reason) => void seen.push({ configId, reason }),
      }),
      events: { chatRegistered: () => undefined, loadOverlay: () => undefined },
    });
    const deps = service.aggregateDeps("c1", "demo-agent", "/w");
    deps.onOptionError?.("model", "nope");
    assert.deepEqual(seen, [{ configId: "model", reason: "nope" }]);
    detach();
    deps.onOptionError?.("model", "late");
    assert.equal(seen.length, 1, "detached seams are inert");
  });

  it("panel posts the option-error frame when a send-time pick fails (host trace)", async () => {
    const { loadHostPanel, startChat } = await import("./support/panelHostHarness.js");
    const cached: SessionOptionsView = {
      source: "configOptions",
      options: [{
        id: "thought_level_anna", name: "Thought", category: "thought_level", currentValue: "low",
        values: [{ value: "low", label: "Low" }, { value: "high", label: "High" }],
      }],
    };
    const h = loadHostPanel(
      () => ({
        newSession: () => ({
          sessionId: "s1",
          configOptions: [
            { id: "thought_level_anna", name: "Thought", category: "thought_level", type: "select", currentValue: "low",
              options: [{ value: "low", name: "Low" }, { value: "high", name: "High" }] },
          ],
        }) as never,
        setConfigOption: () => { throw new Error("agent refused"); },
      }),
      undefined,
      { cachedOptions: () => cached },
    );
    const chatId = await startChat(h);
    await h.receive({ command: "chat/option-select", chatId, configId: "thought_level_anna", value: "high" });
    assert.ok(!h.posts.some((p) => p.t === "option-error"), "queued pick reports no error");
    await h.receive({ command: "chat/send", chatId, text: "hello" });
    const error = h.posts.find((p) => p.t === "option-error") as
      { chatId: string; optionName: string; reason: string } | undefined;
    assert.ok(error, "the send-time failure posts the inline notice");
    assert.equal(error.chatId, chatId);
    assert.equal(error.optionName, "Thought");
    assert.equal(error.reason, "Internal error");
  });

  it("panel posts exactly one session-meta carrying the full session/new model list (host trace)", async () => {
    const { loadHostPanel, startChat } = await import("./support/panelHostHarness.js");
    const threeModels = (currentValue: string) => [
      { value: "a", name: "Model A" }, { value: "b", name: "Model B" }, { value: "c", name: "Model C" },
    ].map((v) => ({ ...v }));
    const oneModel: SessionOptionsView = {
      source: "configOptions",
      options: [{ id: "model", name: "Model", category: "model", currentValue: "a", values: [{ value: "a", label: "Model A" }] }],
    };
    const h = loadHostPanel(
      () => ({
        newSession: () => ({
          sessionId: "s1",
          configOptions: [{ id: "model", name: "Model", category: "model", type: "select", currentValue: "a", options: threeModels("a") }],
        }) as never,
      }),
      undefined,
      { cachedOptions: () => oneModel },
    );
    const chatId = await startChat(h);
    const prefill = ([...h.posts].reverse().find((p) => p.t === "view" && p.view === "show-chat") as
      { sessionOptions: SessionOptionsView | null } | undefined)?.sessionOptions;
    assert.deepEqual(
      prefill?.source === "configOptions" && prefill.options[0]?.values.map((v) => v.value),
      ["a"],
      "the provisional chat rendered the one-model cache",
    );
    const before = h.posts.length;
    await h.receive({ command: "chat/send", chatId, text: "hello" });
    const metas = h.posts.slice(before).filter((p) => p.t === "session-meta") as
      { chatId: string; sessionOptions: SessionOptionsView | null }[];
    assert.equal(metas.length, 1, "one meta per first send");
    assert.equal(metas[0]?.chatId, chatId);
    assert.deepEqual(
      configs(metas[0]?.sessionOptions ?? undefined)?.options[0]?.values.map((v) => v.value),
      ["a", "b", "c"],
      "the webview receives all 3 models, not the one-model prefill",
    );
  });
});

describe("an option changed while the first message starts", () => {
  const EFFORT = "thought_level_anna";
  const levels = ["low", "mid", "high"].map(value => ({ value, name: value }));

  /** An agent that keeps its options and answers each change when told to. */
  function slowAgent() {
    const values: Record<string, string> = { [EFFORT]: "low", model: "x" };
    const log: string[] = [];
    const waiting: { name: string; answer(refuse?: boolean): Promise<void> }[] = [];
    const configOptions = () => [
      { ...MODEL_OPTION, currentValue: values.model },
      { ...MODE_OPTION, currentValue: values[EFFORT], options: levels },
    ];
    const f = makeFixture({
      newSession: () => ({ sessionId: "s1", configOptions: configOptions() }) as never,
      setConfigOption: async (p) => {
        const { configId, value } = p as { configId: string; value: string };
        const gate = deferred<boolean>();
        const name = `${configId === EFFORT ? "effort" : configId}=${value}`;
        log.push(name);
        waiting.push({ name, answer: async (refuse = false) => { gate.resolve(refuse); await settle(); } });
        if (await gate.promise) throw new RequestError(-32003, `refused ${name}`);
        values[configId] = value;
        return { configOptions: configOptions() } as never;
      },
      prompt: () => { log.push(`prompt with ${values.model} ${values[EFFORT]}`); return { stopReason: "end_turn" as const }; },
    });
    const answer = async (name: string, refuse = false): Promise<void> => {
      await settle();
      const request = waiting.shift();
      assert.equal(request?.name, name);
      await request!.answer(refuse);
    };
    const shown = () => configs(f.chat.sessionOptions())?.options.find(o => o.id === EFFORT)?.currentValue;
    return { ...f, log, answer, shown };
  }

  it("a newer choice replaces the one that waits behind another option", async () => {
    const f = slowAgent();
    await f.chat.start();
    await f.chat.setOption("model", "y");
    await f.chat.setOption(EFFORT, "high");
    const sent = f.chat.prompt("hello");
    await settle();
    const newer = f.chat.setOption(EFFORT, "mid");
    assert.equal(f.shown(), "mid");
    await f.answer("model=y");
    await f.answer("effort=mid");
    assert.deepEqual(await newer, { ok: true });
    await sent;
    assert.deepEqual(f.log, ["model=y", "effort=mid", "prompt with y mid"]);
    assert.equal(f.shown(), "mid");
    await f.chat.dispose();
  });

  it("a newer choice follows the one that is being sent, before the message", async () => {
    const f = slowAgent();
    await f.chat.start();
    await f.chat.setOption(EFFORT, "high");
    const sent = f.chat.prompt("hello");
    await settle();
    const newer = f.chat.setOption(EFFORT, "mid");
    await f.answer("effort=high");
    assert.deepEqual(f.log, ["effort=high", "effort=mid"], "the message waits for the newer choice");
    await f.answer("effort=mid");
    assert.deepEqual(await newer, { ok: true });
    await sent;
    assert.equal(f.log.at(-1), "prompt with x mid");
    assert.equal(f.shown(), "mid");
    await f.chat.dispose();
  });

  it("a new model goes before the effort that still waits", async () => {
    const f = slowAgent();
    await f.chat.start();
    await f.chat.setOption("model", "y");
    await f.chat.setOption(EFFORT, "high");
    const sent = f.chat.prompt("hello");
    await settle();
    void f.chat.setOption("model", "x");
    for (const name of ["model=y", "model=x", "effort=high"]) await f.answer(name);
    await sent;
    assert.equal(f.log.at(-1), "prompt with x high");
    await f.chat.dispose();
  });

  it("the refusal of a replaced choice is not reported and changes nothing", async () => {
    const f = slowAgent();
    await f.chat.start();
    await f.chat.setOption(EFFORT, "high");
    const sent = f.chat.prompt("hello");
    await settle();
    const newer = f.chat.setOption(EFFORT, "mid");
    await f.answer("effort=high", true);
    await f.answer("effort=mid");
    assert.deepEqual(await newer, { ok: true });
    await sent;
    assert.equal(f.log.at(-1), "prompt with x mid");
    assert.equal(f.shown(), "mid");
    assert.deepEqual(f.optionErrors, []);
    await f.chat.dispose();
  });

  it("the refusal of another early choice keeps a newer successful one", async () => {
    const f = slowAgent();
    await f.chat.start();
    await f.chat.setOption(EFFORT, "high");
    await f.chat.setOption("model", "y");
    const sent = f.chat.prompt("hello");
    await f.answer("effort=high");
    void f.chat.setOption(EFFORT, "mid");
    await f.answer("model=y", true);
    await f.answer("effort=mid");
    await sent;
    assert.equal(f.log.at(-1), "prompt with x mid");
    assert.equal(f.shown(), "mid");
    assert.deepEqual(f.optionErrors.map(e => e.configId), ["model"]);
    await f.chat.dispose();
  });

  it("the refusal of the newer choice goes to its caller and leaves the older one", async () => {
    const f = slowAgent();
    await f.chat.start();
    await f.chat.setOption(EFFORT, "high");
    const sent = f.chat.prompt("hello");
    await settle();
    const newer = f.chat.setOption(EFFORT, "mid");
    await f.answer("effort=high");
    await f.answer("effort=mid", true);
    assert.deepEqual(await newer, { ok: false, reason: "refused effort=mid" });
    await sent;
    assert.equal(f.log.at(-1), "prompt with x high");
    assert.equal(f.shown(), "high");
    assert.deepEqual(f.optionErrors, [], "one report, not two");
    await f.chat.dispose();
  });
});

describe("session options capture carries the spawned definition", () => {
  it("stamps each capture with the definition the process was launched with, not the constructor's", async () => {
    const launched: AgentDefinition = { command: "mock-v2", args: ["--new"] };
    const f = makeFixture({ newSession: () => withOptions() as never }, launched);
    await f.chat.start();
    await f.chat.prompt("hello");
    assert.ok(f.fingerprints.length > 0, "a capture was emitted");
    assert.deepEqual([...new Set(f.fingerprints)], [agentProtocolFingerprint(launched)]);
    await f.chat.dispose();
  });
});
