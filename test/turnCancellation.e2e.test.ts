import { testV1Peer } from "./support/testInitialize.js";
import { createProjectFacts } from "../src/application/projectFacts.js";
import assert from "node:assert/strict";
import { join } from "node:path";
import type { ChildProcess } from "node:child_process";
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
import { NATIVE_PRESENTATION, failFastRendererDispatch, loadWebviewModule, minimalContext, textOf } from "./support/fakeDom.js";
import { TEST_CLIENT_VERSION } from "./support/testInitialize.js";
import type { AcpPeer } from "../src/protocol/peer.js";
import { deferred } from "./support/deferred.js";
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
  const dismissals: unknown[] = [];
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
      close: [], fork: [], rewind: [],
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

  const vscodeApi = {
  EventEmitter: class { event = () => ({ dispose: () => undefined }); fire() {} dispose() {} },
    Uri: { joinPath: () => "webview.js" },
    window: {
      createTreeView: () => ({ dispose: () => undefined, reveal: () => undefined, onDidCollapseElement: () => ({ dispose: () => undefined }), onDidExpandElement: () => ({ dispose: () => undefined }) }),
      registerWebviewPanelSerializer: () => ({ dispose: () => undefined }),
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
  };
  loadWebviewModule({
    ...env.context,
    acquireVsCodeApi: () => ({
      postMessage: (message: Record<string, unknown>) => {
        sent.push(message);
        receive?.(message);
      },
    }),
    window: {
      ...(env.context.window as Record<string, unknown>),
      addEventListener: (type: string, handler: typeof hostMessage) => {
        if (type !== "message") return;
        hostMessage = handler;
      },
    },
  }, undefined, NATIVE_PRESENTATION); // asserts the native row's " — status" suffix (legacy branch)
  // A08 (06.2-21): mutable service ports — reassignments stay visible.
  const ports: ServiceFixturePorts = {
    registry,
    catalog: () => [{ name: "mock", agentDefinition: { command: "mock" } }],
    consent: { has: () => true, grant() {}, flush: () => Promise.resolve() },
    resolveCwd: async () => ({ dir: "/ws" }),
    createHostDeps: () => ({
      spawnAgent: () => {
        spawns++;
        return {
          child: {} as ChildProcess,
          mechanism: "posix" as const,
          exited: new Promise(() => {}),
          onStderrLine: (handler) => {
            stderr.push(handler);
          },
          onCrash: (handler) => {
            crashes.push(handler);
          },
          async kill() {
            kills++;
          },
          forceKill() {
            kills++;
          },
        };
      },
      createConnection: (_child, hooks) => {
        const clientApp = client({ name: "cancel-tracer" })
          .onNotification(methods.client.session.update, (ctx) =>
            hooks.onUpdate(ctx.params),
          )
          .onRequest(
            methods.client.session.requestPermission,
            (ctx) =>
              new Promise((resolve) => {
                hooks.trackAgentRequest(ctx.requestId!, {
                  responder: {
                    respond: resolve,
                    respondWithError: () =>
                      resolve({ outcome: { outcome: "cancelled" } }),
                  },
                  signal: ctx.signal,
                  cancelledResult: { outcome: { outcome: "cancelled" } },
                  onDismiss: (id) => dismissals.push(id),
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
  const Module = require("node:module") as {
    _load: (...args: unknown[]) => unknown;
  };
  const original = Module._load;
  const panelPath = require.resolve("../src/vscode/panel.js");
  const panelSurfacePath = require.resolve("../src/vscode/panelSurface.js");
  const panelCommandsPath = require.resolve("../src/vscode/panelCommands.js");
  const cached = require.cache[panelPath];
  const cachedSurface = require.cache[panelSurfacePath];
  const cachedCommands = require.cache[panelCommandsPath];
  try {
    Module._load = function (
      this: unknown,
      request: string,
      ...rest: unknown[]
    ) {
      return request === "vscode"
        ? vscodeApi
        : original.apply(this, [request, ...rest]);
    } as typeof Module._load;
    delete require.cache[panelPath];
    delete require.cache[panelSurfacePath];
    delete require.cache[panelCommandsPath];
    const panel = require(panelPath) as {
      createPanel(context: unknown, deps: PanelDeps): void;
    };
    panel.createPanel({ subscriptions: [], extensionUri: {}, workspaceState: new Map() }, deps);
  } finally {
    Module._load = original;
    if (cached) require.cache[panelPath] = cached;
    else delete require.cache[panelPath];
    if (cachedSurface) require.cache[panelSurfacePath] = cachedSurface;
    else delete require.cache[panelSurfacePath];
    if (cachedCommands) require.cache[panelCommandsPath] = cachedCommands;
    else delete require.cache[panelCommandsPath];
  }
  const element = (id: string) => {
    const el = app.find((e) => (e.id === id || e.dataset.role === id));
    assert.ok(el, `${id} remains rendered`);
    return el;
  };
  return {
    app,
    element,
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
    dismissals,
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
        f.app.find((el) => el.tag === "button" && el.textContent === "Start conversation")!.dispatch("click");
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
        assert.equal(textOf(f.element("composer-btn")), "Send");
        assert.equal(f.element("timeline"), timeline);
        assert.equal(f.element("composer-input").value, "draft survives crash");
        assert.ok(f.app.find((el) => el.textContent === "Reconnect"));
        assert.ok(f.app.find((el) => el.textContent === "final stderr €"));
        assert.equal(
          f.posts.filter((m) => m.t === "view").at(-1)!.view,
          "show-chat",
        );
        assert.equal(
          f.app.find((el) => el.textContent === "turn cancelled"),
          undefined,
        );
        if (permission) {
          assert.deepEqual(await permission, {
            outcome: { outcome: "cancelled" },
          });
          assert.equal(f.dismissals.length, 1);
        }
        await assert.rejects(old.prompt("dead connection"), /ready/);
        const sends = f.sent.filter((m) => m.command === "chat/send").length;
        f.element("composer-input").dispatch("keydown", { key: "Enter" });
        assert.equal(
          f.sent.filter((m) => m.command === "chat/send").length,
          sends,
        );
        assert.equal(f.element("composer-input").value, "draft survives crash");
        f.app.find((el) => el.textContent === "Reconnect")!.dispatch("click");
        await f.reconnected.promise;
        // The same-chat reconnect settles its restore binding after ready.
        await new Promise<void>((resolve) => setImmediate(resolve));
        const replacement = f.registry.focused()!.chat;
        assert.equal(replacement, old, "reconnect keeps the same chat");
        const postCount = f.posts.length;
        f.response.resolve({ stopReason: "cancelled" });
        f.stderr[0]("retired stderr");
        f.crashes[0]({ code: 1, signal: null, stderr: "retired crash" });
        await new Promise<void>((resolve) => setImmediate(resolve));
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
      f.app.find((el) => el.tag === "button" && el.textContent === "Start conversation")!.dispatch("click");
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
      await new Promise<void>((resolve) => setImmediate(resolve));
      f.element("composer-input").value = "draft";
      f.element("composer-btn").dispatch("click");
      await f.cancelled.promise;
      assert.ok(f.app.find((el) => el.textContent === " — cancel-requested"));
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
      await new Promise<void>((resolve) => setImmediate(resolve));
      assert.ok(
        f.app.find((el) => el.innerHTML.includes("<strong>after</strong>")),
      );
      assert.ok(f.app.find((el) => el.textContent === " — cancel-requested"));
      f.response.resolve({ stopReason: "end_turn" });
      await f.idle.promise;
      assert.equal(
        f.app.find((el) => el.textContent === "turn cancelled"),
        undefined,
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
      f.app.find((el) => el.tag === "button" && el.textContent === "Start conversation")!.dispatch("click");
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
      assert.equal(textOf(f.element("composer-btn")), "Cancelling…");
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
      f.app.find((el) => el.tag === "button" && el.textContent === "Start conversation")!.dispatch("click");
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
      assert.equal(textOf(f.element("composer-btn")), "Stop");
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
      assert.equal(textOf(f.element("composer-btn")), "Cancelling…");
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
      assert.equal(textOf(f.element("composer-btn")), "Send");
      assert.equal(
        f
          .element("timeline")
          .children.filter((el) => el.textContent === "turn cancelled").length,
        1,
      );
      assert.equal(f.contexts.at(-1), false);
      assert.equal(f.element("composer-input").value, "");
      f.element("composer-btn").dispatch("click");
      // 17-01: the queued item delivers itself on the cancelled settle —
      // prompt #2 is the delivered head, not a fresh composer send.
      await f.secondDone.promise;
      assert.equal(
        f
          .element("timeline")
          .children.filter((el) => el.textContent === "turn cancelled").length,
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
