import { testV1Peer } from "./support/testInitialize.js";
import { deliverV1 } from "./support/v1Updates.js";
import { createProjectFacts } from "../src/application/projectFacts.js";
import assert from "node:assert/strict";
import {
  agent,
  client,
  methods,
  type PromptResponse,
} from "@agentclientprotocol/sdk/unstable";
import { createChatRegistry } from "../src/chat/chatRegistry.js";
import type { PanelDeps } from "../src/vscode/panelTypes.js";
import { fixtureChatService, type ServiceFixturePorts } from "./support/chatServiceFixture.js";
import { memoryStreamPair } from "./mocks/streams.js";
import {
  createMockAgent,
  DEFAULT_INITIALIZE_RESPONSE,
  type MockAgent,
} from "./mocks/agent.js";
import type { CrashInfo } from "../src/connection/spawnTypes.js";
import { fakeSpawned } from "./support/fakeSpawned.js";
import { failFastRendererDispatch, minimalContext, type Element } from "./support/fakeDom.js";
import type { AcpPeer } from "../src/protocol/peer.js";
import { deferred } from "./support/deferred.js";
import { createRendererPanelVscodeApi, loadPanelWithFreshModules, mountRendererBundle } from "./support/panelRendererHarness.js";
import { settle } from "./support/ticks.js";
import { messageText } from "../src/messages/catalog.js";
import { noopLog } from "../src/util/log.js";


function fixture() {
  const response = deferred<PromptResponse>();
  const entered = deferred<void>();
  const updated = deferred<void>();
  const cancelled = deferred<void>();
  const ready = deferred<void>();
  const idle = deferred<void>();
  const secondDone = deferred<void>();
  const reconnected = deferred<void>();
  const permissionEntered = deferred<void>();
  const settled: unknown[] = [];
  const crashes: ((info: CrashInfo) => void)[] = [];
  const stderr: ((line: string) => void)[] = [];
  const posts: Record<string, unknown>[] = [];
  const sent: Record<string, unknown>[] = [];
  const contexts: boolean[] = [];
  const registry = createChatRegistry();
  const streams = memoryStreamPair();
  let kills = 0;
  let closes = 0;
  let spawns = 0;
  let receive!: (raw: unknown) => void;
  let hostMessage!: (event: { data: unknown }) => void;
  const deliverToRenderer = failFastRendererDispatch((event) =>
    hostMessage(event),
  );
  const env = minimalContext();
  const app = env.root;
  const mock: { received: MockAgent["received"] } = {
    received: {
      initialize: [],
      sessionNew: [],
      prompt: [],
      cancel: [],
      authenticate: [],
      close: [], fork: [],
      setMode: [],
      setConfigOption: [],
      sessionOptions: [],
      list: [],
      load: [],
      resume: [],
      setTitle: [],
    },
  };
  const peer = agent({ name: "cancel-tracer-peer" })
    .onRequest(methods.agent.initialize, () => DEFAULT_INITIALIZE_RESPONSE)
    .onRequest(methods.agent.session.new, (ctx) => {
      mock.received.sessionNew.push(ctx.params);
      return { sessionId: "s1" };
    })
    .onRequest(methods.agent.session.prompt, async (ctx) => {
      mock.received.prompt.push(ctx.params);
      if (mock.received.prompt.length > 1) return { stopReason: "end_turn" };
      entered.resolve();
      await ctx.client.notify(methods.client.session.update, {
        sessionId: "s1",
        update: {
          sessionUpdate: "agent_message_chunk",
          content: { type: "text", text: "hello" },
        },
      });
      await ctx.client.notify(methods.client.session.update, {
        sessionId: "s1",
        update: {
          sessionUpdate: "agent_message_chunk",
          content: { type: "text", text: " world" },
        },
      });
      return response.promise;
    })
    .onNotification(methods.agent.session.cancel, (ctx) => {
      mock.received.cancel.push(ctx.params);
      cancelled.resolve();
    })
    .connect(streams.agentStream);

  const vscodeApi = createRendererPanelVscodeApi({
    window: {
      registerWebviewViewProvider: (
        _id: string,
        provider: { resolveWebviewView(view: unknown): void },
      ) => {
        provider.resolveWebviewView({
          webview: {
            asWebviewUri: () => "webview.js",
            onDidReceiveMessage: (handler: typeof receive) => {
              receive = handler;
              return { dispose() {} };
            },
            postMessage: (message: Record<string, unknown>) => {
              posts.push(message);
              deliverToRenderer(message);
              if (message.t === "turn" && message.phase === "idle") {
                if (mock.received.prompt.length === 1) idle.resolve();
                else if (mock.received.prompt.length === 2)
                  secondDone.resolve();
              }
              if (
                message.t === "op" &&
                app.find((el) => el.innerHTML.includes("hello world"))
              )
                updated.resolve();
              return Promise.resolve(true);
            },
          },
          onDidDispose: () => ({ dispose() {} }),
          onDidChangeVisibility: () => ({ dispose: () => undefined }),
        });
        return { dispose() {} };
      },
    },
  });
  mountRendererBundle(env, {
    acquireVsCodeApi: () => ({
      postMessage: (message: Record<string, unknown>) => {
        sent.push(message);
        receive?.(message);
      },
    }),
    onWindowMessage: (handler) => { hostMessage = handler; },
  });
  // A08 (06.2-21): mutable service ports — reassignments stay visible.
  const ports: ServiceFixturePorts = {
    registry,
    catalog: () => [{ name: "mock", agentDefinition: { command: "mock" } }],
    consent: { has: () => true, grant() {}, revoke: () => {}, flush: () => Promise.resolve() },
    resolveCwd: async () => ({ dir: "/ws" }),
    createHostDeps: () => ({
      spawnAgent: () => {
        spawns++;
        const fake = fakeSpawned({ onKill: () => { kills++; }, onForceKill: () => { kills++; } });
        stderr.push((line) => fake.emitStderr(line));
        crashes.push((info) => fake.emitCrash(info));
        return fake;
      },
      createConnection: (_child, hooks) => {
        const clientApp = client({ name: "cancel-tracer" })
          .onNotification(methods.client.session.update, (ctx) =>
            deliverV1(hooks, ctx.params),
          )
          .onRequest(
            methods.client.session.requestPermission,
            (ctx) =>
              new Promise((resolve) => {
                hooks.openRequest(ctx.requestId!, {
                  responder: {
                    respond: resolve,
                    respondWithError: () =>
                      resolve({ outcome: { outcome: "cancelled" } }),
                  },
                  signal: ctx.signal,
                  cancelledResult: { outcome: { outcome: "cancelled" } },
                  onSettled: () => settled.push(ctx.requestId),
                });
                permissionEntered.resolve();
              }),
          );
        const conn =
          spawns === 1
            ? clientApp.connect(streams.clientStream)
            : clientApp.connect(createMockAgent().app);
        return {
          peer: testV1Peer(conn),
          close: () => {
            closes++;
            conn.close();
          },
        };
      },
      initialize: (peer: AcpPeer) => peer.initialize(),
      isAuthIntent: () => false,
      isAuthRequired: () => false,
      log: noopLog,
    }),
    log: noopLog,
  };
  const chatService = fixtureChatService(ports);
  const deps: PanelDeps = {
    registry,
    chatService,
    facts: createProjectFacts(chatService, registry),
    catalog: () => ports.catalog(), // reassignments stay visible (A08)
    consent: ports.consent,
    confirm: { confirm: async () => false },
    setTurnInProgress: (on) => {
      contexts.push(on);
      if (
        registry.focused()?.chat.state().lifecycle.phase === "ready" &&
        mock.received.prompt.length === 0
      )
        ready.resolve();
      if (
        spawns === 2 &&
        registry.focused()?.chat.state().lifecycle.phase === "ready"
      )
        reconnected.resolve();
    },
    log: noopLog,
  };
  loadPanelWithFreshModules({ api: vscodeApi }, (panelModule) => {
    panelModule.createPanel({ subscriptions: [], extensionUri: {}, workspaceState: new Map() }, deps);
  });
  const element = (id: string) => {
    const el = app.find((e) => (e.id === id || e.dataset.role === id));
    assert.ok(el, `${id} remains rendered`);
    return el;
  };
  const startButton = (): Element => {
    const button = app.find((el) => el.tag === "button" && el.classList.contains("btn-primary"));
    assert.ok(button, "start button remains rendered");
    return button;
  };
  const reconnectButton = (): Element => {
    const crash = app.find((el) => el.classList.contains("crash"));
    assert.ok(crash, "crash row remains rendered");
    const button = crash.children.find((el) => el.tag === "button");
    assert.ok(button, "crash row has its Reconnect button");
    return button;
  };
  return {
    app,
    element,
    startButton,
    reconnectButton,
    registry,
    mock,
    peer,
    streams,
    posts,
    sent,
    contexts,
    response,
    entered,
    updated,
    cancelled,
    ready,
    idle,
    secondDone,
    reconnected,
    permissionEntered,
    settled,
    crashes,
    stderr,
    receive: (message: unknown) => receive(message),
    counts: () => ({ kills, closes, spawns }),
  };
}

describe("turn cancellation e2e", () => {
  for (const phase of ["running", "waiting", "cancelRequested"] as const) {
    it(`crash during ${phase} releases UI and pending requests without false cancellation; Reconnect isolates late results`, async () => {
      const f = fixture();
      try {
        assert.equal(f.startButton().textContent, "Start chat", "start action copy");
        f.startButton().dispatch("click");
        await f.ready.promise;
        const old = f.registry.focused()!.chat;
        f.element("composer-input").value = "first";
        f.element("composer-btn").dispatch("click");
        await f.entered.promise;
        await f.updated.promise;
        let permission: Promise<unknown> | undefined;
        if (phase === "waiting") {
          permission = f.peer.client.request(
            methods.client.session.requestPermission,
            { sessionId: "s1", toolCall: { toolCallId: "t" }, options: [] },
          );
          await f.permissionEntered.promise;
        }
        if (phase === "cancelRequested") {
          f.element("composer-btn").dispatch("click");
          await f.cancelled.promise;
        }
        assert.equal(old.state().turn.phase, phase);
        f.element("composer-input").value = "draft survives crash";
        const timeline = f.element("timeline");
        f.crashes[0]({
          code: null,
          signal: "SIGKILL",
          stderr: "final stderr €",
        });
        assert.equal(
          old.state().turn.phase,
          "idle",
          "process death must release the active turn",
        );
        assert.equal(old.state().lifecycle.phase, "crashed");
        assert.equal(f.contexts.at(-1), false);
        assert.equal(f.element("composer-btn").dataset.action, "send");
        assert.equal(f.element("composer-btn").getAttribute("aria-label"), "Send", "reply action label is Send");
        assert.equal(f.element("timeline"), timeline);
        assert.equal(f.element("composer-input").value, "draft survives crash");
        assert.ok(f.reconnectButton(), "crash row offers Reconnect");
        assert.equal(f.reconnectButton().textContent, "Reconnect the agent", "reconnect action copy");
        assert.ok(f.app.find((el) => el.textContent === "final stderr €"));
        assert.equal(
          f.posts.filter((m) => m.t === "view").at(-1)!.view,
          "show-chat",
        );
        assert.equal(
          f.element("timeline").children.some((el) => el.classList.contains("notice")),
          false,
          "no cancellation notice after a crash",
        );
        if (permission) {
          assert.deepEqual(await permission, {
            outcome: { outcome: "cancelled" },
          });
          assert.equal(f.settled.length, 1);
        }
        await assert.rejects(old.prompt("dead connection"), /ready/);
        const sends = f.sent.filter((m) => m.command === "chat/send").length;
        f.element("composer-input").dispatch("keydown", { key: "Enter" });
        assert.equal(
          f.sent.filter((m) => m.command === "chat/send").length,
          sends,
        );
        assert.equal(f.element("composer-input").value, "draft survives crash");
        f.reconnectButton().dispatch("click");
        await f.reconnected.promise;
        // The same-chat reconnect settles its restore binding after ready.
        await settle();
        const replacement = f.registry.focused()!.chat;
        assert.equal(replacement, old, "reconnect keeps the same chat");
        const postCount = f.posts.length;
        f.response.resolve({ stopReason: "cancelled" });
        f.stderr[0]("retired stderr");
        f.crashes[0]({ code: 1, signal: null, stderr: "retired crash" });
        await settle();
        assert.equal(f.posts.length, postCount);
        assert.equal(replacement.state().turn.phase, "idle");
        assert.equal(replacement.state().lifecycle.phase, "ready");
        assert.equal(
          f.mock.received.prompt.length,
          1,
          "Reconnect never replays the old prompt",
        );
      } finally {
        f.response.resolve({ stopReason: "cancelled" });
        await f.registry.focused()?.chat.dispose();
        f.peer.close();
      }
    });
  }

  it("late tool replacements remain visible between Stop and end_turn, without a cancellation notice", async () => {
    const f = fixture();
    try {
      f.startButton().dispatch("click");
      await f.ready.promise;
      f.element("composer-input").value = "first";
      f.element("composer-btn").dispatch("click");
      await f.entered.promise;
      await f.updated.promise;
      await f.peer.client.notify(methods.client.session.update, {
        sessionId: "s1",
        update: {
          sessionUpdate: "tool_call",
          toolCallId: "t",
          title: "Tool",
          kind: "execute",
          status: "in_progress",
          content: [
            { type: "content", content: { type: "text", text: "**before**" } },
          ],
        },
      });
      await settle();
      f.element("composer-input").value = "draft";
      f.element("composer-btn").dispatch("click");
      await f.cancelled.promise;
      assert.ok(f.app.find((el) => el.classList.contains("status-cancel-requested")));
      assert.ok(
        f.app.find((el) => el.innerHTML.includes("<strong>before</strong>")),
      );
      await f.peer.client.notify(methods.client.session.update, {
        sessionId: "s1",
        update: {
          sessionUpdate: "tool_call_update",
          toolCallId: "t",
          content: [
            { type: "content", content: { type: "text", text: "**after**" } },
          ],
        },
      });
      await settle();
      assert.ok(
        f.app.find((el) => el.innerHTML.includes("<strong>after</strong>")),
      );
      assert.ok(f.app.find((el) => el.classList.contains("status-cancel-requested")));
      f.response.resolve({ stopReason: "end_turn" });
      await f.idle.promise;
      assert.equal(
        f.element("timeline").children.some((el) => el.classList.contains("notice")),
        false,
        "no cancellation notice for late tool replacements",
      );
      assert.equal(f.element("composer-input").value, "draft");
      assert.equal(f.contexts.at(-1), false);
    } finally {
      f.response.resolve({ stopReason: "end_turn" });
      await f.registry.focused()?.chat.dispose();
      f.peer.close();
    }
  });

  it("forged cancellation has no effects on a pending production turn; duplicate owning intents never send twice", async () => {
    const f = fixture();
    try {
      f.startButton().dispatch("click");
      await f.ready.promise;
      const shown = f.posts.find(
        (m) => m.t === "view" && m.view === "show-chat",
      )!;
      f.element("composer-input").value = "first";
      f.element("composer-btn").dispatch("click");
      await f.entered.promise;
      await f.updated.promise;
      const posts = f.posts.length;
      const contexts = f.contexts.length;
      for (const chatId of [undefined, "retired", "", null, 42, [], {}]) {
        f.receive({ command: "chat/cancel-turn", chatId });
      }
      assert.equal(f.posts.length, posts);
      assert.equal(f.contexts.length, contexts);
      assert.deepEqual(f.counts(), { kills: 0, closes: 0, spawns: 1 });
      assert.equal(f.registry.focused()!.chat.state().turn.phase, "running");
      assert.equal(
        f.streams
          .clientToAgentLines()
          .map((line) => JSON.parse(line))
          .filter((frame) => frame.method === "session/cancel").length,
        0,
      );
      // 40-13 (AM-08): the renderer captures the displayed turn identity at
      // action construction — an identity-less cancel is a forged no-op now.
      const captured = f.registry.focused()!.chat.turnIdentity();
      assert.equal(captured.status, "active");
      const target = captured.status === "active" ? { generation: captured.generation, turnToken: captured.turnToken } : {};
      f.receive({ command: "chat/cancel-turn", chatId: shown.chatId, ...target });
      f.receive({ command: "chat/cancel-turn", chatId: shown.chatId, ...target });
      await f.cancelled.promise;
      assert.deepEqual(f.mock.received.cancel, [{ sessionId: "s1" }]);
      assert.equal(f.element("composer-btn").dataset.action, "cancelling");
      assert.equal(f.element("composer-btn").disabled, true);
      assert.equal(f.posts.filter((m) => m.t === "view").at(-1), shown);
      assert.equal(f.contexts.at(-1), true);
      f.response.resolve({ stopReason: "cancelled" });
      await f.idle.promise;
      assert.equal(f.mock.received.prompt.length, 1);
    } finally {
      f.response.resolve({ stopReason: "cancelled" });
      await f.registry.focused()?.chat.dispose();
      f.peer.close();
    }
  });

  it("production Stop retains the chat, wire, child, timeline and draft until the owning response; next prompt reuses the session", async () => {
    const f = fixture();
    try {
      f.startButton().dispatch("click");
      await f.ready.promise;
      const chat = f.registry.focused()!.chat;
      const shown = f.posts.find(
        (m) => m.t === "view" && m.view === "show-chat",
      )!;
      f.element("composer-input").value = "first";
      f.element("composer-btn").dispatch("click");
      await f.entered.promise;
      await f.updated.promise;
      const timeline = f.element("timeline");
      const html = timeline.children[0].innerHTML;
      f.element("composer-input").value = "retained draft";
      f.element("composer-input").dispatch("input");
      assert.equal(f.element("composer-btn").dataset.action, "stop");
      f.element("composer-btn").dispatch("click");
      assert.equal(
        f.counts().closes,
        0,
        "composer Stop must not close the wire",
      );
      assert.equal(
        chat.state().turn.phase,
        "cancelRequested",
        "Stop requests cancellation in place",
      );
      assert.equal(f.element("composer-btn").dataset.action, "cancelling");
      assert.equal(f.element("composer-btn").disabled, true);
      await f.cancelled.promise;
      assert.deepEqual(f.mock.received.cancel, [{ sessionId: "s1" }]);
      assert.equal(f.element("composer-input").disabled, false);
      f.element("composer-btn").dispatch("click");
      f.element("composer-input").dispatch("keydown", {
        key: "Enter",
        shiftKey: false,
      });
      assert.equal(
        f.sent.filter((m) => m.command === "chat/cancel-turn").length,
        1,
      );
      assert.equal(
        f.sent.filter((m) => m.command === "chat/send").length,
        2,
        "Enter during cancellation emits chat/send — the HOST routes it into the queue (17-01)",
      );
      assert.deepEqual(f.counts(), { kills: 0, closes: 0, spawns: 1 });
      assert.equal(f.registry.focused()?.chat, chat);
      assert.equal(chat.state().lifecycle.phase, "ready");
      assert.equal(chat.state().sessionId, "s1");
      assert.equal(f.contexts.at(-1), true);
      assert.equal(f.element("timeline"), timeline);
      assert.equal(timeline.children[0].innerHTML, html);
      assert.equal(f.element("composer-input").value, "",
        "the queued text left the input at the accepted-send boundary (host-queued, not a draft)");
      assert.equal(f.posts.filter((m) => m.t === "view").at(-1), shown);
      assert.equal(shown.cwd, "/ws");
      assert.equal(
        f.streams
          .clientToAgentLines()
          .map((line) => JSON.parse(line))
          .filter((frame) => frame.method === "$/cancel_request").length,
        0,
      );
      f.response.resolve({ stopReason: "cancelled" });
      await f.idle.promise;
      assert.equal(f.element("composer-btn").dataset.action, "send");
      const cancelledNotices = f
        .element("timeline")
        .children.filter((el) => el.classList.contains("notice"));
      assert.equal(cancelledNotices.length, 1);
      assert.equal(cancelledNotices[0]!.textContent, messageText("turn.cancelled"), "the notice copy comes from the catalog");
      assert.equal(f.contexts.at(-1), false);
      assert.equal(f.element("composer-input").value, "");
      f.element("composer-btn").dispatch("click");
      // 17-01: the queued item delivers itself on the cancelled settle —
      // prompt #2 is the delivered head, not a fresh composer send.
      await f.secondDone.promise;
      assert.equal(
        f
          .element("timeline")
          .children.filter((el) => el.classList.contains("notice")).length,
        1,
      );
      assert.equal(f.mock.received.sessionNew.length, 1);
      assert.equal(f.mock.received.prompt.length, 2);
      assert.ok(
        f.mock.received.prompt.every((prompt) => prompt.sessionId === "s1"),
      );
      assert.deepEqual(f.counts(), { kills: 0, closes: 0, spawns: 1 });
    } finally {
      f.response.resolve({ stopReason: "cancelled" });
      await f.registry.focused()?.chat.dispose();
      f.peer.close();
    }
  });
});
