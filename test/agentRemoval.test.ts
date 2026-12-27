// AGT-03 removal e2e (03-02 Task 3): teardown ordering, wrong-agent
// isolation, refusal, double confirm and pending-state gating — driven
// through the ACTUAL compiled panel with a controlled `vscode` import,
// asserting real side effects (close counts, write ordering, posts).

import assert from "node:assert/strict";
import type { ChatAggregate, ChatAggregateArgs } from "../src/chat/chatTypes.js";
import { fixturePanelService } from "./support/chatServiceFixture.js";
import { createRecordingLog } from "./support/recordingLog.js";
import { completeChat } from "./support/fakeChat.js";
import type { ChatRegistry } from "../src/chat/chatRegistry.js";
import type { CatalogEntry } from "../src/discovery/catalog.js";
import type { ConsentStore } from "../src/discovery/consent.js";
import type { WorkingDirResult } from "../src/util/workingDir.js";
import type { AgentLiteralFormValues } from "../src/discovery/agentConfig.js";
import type { RemovalHandle } from "../src/vscode/agentManagementController.js";
import { createPanelAgentManagement } from "../src/vscode/panelAgentManagement.js";
import { applyFlowTransition, initialPanelFlow, visibleViewOf, type PanelFlowState } from "../src/wire/panelState.js";

// --- fakes ---------------------------------------------------------------------

type FakeChat = ChatAggregate & {
  closeCalls: number;
  lifecyclePhase: string;
  turnPhase: string;
};

function fakeChat(): FakeChat {
  const chat = {
    closeCalls: 0,
    lifecyclePhase: "ready",
    turnPhase: "idle",
    start: async () => {},
    prompt: async () => {},
    cancelTurn: async () => {},
    close: async () => {
      chat.closeCalls += 1;
      chat.lifecyclePhase = "closed";
    },
    dispose: async () => {},
    state: () => ({ background: [],
      lifecycle: { phase: chat.lifecyclePhase },
      turn: { phase: chat.turnPhase },
    }),
    snapshot: () => ({ rev: 0, items: [] }),
    latestUsage: () => undefined,
    sessionTitle: () => undefined,
    queuedProjection: () => ({ count: 0, items: [] }),
    authMethods: () => [],
  };
  return completeChat(chat) as unknown as FakeChat;
}

function fakeRegistry(events: string[]) {
  const entries = new Map<
    string,
    {
      chatId: string;
      agentName: string;
      cwd: string;
      chat: FakeChat;
      onStateChange?: ChatAggregateArgs["deps"]["onStateChange"];
    }
  >();
  let focusedId: string | undefined;
  let chatSeq = 0;
  const registry: ChatRegistry = {
    register(args: ChatAggregateArgs & { agentName: string }) {
      const chatId = args.chatId ?? `fake-chat-${++chatSeq}`;
      const chat = fakeChat();
      entries.set(chatId, {
        chatId,
        agentName: args.agentName,
        cwd: args.cwd,
        chat,
        onStateChange: args.deps.onStateChange,
      });
      return { chatId, chat };
    },
    get: (chatId) => entries.get(chatId),
    closedRecently: () => false,
    focus(chatId) {
      focusedId = chatId;
      return entries.get(chatId);
    },
    focused() {
      return focusedId === undefined ? undefined : entries.get(focusedId);
    },
    async close(chatId) {
      const entry = entries.get(chatId);
      entries.delete(chatId);
      if (focusedId === chatId) focusedId = undefined;
      events.push(`close:${chatId}`);
      await entry?.chat.close();
      // WR-01 repro: a closing chat reports its final closed state, exactly
      // like the real aggregate's onStateChange seam.
      entry?.onStateChange?.({
        lifecycle: { phase: "closed" },
        turn: { phase: "idle" },
        creatingSession: false,
        turnIdentity: { status: "absent" },
      });
    },
    all: () => [...entries.values()],
    onChatsChange: () => () => undefined,
    findBySession: () => undefined,
    reserveBySession: (() => Promise.reject(new Error("not used"))) as never,
    shutdownAll: async () => {},
  };
  return {
    registry,
    get(chatId: string) {
      return entries.get(chatId);
    },
    openIds: () => [...entries.keys()],
  };
}

const DEMO_AGENT: CatalogEntry = {
  name: "demo-agent",
  agentDefinition: { command: "demo-agent", args: ["--acp"] },
};
const MY: CatalogEntry = {
  name: "myagent",
  agentDefinition: {
    command: "my-agent",
    args: ["--acp", "x y"],
    displayName: "My Agent",
  },
};

/** Fake settings: only `myagent` (+sibling) are removable; demo-agent is not in settings. */
function fakeRemoval(events: string[]): {
  settings: Record<string, { command: string }>;
  removeAgent(name: string): Promise<RemovalHandle>;
  writes: string[];
} {
  const settings: Record<string, { command: string }> = {
    myagent: { command: "my-agent" },
    sibling: { command: "keep-me" },
  };
  const writes: string[] = [];
  return {
    settings,
    writes,
    removeAgent: async (name: string): Promise<RemovalHandle> => {
      if (!(name in settings)) {
        return {
          ok: false,
          refuse: "not-found",
        };
      }
      return {
        ok: true,
        target: "user",
        apply: async () => {
          events.push(`write:${name}`);
          writes.push(name);
          delete settings[name];
          return {};
        },
      };
    },
  };
}

// --- harness --------------------------------------------------------------------

type PanelHandleForTest = {
  commands: { connectToAgent(): void };
  editAgent(name: string): void;
  requestRemoveAgent(name: string): Promise<void>;
  showAddForm(): void;
};

type HarnessDeps = {
  catalog?: () => CatalogEntry[];
  saveAgentLiteral?(
    values: AgentLiteralFormValues,
    opts?: { deleteOldKey?: string },
  ): Promise<{ target: "folder" | "workspace" | "user" } | { error: string }>;
  removeAgent?(name: string): Promise<RemovalHandle>;
  telemetry?: { event(name: string): void };
  panelVisible?: () => boolean;
  confirmUi?(message: string, confirmLabel: string): Promise<boolean>;
};

type Harness = {
  panel: PanelHandleForTest;
  posts: Record<string, unknown>[];
  logs: string[];
  registry: ReturnType<typeof fakeRegistry>;
  /** R05 (06.2-31): values that reached the literal-array write adapter. */
  literalSaves: { values: AgentLiteralFormValues; opts?: { deleteOldKey?: string } }[];
  infos: string[];
  confirms: { message: string; label: string }[];
  receive(msg: Record<string, unknown>): Promise<void>;
  lastView(view: string): Record<string, unknown> | undefined;
  flush(): Promise<void>;
};

function loadPanel(
  reg: ReturnType<typeof fakeRegistry>,
  extra: HarnessDeps = {},
): Harness {
  const posts: Record<string, unknown>[] = [];
  const recording = createRecordingLog();
  const infos: string[] = [];
  const confirms: { message: string; label: string }[] = [];
  const literalSaves: { values: AgentLiteralFormValues; opts?: { deleteOldKey?: string } }[] =
    [];
  let receive: (msg: unknown) => void = () => {};

  const webview = {
    options: undefined as unknown,
    html: "",
    asWebviewUri: () => ({ toString: () => "" }),
    postMessage: async (m: Record<string, unknown>) => {
      posts.push(m);
      return true;
    },
    onDidReceiveMessage: (cb: (raw: unknown) => void) => {
      receive = cb;
      return { dispose: () => undefined };
    },
  };
  const view = {
    webview,
    onDidDispose: () => ({ dispose: () => undefined }),
    onDidChangeVisibility: () => ({ dispose: () => undefined }),
  };
  const providers = new Map<string, { resolveWebviewView(v: unknown): void }>();
  const vscodeApi = {
  EventEmitter: class { event = () => ({ dispose: () => undefined }); fire() {} dispose() {} },
    Uri: { joinPath: () => ({ toString: () => "" }) },
    window: {
      createTreeView: () => ({ dispose: () => undefined, reveal: () => undefined, onDidCollapseElement: () => ({ dispose: () => undefined }), onDidExpandElement: () => ({ dispose: () => undefined }) }),
      registerWebviewPanelSerializer: () => ({ dispose: () => undefined }),
      registerWebviewViewProvider: (
        id: string,
        provider: { resolveWebviewView(v: unknown): void },
      ) => {
        providers.set(id, provider);
        return { dispose: () => undefined };
      },
      showWorkspaceFolderPick: async () => undefined,
      showOpenDialog: async () => undefined,
      showInformationMessage: (text: string) => {
        infos.push(text);
        return undefined;
      },
      showWarningMessage: async () => undefined,
      showQuickPick: async () => undefined,
    },
    commands: {
      registerCommand: () => ({ dispose: () => undefined }),
      executeCommand: async () => undefined,
    },
  };
  const context = {
    subscriptions: [] as unknown[],
    extensionUri: {},
    workspaceState: new Map(),
  };

  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const Module = require("node:module") as {
    _load: (...args: unknown[]) => unknown;
  };
  const origLoad = Module._load;
  Module._load = function (this: unknown, request: string, ...rest: unknown[]) {
    if (request === "vscode") return vscodeApi;
    return origLoad.apply(this, [request, ...rest]);
  } as typeof Module._load;
  let panelModule: {
    createPanel(context: unknown, deps: unknown): PanelHandleForTest;
  };
  let handle: PanelHandleForTest;
  try {
    const panelPath = require.resolve("../src/vscode/panel.js");
    delete require.cache[panelPath as keyof typeof require.cache];
    const panelSurfacePath = require.resolve("../src/vscode/panelSurface.js");
    delete require.cache[panelSurfacePath as keyof typeof require.cache];
    const panelCommandsPath = require.resolve("../src/vscode/panelCommands.js");
    delete require.cache[panelCommandsPath as keyof typeof require.cache];
    panelModule = require(panelPath);
    const consentStore = { has: () => true, grant: () => {}, revoke: () => {}, flush: () => Promise.resolve() } as ConsentStore;
    handle = panelModule.createPanel(context, {
      registry: reg.registry,
      ...fixturePanelService({
        registry: reg.registry,
        catalog: extra.catalog ?? (() => [DEMO_AGENT, MY]),
        consent: consentStore,
        resolveCwd: async () => ({ dir: "/w" }) as WorkingDirResult,
        createHostDeps: (() => ({})) as never,
        log: recording.log,
      }),
      catalog: extra.catalog ?? (() => [DEMO_AGENT, MY]),
      consent: consentStore,
      setTurnInProgress: () => {},
      saveAgentLiteral: async (
        values: AgentLiteralFormValues,
        opts?: { deleteOldKey?: string },
      ) => {
        literalSaves.push({ values, opts });
        return extra.saveAgentLiteral
          ? extra.saveAgentLiteral(values, opts)
          : { target: "user" };
      },
      removeAgent: extra.removeAgent,
      telemetry: extra.telemetry,
      panelVisible: extra.panelVisible,
      nativeMessages: {
        show: () => false,
        notifyOutsidePanel: (severity: "info" | "error", text: string) => {
          if (severity === "info") infos.push(text);
        },
      },
      confirm: {
        confirm:
          extra.confirmUi ??
          (async (message: string, label: string) => {
            confirms.push({ message, label });
            return true;
          }),
      },
      log: recording.log,
    });
  } finally {
    Module._load = origLoad;
  }
  const provider = providers.get("schaltpult.chat.view");
  assert.ok(provider, "panel must register its webview view provider");
  provider.resolveWebviewView(view);

  const flush = (): Promise<void> =>
    new Promise((r) => {
      setTimeout(r, 0);
    });
  return {
    panel: handle,
    posts,
    get logs(): string[] { return recording.lines(); },
    registry: reg,
    literalSaves,
    infos,
    confirms,
    receive: async (msg) => {
      receive(msg);
      await flush();
      await flush();
    },
    lastView(viewName: string) {
      const found = posts.filter((p) => p.t === "view" && p.view === viewName);
      return found[found.length - 1];
    },
    flush,
  };
}

/** The newest bar entry of one catalog code (4G: these sentences are host messages now). */
function barMessage(h: Harness, code: string): { text: string } | undefined {
  const sets = h.posts.filter((p) => p.t === "message/set") as Array<{ message: { code: string; text: string } }>;
  return sets.reverse().find((p) => p.message.code === code)?.message;
}

/** Starts a chat for the named agent; returns its chatId. */
async function startChat(h: Harness, agent: string): Promise<string> {
  await h.receive({ command: "welcome/click", name: agent });
  const shown = h.lastView("show-chat");
  assert.ok(shown, `chat for ${agent} must start and be shown`);
  const chatId = shown.chatId as string;
  h.panel.commands.connectToAgent(); // welcome via the palette command (D-03: chat/back removed)
  return chatId;
}

// --- tests ----------------------------------------------------------------------

describe("agent removal (AGT-03, D-07..D-10)", () => {
  it("confirm with live chats closes every chat of the agent — and only those — before the settings write", async () => {
    const events: string[] = [];
    const reg = fakeRegistry(events);
    const removal = fakeRemoval(events);
    const h = loadPanel(reg, {
      removeAgent: removal.removeAgent,
      panelVisible: () => false,
    });
    const x1 = await startChat(h, "myagent");
    const x2 = await startChat(h, "myagent");
    const y1 = await startChat(h, "demo-agent");
    const chatX1 = reg.get(x1)!.chat;
    const chatX2 = reg.get(x2)!.chat;
    const chatY1 = reg.get(y1)!.chat;

    await h.panel.requestRemoveAgent("myagent");
    await h.flush();

    assert.equal(
      chatX1.closeCalls,
      1,
      "both X chats are torn down exactly once",
    );
    assert.equal(chatX2.closeCalls, 1);
    assert.equal(
      chatY1.closeCalls,
      0,
      "agent Y's chat is untouched (wrong-agent isolation)",
    );
    assert.ok(reg.get(y1), "Y's chat stays registered");
    const writeIdx = events.indexOf("write:myagent");
    assert.ok(writeIdx > 0, "the settings write happened");
    for (const id of [x1, x2]) {
      assert.ok(
        events.indexOf(`close:${id}`) < writeIdx,
        `teardown of ${id} precedes the write (D-09)`,
      );
    }
    assert.ok(!("myagent" in removal.settings), "the removed key is gone");
    assert.ok("sibling" in removal.settings, "sibling keys survive the write");
    assert.ok(
      h.infos.includes('Removed "myagent" from user settings.'),
      "the hidden panel reports the removal natively",
    );
  });

  it("a chat that does not stop keeps the agent definition, and the other chats still close", async () => {
    const events: string[] = [];
    const reg = fakeRegistry(events);
    const removal = fakeRemoval(events);
    const h = loadPanel(reg, { removeAgent: removal.removeAgent, panelVisible: () => true });
    const x1 = await startChat(h, "myagent");
    const x2 = await startChat(h, "myagent");
    const close = reg.registry.close;
    reg.registry.close = async (chatId) => {
      await close(chatId);
      if (chatId === x1) throw new Error("still running");
    };

    await h.panel.requestRemoveAgent("myagent");
    await h.receive({ command: "welcome/remove-confirm", agentName: "myagent" });
    await h.flush();

    assert.ok(events.includes(`close:${x2}`), "the second chat closes too");
    assert.deepEqual(removal.writes, [], "the definition stays");
    assert.equal(barMessage(h, "agents.remove-failed")?.text, 'Removing "myagent" failed: 1 chat did not stop.');
    assert.ok(barMessage(h, "chat.stop-close-failed"), "the failed chat is named");
  });

  it("zero live chats still confirms before the delete, with the plain message (D-08)", async () => {
    const events: string[] = [];
    const reg = fakeRegistry(events);
    const removal = fakeRemoval(events);
    const h = loadPanel(reg, {
      removeAgent: removal.removeAgent,
      panelVisible: () => false,
    });

    await h.panel.requestRemoveAgent("myagent");
    await h.flush();

    assert.deepEqual(
      h.confirms,
      [{ message: "Remove agent myagent?", label: "Remove agent" }],
      "plain unquantified message when no chats are live",
    );
    assert.deepEqual(
      removal.writes,
      ["myagent"],
      "still confirmed, then deleted",
    );
    assert.equal(h.registry.openIds().length, 0, "nothing to tear down");
  });

  it("panel visible: pinned card flow — mismatched agentName intent rejected, cancel dismisses, correct confirm performs", async () => {
    const events: string[] = [];
    const reg = fakeRegistry(events);
    const removal = fakeRemoval(events);
    const h = loadPanel(reg, {
      removeAgent: removal.removeAgent,
      panelVisible: () => true,
    });
    const x1 = await startChat(h, "myagent");
    const y1 = await startChat(h, "demo-agent");
    const chatX = reg.get(x1)!.chat;
    const chatY = reg.get(y1)!.chat;

    await h.panel.requestRemoveAgent("myagent");
    await h.flush();

    const card = h.posts.find((p) => p.t === "remove/confirm-card") as {
      agentName?: string;
      liveChats?: number;
    };
    assert.ok(card, "pinned confirmation card is posted (D-07)");
    assert.equal(card.agentName, "myagent");
    assert.equal(card.liveChats, 1, "card quantifies the live chats");
    assert.deepEqual(
      h.confirms,
      [],
      "no notification path when the panel is visible",
    );
    assert.equal(
      reg.get(x1)!.chat.closeCalls,
      0,
      "nothing torn down before confirmation",
    );

    // forged/mismatched confirm must not act
    const postsBefore = h.posts.length;
    await h.receive({ command: "welcome/remove-confirm", agentName: "demo-agent" });
    await h.receive({ command: "welcome/remove-confirm" });
    await h.receive({ command: "welcome/remove-confirm", agentName: 42 });
    assert.equal(reg.get(x1)!.chat.closeCalls, 0);
    assert.deepEqual(removal.writes, []);
    assert.equal(h.posts.length, postsBefore, "rejected intents post nothing");

    // the rightful confirm performs teardown-then-write
    await h.receive({
      command: "welcome/remove-confirm",
      agentName: "myagent",
    });
    assert.equal(chatX.closeCalls, 1);
    assert.equal(chatY.closeCalls, 0);
    assert.deepEqual(removal.writes, ["myagent"]);

    // duplicate confirm after consumption is rejected (no pending state)
    const postsAfter = h.posts.length;
    await h.receive({
      command: "welcome/remove-confirm",
      agentName: "myagent",
    });
    assert.equal(h.posts.length, postsAfter);
  });

  it("removal of the focused chat still posts the success notice and agent_removed telemetry (WR-01)", async () => {
    const events: string[] = [];
    const telemetryEvents: string[] = [];
    const reg = fakeRegistry(events);
    const removal = fakeRemoval(events);
    const h = loadPanel(reg, {
      removeAgent: removal.removeAgent,
      panelVisible: () => false,
      telemetry: { event: (name) => telemetryEvents.push(name) },
    });
    const x1 = await startChat(h, "myagent");
    // focus: the removal's own teardown drives closed → onChatState →
    // showWelcome (an epoch bump) before the settings write.
    await h.receive({ command: "chat/focus", chatId: x1 });

    await h.panel.requestRemoveAgent("myagent");
    await h.flush();

    assert.ok(
      telemetryEvents.includes("agent_removed"),
      "agent_removed telemetry fires",
    );
    assert.ok(
      h.infos.includes('Removed "myagent" from user settings.'),
      "the focused-chat removal reports through the hidden panel's notification",
    );
  });

  it("removing the focused chat hands focus to a survivor; other agents keep streaming", async () => {
    const events: string[] = [];
    const reg = fakeRegistry(events);
    const removal = fakeRemoval(events);
    const h = loadPanel(reg, {
      removeAgent: removal.removeAgent,
      panelVisible: () => false,
    });
    await startChat(h, "myagent"); // background chat of X
    const y1 = await startChat(h, "demo-agent");
    // focus y1 again (startChat leaves it focused via back→welcome; refocus):
    await h.receive({ command: "chat/focus", chatId: y1 });
    const yChat = reg.get(y1)!.chat;
    yChat.turnPhase = "running";

    await h.panel.requestRemoveAgent("myagent");
    await h.flush();

    assert.equal(
      yChat.closeCalls,
      0,
      "the running Y chat survives X's removal",
    );
    assert.equal(yChat.turnPhase, "running", "Y keeps streaming (D-09)");
    assert.ok(h.lastView("show-chat"), "the chat view stays on the survivor");
  });

  it("a non-doClose close of the focused chat lands on a survivor, not welcome (WR-05)", async () => {
    const events: string[] = [];
    const reg = fakeRegistry(events);
    const h = loadPanel(reg, { panelVisible: () => true });
    const x1 = await startChat(h, "myagent");
    const y1 = await startChat(h, "demo-agent");
    await h.receive({ command: "chat/focus", chatId: x1 });

    // A close that did not go through doClose (e.g. the AuthController seam):
    // closed → onChatState must mirror doClose's survivor focus.
    await reg.registry.close(x1);
    await h.flush();

    const view = h.lastView("show-chat") as { chatId?: string };
    assert.ok(view, "the view stays on a chat, not welcome");
    assert.equal(view.chatId, y1, "the survivor receives focus");
    assert.equal(reg.registry.focused()?.chatId, y1, "registry focus matches the view");
  });
});

describe("edit (D-06)", () => {
  it("edit opens the form pre-filled; a renamed save carries deleteOldKey (D-06)", async () => {
    const events: string[] = [];
    const reg = fakeRegistry(events);
    const h = loadPanel(reg, {});

    h.panel.editAgent("myagent");

    const form = h.lastView("add-form") as { prefill?: { name: string; displayName: string; command: string }; prefillArgs?: string[] };
    assert.deepEqual(
      form.prefillArgs,
      ["--acp", "x y"],
      "R05: the exact argv rides the prefill — no serialization",
    );
    assert.deepEqual(form.prefill, {
      name: "myagent",
      displayName: "My Agent",
      command: "my-agent",
    });
    await h.receive({
      command: "agent-form/submit-argv",
      values: {
        name: "renamed",
        displayName: "My Agent",
        command: "my-agent",
        args: ["--acp", "x y"],
      },
    });
    assert.equal(h.literalSaves.length, 1);
    assert.deepEqual(
      h.literalSaves[0].opts,
      { deleteOldKey: "myagent" },
      "rename folds delete-old-key into the single write",
    );
    assert.equal(
      barMessage(h, "agents.saved")?.text,
      'Saved "renamed" to user settings. Env and further fields live under schaltpult.agents in Settings.',
    );
  });
});

describe("panel agent-management removal wiring", () => {
  type Entry = { chatId: string; agentName: string; cwd: string; chat: { state: () => unknown } };

  function makeHarness(options: {
    entries: string[];
    agents?: Record<string, string>;
    focusedId: string;
    flow?: PanelFlowState["flow"];
    panelVisible?: boolean;
  }) {
    const agents = options.agents ?? Object.fromEntries(options.entries.map((chatId) => [chatId, chatId.startsWith("x") ? "agent-x" : "agent-y"]));
    const entries = new Map<string, Entry>(options.entries.map((chatId) => [chatId, {
      chatId,
      agentName: agents[chatId] ?? "agent-x",
      cwd: "/w",
      chat: { state: () => ({}) },
    }]));
    let flow: PanelFlowState = { epoch: 0, flow: options.flow ?? initialPanelFlow.flow };
    let focusedId: string | undefined = options.focusedId;
    const posts: Record<string, unknown>[] = [];
    const calls: string[] = [];
    const dispose = (chatId: string) => {
      entries.delete(chatId);
      if (focusedId === chatId) focusedId = undefined;
      calls.push(`close:${chatId}`);
    };
    const registry = {
      all: () => [...entries.values()],
      get: (chatId: string) => entries.get(chatId),
      focused: () => (focusedId === undefined ? undefined : entries.get(focusedId)),
    };
    const deliver = (transition: Parameters<typeof applyFlowTransition>[1]) => {
      const out = applyFlowTransition(flow, transition);
      if (out.status === "applied") flow = out.state;
    };
    const applyFlow = (transition: Parameters<typeof applyFlowTransition>[1]) => {
      deliver(transition);
      return true;
    };
    const post = (frame: Record<string, unknown>) => { posts.push(frame); };
    let refreshes = 0;
    const { mgmt } = createPanelAgentManagement({
      deps: {
        registry,
        catalog: () => [{ name: "agent-x", agentDefinition: { command: "x" } }],
        removeAgent: async () => ({ ok: true, target: "user", apply: async () => ({}) }),
        confirm: { confirm: async () => true },
        log: createRecordingLog().log,
        telemetry: undefined,
      },
      retireChats: async (chatIds: readonly string[]) => {
        chatIds.forEach(dispose);
        return { failed: [] };
      },
      notices: { notify: () => undefined } as never,
      getFlow: () => flow,
      panelVisible: () => options.panelVisible ?? false,
      applyFlow,
      post: post as never,
      ui: () => visibleViewOf(flow.flow),
      focusedChatId: () => focusedId ?? "",
      focusChat: (chatId: string) => {
        calls.push(`focus:${chatId}`);
        focusedId = chatId;
        applyFlow({ t: "show-chat", chatId });
        post({ t: "view", view: "show-chat", chatId });
      },
      showWelcome: () => {
        calls.push("welcome");
        applyFlow({ t: "welcome" });
        post({ t: "view", view: "welcome" });
      },
      refreshWelcome: () => {
        refreshes += 1;
        calls.push("refresh-welcome");
        post({ t: "view", view: "welcome" });
      },
    } as never);
    return {
      mgmt,
      calls,
      posts,
      flow: () => flow,
      focusCalls: () => calls.filter((call) => call.startsWith("focus:")),
      refreshes: () => refreshes,
    };
  }

  it("survivor is the nearest chat not being closed (next in order, else previous)", async () => {
    const after = makeHarness({ entries: ["y1", "x1", "x2"], focusedId: "x1", flow: { t: "show-chat", chatId: "x1" } });
    await after.mgmt.requestRemoveAgent("agent-x");
    assert.deepEqual(after.focusCalls(), ["focus:y1"], "next is a closing chat; previous non-closing wins");
    assert.equal(after.flow().flow.t, "show-chat");

    const skipping = makeHarness({ entries: ["x1", "x2", "y1"], focusedId: "x1", flow: { t: "show-chat", chatId: "x1" } });
    await skipping.mgmt.requestRemoveAgent("agent-x");
    assert.deepEqual(skipping.focusCalls(), ["focus:y1"], "skips the closing next chat");
  });

  it("a subagent view of a closed chat hands off to the survivor (flow and posted view agree)", async () => {
    const h = makeHarness({
      entries: ["x1", "y1"],
      focusedId: "x1",
      flow: { t: "show-child", chatId: "x1", childId: "c1" },
    });
    await h.mgmt.requestRemoveAgent("agent-x");
    assert.deepEqual(h.focusCalls(), ["focus:y1"]);
    assert.deepEqual(h.flow().flow, { t: "show-chat", chatId: "y1" });
    assert.deepEqual(h.posts.at(-1), { t: "view", view: "show-chat", chatId: "y1" });
  });

  it("refreshes welcome only when it is shown and leaves open forms and other views alone", async () => {
    const welcome = makeHarness({ entries: ["x1", "y1"], focusedId: "x1", flow: { t: "welcome" } });
    await welcome.mgmt.requestRemoveAgent("agent-x");
    assert.equal(welcome.refreshes(), 1);
    assert.equal(welcome.flow().flow.t, "welcome");

    const form = makeHarness({ entries: ["x1", "y1"], focusedId: "x1", flow: { t: "add-form" } });
    await form.mgmt.requestRemoveAgent("agent-x");
    assert.equal(form.refreshes(), 0, "an open form is left alone");
    assert.deepEqual(form.flow().flow, { t: "add-form" });
    assert.equal(form.posts.length, 0);

    const other = makeHarness({
      entries: ["x1", "y1"],
      focusedId: "x1",
      flow: { t: "show-child", chatId: "y1", childId: "c2" },
    });
    await other.mgmt.requestRemoveAgent("agent-x");
    assert.equal(other.refreshes(), 0, "another chat's child view is left alone");
    assert.deepEqual(other.flow().flow, { t: "show-child", chatId: "y1", childId: "c2" });
    assert.equal(other.posts.length, 0);
  });

});
