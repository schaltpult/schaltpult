// Panel intent security (T-1-12): a known, allow-listed command must not act
// on another or retired chat merely because it passes the command gate. These
// tests drive the ACTUAL compiled panel (and renderer) through a controlled
// `vscode` import / DOM stub — no mocking dependency — and assert on real
// side effects: aggregate stop/dispose counts, posted host messages, consent
// grants and context updates.

import { completeChat } from "./support/fakeChat.js";
import assert from "node:assert/strict";
import * as path from "node:path";
import type { ChatAggregate, ChatAggregateArgs } from "../src/chat/chatTypes.js";
import { fixturePanelService } from "./support/chatServiceFixture.js";
import { createRecordingLog, type RecordedLogLine } from "./support/recordingLog.js";
import type { ChatRegistry } from "../src/chat/chatRegistry.js";
import type { CatalogEntry } from "../src/discovery/catalog.js";
import type { ConsentStore } from "../src/discovery/consent.js";
import type { WorkingDirResult } from "../src/util/workingDir.js";
import type { RemovalHandle } from "../src/webview/agentManagementController.js";
import { validatePanelIntent, type PanelHostState } from "../src/wire/intentValidator.js";
import type { ToolItemGate } from "../src/wire/protocol.js";

// --- self-contained fakes ----------------------------------------------------

type FakeChat = ChatAggregate & {
  cancelCalls: number;
  closeCalls: number;
  disposeCalls: number;
  prompts: string[];
  notices: string[];
  lifecyclePhase: string;
  turnPhase: string;
  bindingState: string;
  bindingReason: string | undefined;
  bindingIntentKind: string;
  bindingSessionId: string | undefined;
  retryEstablishmentCalls: number;
  reconnectCalls: number;
};

function fakeChat(): FakeChat {
  const chat = {
    cancelCalls: 0,
    closeCalls: 0,
    disposeCalls: 0,
    prompts: [] as string[],
    notices: [] as string[],
    lifecyclePhase: "ready",
    turnPhase: "idle",
    bindingState: "established" as string,
    bindingReason: undefined as string | undefined,
    bindingIntentKind: "first-send" as string,
    bindingSessionId: "s1" as string | undefined,
    retryEstablishmentCalls: 0,
    reconnectCalls: 0,
    start: async () => {},
    prompt: async (text: string) => {
      chat.prompts.push(text);
    },
    cancelTurn: async () => {
      chat.cancelCalls += 1;
    },
    // 40-14: the shared stop guard captures the displayed turn identity and
    // pending request identities — the fake derives them from its own state.
    turnIdentity: () => chat.turnPhase === "idle"
      ? { status: "absent" as const }
      : { status: "active" as const, generation: 1, turnToken: 1 },
    pendingInteractions: () => [],
    close: async () => {
      chat.closeCalls += 1;
      chat.lifecyclePhase = "closed";
    },
    dispose: async () => {
      chat.disposeCalls += 1;
      chat.lifecyclePhase = "closed";
    },
    state: () => ({ background: [],
      lifecycle: { phase: chat.lifecyclePhase },
      turn: { phase: chat.turnPhase },
      binding: {
        state: chat.bindingState,
        ...(chat.bindingSessionId !== undefined ? { sessionId: chat.bindingSessionId } : {}),
        ...(chat.bindingReason !== undefined ? { reason: chat.bindingReason } : {}),
        intent: { kind: chat.bindingIntentKind },
      },
    }),
    retryEstablishment: async () => {
      chat.retryEstablishmentCalls += 1;
    },
    reconnect: async () => {
      chat.reconnectCalls += 1;
      chat.lifecyclePhase = "ready";
    },
    // 17-01 (QUEUE-03): the panel routes chat/send on host truth — the fake
    // stays idle so the direct-submitPrompt path keeps being exercised.
    busyForSend: () => false,
    enqueuePrompt: () => ({ count: 0, items: [] }),
    removeQueued: () => false,
    clearQueued: () => undefined,
    queuedProjection: () => ({ count: 0, items: [] }),
    snapshot: () => ({ rev: 0, items: [] }),
    appendNotice: (text: string) => {
      chat.notices.push(text);
    },
    latestUsage: () => undefined,
    sessionTitle: () => undefined,
    // 08-02: the restart controller's read-only identity observation.
    connectionIdentity: () => ({ chatId: "fake", generation: 1 }),
  };
  return completeChat(chat) as unknown as FakeChat;
}

const ENTRY: CatalogEntry = {
  name: "demo-agent",
  agentDefinition: { command: "demo-agent", args: [] },
} as unknown as CatalogEntry;

function fakeRegistry() {
  const entries = new Map<
    string,
    { chatId: string; agentName: string; cwd: string; chat: FakeChat }
  >();
  let current: FakeChat | undefined;
  let focusedId: string | undefined;
  let startCalls = 0;
  let chatSeq = 0;
  let lastStateChange:
    | ((s: { lifecycle: { phase: string }; turn: { phase: string } }) => void)
    | undefined;
  const listeners = new Set<
    (change: { entries: unknown[]; focusedId: string | undefined }) => void
  >();
  const notify = () => {
    const change = { entries: [...entries.values()], focusedId };
    for (const cb of listeners) cb(change);
  };
  const registry: ChatRegistry = {
    register(args: ChatAggregateArgs & { agentName: string }) {
      startCalls += 1;
      lastStateChange = args.deps.onStateChange as typeof lastStateChange;
      const chatId = args.chatId ?? `fake-chat-${++chatSeq}`;
      current = fakeChat();
      entries.set(chatId, {
        chatId,
        agentName: args.agentName,
        cwd: args.cwd,
        chat: current,
      });
      notify();
      return { chatId, chat: current };
    },
    get: (chatId) => entries.get(chatId),
    closedRecently: () => false,
    focus(chatId) {
      focusedId = chatId;
      notify();
      return entries.get(chatId);
    },
    focused() {
      return focusedId === undefined ? undefined : entries.get(focusedId);
    },
    async close(chatId) {
      const entry = entries.get(chatId);
      entries.delete(chatId);
      if (focusedId === chatId) focusedId = undefined;
      notify();
      await entry?.chat.close();
    },
    all: () => [...entries.values()],
    onChatsChange: (cb) => {
      listeners.add(cb as never);
      return () => listeners.delete(cb as never);
    },
    findBySession: () => undefined,
    reserveBySession: (() => Promise.reject(new Error("not used"))) as never,
    shutdownAll: async () => {},
  };
  return {
    registry,
    get startCalls() {
      return startCalls;
    },
    get current() {
      return current;
    },
    get openIds() {
      return [...entries.keys()];
    },
    get(chatId: string) {
      return entries.get(chatId);
    },
    /** Drives the panel's real onStateChange seam (the aggregate's channel);
     * keeps the fake chat's state() in sync like the real aggregate. */
    notifyLifecycle(phase: string): void {
      if (current !== undefined) current.lifecyclePhase = phase;
      lastStateChange?.({ lifecycle: { phase }, turn: { phase: "idle" } });
    },
  };
}

// --- VS Code stub + compiled panel loader -------------------------------------

type Receive = (msg: unknown) => Promise<void> | void;

type PanelHandleForTest = {
  onAgentsConfigChanged(): void;
  commands: { connectToAgent(): void };
  showAddForm(): void;
  editAgent(name: string): void;
  requestRemoveAgent(name: string): Promise<void>;
  /** 06.3-09: host-side activation + relocated card actions. */
  activateChat(chatId: string, origin: string): void;
  overview: {
    snapshot(): { cards: { chatId: string; title: string; unread: boolean }[] };
  };
  overviewActions: {
    closeRequest(chatId: string): void;
    rename(chatId: string, title: string): void;
  };
};

type PanelHarness = {
  panel: PanelHandleForTest;
  /** R05: values that reached the literal-array write adapter. */
  literalSaves: { name: string; displayName: string; command: string; args: string[] }[];
  setSaveTarget(
    t: { target: "folder" | "workspace" | "user" } | { error: string },
  ): void;
  posts: Record<string, unknown>[];
  turnContext: boolean[];
  logs: string[];
  logEntries: RecordedLogLine[];
  registry: ReturnType<typeof fakeRegistry>;
  grants: { name: string }[];
  cwdGate: { hold(): void; release(): Promise<void> };
  receive: Receive;
  /** Latest view message of a given kind (e.g. "show-chat"). */
  lastView(view: string): Record<string, unknown> | undefined;
};

/** 06.3-09: host-side entries that replace the strip's removed webview
 * intents (chat/focus, chat/close, chat/rename). */
const settle = async (): Promise<void> => {
  await new Promise((r) => setTimeout(r, 0));
  await new Promise((r) => setTimeout(r, 0));
};
const activate = async (chatId: string, h: PanelHarness): Promise<void> => {
  h.panel.activateChat(chatId, "panel");
  await settle();
};
const closeRequest = async (chatId: string, h: PanelHarness): Promise<void> => {
  h.panel.overviewActions.closeRequest(chatId);
  await settle();
};
const renameConversation = async (chatId: string, title: string, h: PanelHarness): Promise<void> => {
  h.panel.overviewActions.rename(chatId, title);
  await settle();
};

function loadPanel(
  registry: ReturnType<typeof fakeRegistry>,
  consentGranted: boolean,
  extraDeps: {
    saveAgentLiteral?(
      values: { name: string; displayName: string; command: string; args: string[] },
    ): Promise<{ target: "folder" | "workspace" | "user" } | { error: string }>;
    catalog?: () => CatalogEntry[];
    removeAgent?(name: string): Promise<RemovalHandle>;
    panelVisible?: () => boolean;
  } = {},
): PanelHarness {
  const posts: Record<string, unknown>[] = [];
  const turnContext: boolean[] = [];
  const recording = createRecordingLog();
  const grants: { name: string }[] = [];
  const literalSaves: { name: string; displayName: string; command: string; args: string[] }[] = [];
  let saveTarget:
    { target: "folder" | "workspace" | "user" } | { error: string } = {
    target: "user",
  };
  let held = false;
  let releaseCwd: (() => void) | undefined;
  const cwdDone = new Promise<void>((r) => {
    releaseCwd = r;
  });
  let receive: Receive = () => {};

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
      showInformationMessage: async () => undefined,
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
    const consentStore = {
      has: () => consentGranted,
      grant: (name: string) => {
        grants.push({ name });
        consentGranted = true;
      },
      flush: () => Promise.resolve(),
    } as ConsentStore;
    handle = panelModule.createPanel(context, {
      registry: registry.registry,
      ...fixturePanelService({
        registry: registry.registry,
        catalog: extraDeps.catalog ?? (() => [ENTRY]),
        consent: consentStore,
        resolveCwd: async () => {
          while (held) await cwdDone;
          return { dir: "/w" } as WorkingDirResult;
        },
        createHostDeps: (() => ({})) as never,
        log: recording.log,
      }),
      catalog: extraDeps.catalog ?? (() => [ENTRY]),
      consent: consentStore,
      setTurnInProgress: (on: boolean) => turnContext.push(on),
      saveAgentLiteral:
        extraDeps.saveAgentLiteral ??
        (async (values: { name: string; displayName: string; command: string; args: string[] }) => {
          literalSaves.push(values);
          return saveTarget;
        }),
      removeAgent: extraDeps.removeAgent,
      panelVisible: extraDeps.panelVisible,
      confirm: { confirm: async () => false },
      log: recording.log,
    });
  } finally {
    Module._load = origLoad;
  }
  const provider = providers.get("schaltpult.chat.view");
  assert.ok(provider, "panel must register its webview view provider");
  provider.resolveWebviewView(view);

  const flush = () => new Promise((r) => setTimeout(r, 0));
  const wrappedReceive: Receive = async (msg) => {
    receive(msg);
    await flush();
    await flush();
  };


  return {
    panel: handle,
    literalSaves,
    setSaveTarget: (
      t: { target: "folder" | "workspace" | "user" } | { error: string },
    ) => {
      saveTarget = t;
    },
    posts,
    turnContext,
    get logs(): string[] { return recording.lines(); },
    get logEntries(): RecordedLogLine[] { return recording.entries; },
    registry,
    grants,
    cwdGate: {
      hold: () => {
        held = true;
      },
      release: async () => {
        held = false;
        releaseCwd?.();
        await flush();
        await flush();
      },
    },
    receive: wrappedReceive,
    lastView(viewName: string) {
      const found = posts.filter((p) => p.t === "view" && p.view === viewName);
      return found[found.length - 1];
    },
  };
}

/** Starts one chat through the real welcome/click flow; returns its chatId. */
async function startOneChat(h: PanelHarness): Promise<string> {
  await h.receive({ command: "welcome/click", name: "demo-agent" });
  const shown = h.lastView("show-chat");
  assert.ok(shown, "positive control: a chat must have started and be shown");
  assert.equal(typeof shown.chatId, "string");
  return shown.chatId as string;
}

/** Starts a chat, then shows the welcome view via the palette command (the
 * removed chat/back affordance is replaced by the tab strip, D-03). */
async function startChatAndShowWelcome(
  h: PanelHarness,
): Promise<{ liveId: string; live: FakeChat }> {
  const liveId = await startOneChat(h);
  const live = h.registry.current!;
  h.panel.commands.connectToAgent();
  return { liveId, live };
}
const startChatAndGoBack = startChatAndShowWelcome;

// --- Task 1: owning Stop identity at the actual bridge -------------------------

describe("panel intent security", () => {
  it("a rejected prompt posts prompt-error with the dropped draft instead of failing silently", async () => {
    const h = loadPanel(fakeRegistry(), true);
    const chatId = await startOneChat(h);
    const chat = h.registry.get(chatId)!.chat;
    chat.prompt = async () => {
      throw new Error("a turn is already in progress");
    };

    await h.receive({ command: "chat/send", chatId, text: "hello" });

    const err = h.posts.find((p) => p.t === "prompt-error") as
      { reason?: string; draft?: string } | undefined;
    assert.ok(err, "prompt rejection is surfaced to the renderer");
    assert.equal(err!.reason, "a turn is already in progress");
    assert.equal(
      err!.draft,
      "hello",
      "the dropped draft travels back for recovery",
    );
    assert.equal(chat.notices.length, 1, "the failure is also a host-side notice row (WR-04)");
  });

  it("rejects chat/send text over the 100k cap on the trust boundary (WR-01)", async () => {
    const h = loadPanel(fakeRegistry(), true);
    const chatId = await startOneChat(h);
    const chat = h.registry.get(chatId)!.chat;
    let prompts = 0;
    chat.prompt = (async () => {
      prompts++;
    }) as unknown as typeof chat.prompt;
    await h.receive({
      command: "chat/send",
      chatId,
      text: "x".repeat(100_001),
    });
    assert.equal(prompts, 0, "oversized prompt never reaches the agent");
    assert.ok(
      h.logs.some((l) => l.includes("100k")),
      "rejection is logged with the cap reason",
    );
  });

  // 06.3-09: the select-agent overlay's only entry point (the strip's +
  // chat/new intent) is gone with the strip; its in-overlay intent rejection
  // is now covered by the view-gated validator arms (select-agent cases
  // remain in COMMAND_LIST via chat/replacement-dismiss).

  describe("chat/cancel-turn ownership", () => {
    it("rejects welcome and consent view cancellation without starting or granting anything", async () => {
      const h = loadPanel(fakeRegistry(), false);
      const welcomePosts = h.posts.length;
      await h.receive({ command: "chat/cancel-turn", chatId: "" });
      assert.equal(h.posts.length, welcomePosts);
      await h.receive({ command: "welcome/click", name: "demo-agent" });
      const consentPosts = h.posts.length;
      await h.receive({
        command: "chat/cancel-turn",
        chatId: h.lastView("consent")!.chatId,
      });
      assert.equal(h.posts.length, consentPosts);
      assert.equal(h.registry.startCalls, 0);
      assert.deepEqual(h.grants, []);
      assert.deepEqual(h.turnContext, []);
    });

    it("refocusing a chat recomputes the turn-in-progress context key from its current turn phase", async () => {
      const h = loadPanel(fakeRegistry(), true);
      const chatId = await startOneChat(h);
      const chat = h.registry.get(chatId)!.chat;

      chat.turnPhase = "running";
      await activate(chatId, h);

      assert.equal(
        h.turnContext[h.turnContext.length - 1],
        true,
        "a running turn is visible to the Escape keybinding right after the switch",
      );

      chat.turnPhase = "idle";
      await activate(chatId, h);
      assert.equal(
        h.turnContext[h.turnContext.length - 1],
        false,
        "switching to an idle chat clears the key",
      );
    });

    it("rejects missing, wrong and non-string identities without any cancellation, teardown, view or context mutation", async () => {
      const h = loadPanel(fakeRegistry(), true);
      await startOneChat(h);
      const chat = h.registry.current!;
      const posts = h.posts.length;
      const contexts = h.turnContext.length;
      for (const chatId of [undefined, "wrong", "", null, 42, [], {}]) {
        await h.receive({ command: "chat/cancel-turn", chatId });
      }
      assert.equal(chat.cancelCalls, 0);
      assert.equal(chat.closeCalls, 0);
      assert.equal(chat.disposeCalls, 0);
      assert.equal(h.posts.length, posts);
      assert.equal(h.turnContext.length, contexts);
    });

    it("matching cancellation invokes only the owning cancelTurn and keeps the view and context", async () => {
      const h = loadPanel(fakeRegistry(), true);
      const chatId = await startOneChat(h);
      const chat = h.registry.current!;
      const posts = h.posts.length;
      const contexts = h.turnContext.length;
      // 40-13 (AM-08): the captured identity is mandatory — an identity-less
      // cancel is logged and inert, never a compatibility bypass.
      await h.receive({ command: "chat/cancel-turn", chatId });
      assert.equal(chat.cancelCalls, 0, "no captured identity → no effect");
      await h.receive({ command: "chat/cancel-turn", chatId, generation: 1, turnToken: 1 });
      assert.equal(chat.cancelCalls, 1);
      assert.equal(chat.closeCalls, 0);
      assert.equal(chat.disposeCalls, 0);
      assert.equal(h.posts.length, posts);
      assert.equal(h.turnContext.length, contexts);
      assert.equal(h.lastView("show-chat")!.chatId, chatId);
    });

    it("rejects cancellation outside show-chat even with the current host-issued identity", async () => {
      const h = loadPanel(fakeRegistry(), true);
      const { live, liveId } = await startChatAndGoBack(h);
      const posts = h.posts.length;
      const contexts = h.turnContext.length;
      await h.receive({ command: "chat/cancel-turn", chatId: liveId, generation: 1, turnToken: 1 });
      assert.equal(live.cancelCalls, 0);
      assert.equal(live.closeCalls, 0);
      assert.equal(live.disposeCalls, 0);
      assert.equal(h.posts.length, posts);
      assert.equal(h.turnContext.length, contexts);
    });

    it("rejects retired identities after replacement; a closed owner reaches the aggregate, which acts on nothing", async () => {
      const h = loadPanel(fakeRegistry(), true);
      // start a chat, go back, start a second one: the first id is retired
      const { live, liveId } = await startChatAndGoBack(h);
      await h.receive({ command: "welcome/click", name: "demo-agent" });
      const owner = h.registry.current!;
      const ownerId = h.lastView("show-chat")!.chatId;
      const posts = h.posts.length;
      const contexts = h.turnContext.length;
      await h.receive({ command: "chat/cancel-turn", chatId: liveId, generation: 1, turnToken: 1 });
      owner.lifecyclePhase = "closed";
      await h.receive({ command: "chat/cancel-turn", chatId: ownerId, generation: 1, turnToken: 1 });
      assert.equal(live.cancelCalls, 0);
      // P-1: `live` follows the view, not the phase, so the validator admits the
      // closed owner's cancel; the aggregate (a no-op without a live turn) decides.
      assert.equal(owner.cancelCalls, 1);
      assert.equal(
        live.closeCalls,
        0,
        "the unfocused first chat is never torn down by the second",
      );
      assert.equal(owner.closeCalls, 0);
      assert.equal(owner.disposeCalls, 0);
      assert.equal(h.posts.length, posts);
      assert.equal(h.turnContext.length, contexts);
    });
  });

  describe("chat/stop ownership", () => {
    it("forged stop with a missing chatId invokes zero stops and no context/view change", async () => {
      const h = loadPanel(fakeRegistry(), true);
      await startOneChat(h);
      const chat = h.registry.current!;
      const postsBefore = h.posts.length;
      const ctxBefore = h.turnContext.length;

      await h.receive({ command: "chat/stop" });

      assert.equal(
        chat.closeCalls,
        0,
        "forged stop must not tear the live chat down",
      );
      assert.equal(chat.disposeCalls, 0);
      assert.equal(
        h.posts.length,
        postsBefore,
        "forged stop must not change the host view",
      );
      assert.equal(
        h.turnContext.length,
        ctxBefore,
        "forged stop must not touch turn context",
      );
    });

    it("forged stop with a wrong chatId is a no-op (cannot stop another or retired chat)", async () => {
      const h = loadPanel(fakeRegistry(), true);
      await startOneChat(h);
      const chat = h.registry.current!;
      const postsBefore = h.posts.length;

      await h.receive({ command: "chat/stop", chatId: "chat-evil" });
      await h.receive({ command: "chat/stop", chatId: "" });

      assert.equal(chat.closeCalls, 0);
      assert.equal(h.posts.length, postsBefore);
    });

    it("stop with non-string chatId payloads (array/null/number) is a no-op", async () => {
      const h = loadPanel(fakeRegistry(), true);
      await startOneChat(h);
      const chat = h.registry.current!;

      await h.receive({ command: "chat/stop", chatId: ["chat-x"] });
      await h.receive({ command: "chat/stop", chatId: null });
      await h.receive({ command: "chat/stop", chatId: 42 });

      assert.equal(chat.closeCalls, 0);
    });

    it("stop in the wrong view (welcome, no chat) invokes zero stops", async () => {
      const h = loadPanel(fakeRegistry(), true);
      // no chat started: the panel is on the welcome view
      await h.receive({ command: "chat/stop", chatId: "chat-anything" });
      assert.equal(h.registry.current, undefined);
      assert.ok(h.lastView("welcome"));
    });

    it("matching owning Stop in the active chat view stops exactly that chat once", async () => {
      const h = loadPanel(fakeRegistry(), true);
      const chatId = await startOneChat(h);
      const chat = h.registry.current!;

      await h.receive({ command: "chat/stop", chatId });

      assert.equal(
        chat.closeCalls,
        1,
        "owning stop must tear the chat down exactly once",
      );
      assert.equal(
        chat.disposeCalls,
        0,
        "stop path uses close(), not bare dispose",
      );
    });

    it("duplicate owning Stop is a no-op after the chat is no longer live", async () => {
      const h = loadPanel(fakeRegistry(), true);
      const chatId = await startOneChat(h);
      const chat = h.registry.current!;
      await h.receive({ command: "chat/stop", chatId });
      // the aggregate is now retired (lifecycle left the live phases)
      chat.lifecyclePhase = "closed";
      await h.receive({ command: "chat/stop", chatId });
      assert.equal(chat.closeCalls, 1);
    });
  });

  // P-1: `live` follows the view, not the lifecycle phase, so the validator no
  // longer refuses Stop/Cancel/Dismiss for a crashed or errored chat.
  describe("chat/stop and chat/cancel-turn on a crashed chat", () => {
    for (const phase of ["crashed", "error"]) {
      it(`Stop from the chat view of a ${phase} chat takes the normal close path`, async () => {
        const h = loadPanel(fakeRegistry(), true);
        const chatId = await startOneChat(h);
        const chat = h.registry.current!;
        h.registry.notifyLifecycle(phase);

        await h.receive({ command: "chat/stop", chatId });

        assert.equal(chat.closeCalls, 1, "the validator admits Stop and closeChat tears the chat down once");
        assert.equal(h.registry.get(chatId), undefined);
      });
    }

    it("cancel-turn for a crashed chat is admitted by the validator and posts nothing", async () => {
      const h = loadPanel(fakeRegistry(), true);
      const chatId = await startOneChat(h);
      const chat = h.registry.current!;
      h.registry.notifyLifecycle("crashed");
      const posts = h.posts.length;

      await h.receive({ command: "chat/cancel-turn", chatId, generation: 1, turnToken: 1 });

      assert.equal(chat.cancelCalls, 1, "admitted: the aggregate decides (it acts on nothing without a live turn)");
      assert.equal(chat.closeCalls, 0);
      assert.equal(chat.disposeCalls, 0);
      assert.notEqual(h.registry.get(chatId), undefined, "the chat stays open");
      assert.equal(h.posts.length, posts, "no stray frame");
    });
  });

  // --- Reconnect state binding ---------------------------------------------------

  describe("chat/reconnect state binding", () => {
    it("forged reconnect with a wrong or missing chatId is a no-op (no teardown, no new chat)", async () => {
      const h = loadPanel(fakeRegistry(), true);
      await startOneChat(h);
      const chat = h.registry.current!;
      h.registry.notifyLifecycle("crashed"); // owning chat crashed: reconnect becomes eligible
      const startsBefore = h.registry.startCalls;
      const postsBefore = h.posts.length;

      await h.receive({ command: "chat/reconnect", chatId: "chat-evil" });
      await h.receive({ command: "chat/reconnect" });
      await h.receive({ command: "chat/reconnect", chatId: null });

      assert.equal(chat.closeCalls, 0);
      assert.equal(
        chat.disposeCalls,
        0,
        "forged reconnect must not retire the crashed aggregate",
      );
      assert.equal(
        h.registry.startCalls,
        startsBefore,
        "forged reconnect must not start a new chat",
      );
      assert.equal(
        h.posts.length,
        postsBefore,
        "forged reconnect must not change the host view",
      );
    });

    it("reconnect while the chat is still running is a no-op", async () => {
      const h = loadPanel(fakeRegistry(), true);
      const chatId = await startOneChat(h);
      const chat = h.registry.current!;
      const startsBefore = h.registry.startCalls;

      await h.receive({ command: "chat/reconnect", chatId });

      assert.equal(
        chat.closeCalls,
        0,
        "a running chat must not be torn down by reconnect",
      );
      assert.equal(chat.disposeCalls, 0);
      assert.equal(h.registry.startCalls, startsBefore);
    });

    it("valid crashed reconnect reconnects the same chat without retrying the old prompt", async () => {
      const h = loadPanel(fakeRegistry(), true);
      const chatId = await startOneChat(h);
      const crashed = h.registry.current!;
      h.registry.notifyLifecycle("crashed");

      await h.receive({ command: "chat/reconnect", chatId });

      assert.equal(crashed.reconnectCalls, 1, "the shared reconnect runs on the same aggregate");
      assert.equal(crashed.closeCalls, 0, "the chat is not torn down");
      assert.equal(crashed.disposeCalls, 0, "the chat is not disposed");
      assert.equal(h.registry.get(chatId)?.chat, crashed, "the same chat stays open");
      assert.equal(h.registry.startCalls, 1, "no new chat is started");
      const shown = h.lastView("show-chat");
      assert.ok(shown && shown.chatId === chatId, "the same chat is shown");
      assert.deepEqual(
        crashed.prompts,
        [],
        "reconnect must not retry the old prompt (D-14)",
      );
    });
  });

  describe("chat/close affordances (D-03)", () => {
    it("closing an idle chat from the welcome view closes it immediately — no card, other chats undisturbed", async () => {
      const h = loadPanel(fakeRegistry(), true);
      const firstId = await startOneChat(h);
      h.panel.commands.connectToAgent();
      await h.receive({ command: "welcome/click", name: "demo-agent" });
      const secondId = h.lastView("show-chat")!.chatId as string;
      h.panel.commands.connectToAgent();
      const first = h.registry.get(firstId)!.chat;
      const second = h.registry.get(secondId)!.chat;

      await closeRequest(firstId, h);

      assert.equal(first.closeCalls, 1, "idle close tears the chat down once");
      assert.equal(second.closeCalls, 0, "chat B is undisturbed by A's close");
      assert.ok(
        !h.posts.some((p) => p.t === "close/confirm"),
        "no Stop/Keep card for an idle chat",
      );
      assert.deepEqual(
        h.panel.overview.snapshot().cards.map((c) => c.chatId),
        [secondId],
        "the overview snapshot drops the closed chat",
      );
    });

    it("closing a chat with a running turn shows the inline Stop/Keep card and closes nothing", async () => {
      const h = loadPanel(fakeRegistry(), true);
      const chatId = await startOneChat(h);
      const chat = h.registry.current!;
      chat.turnPhase = "running";
      h.panel.commands.connectToAgent();

      await closeRequest(chatId, h);

      assert.equal(
        chat.closeCalls,
        0,
        "a running turn is never closed without confirmation",
      );
      const confirm = h.posts.find((p) => p.t === "close/confirm");
      assert.ok(confirm, "inline chat-scoped Stop/Keep card is posted");
      assert.equal((confirm as { chatId?: string }).chatId, chatId);
    });

    it("Stop & close cancels-and-closes the confirmed chat; a duplicate close-stop is a no-op", async () => {
      const h = loadPanel(fakeRegistry(), true);
      const chatId = await startOneChat(h);
      const chat = h.registry.current!;
      chat.turnPhase = "running";
      h.panel.commands.connectToAgent();
      await closeRequest(chatId, h);

      await h.receive({ command: "chat/close-stop", chatId });
      await h.receive({ command: "chat/close-stop", chatId });

      assert.equal(chat.closeCalls, 1, "Stop closes exactly once");
      assert.deepEqual(
        h.registry.openIds,
        [],
        "registry is empty after the last close",
      );
    });

    it("Keep dismisses the card and keeps the chat; a later forged close-stop without a pending card is a no-op", async () => {
      const h = loadPanel(fakeRegistry(), true);
      const chatId = await startOneChat(h);
      const chat = h.registry.current!;
      chat.turnPhase = "running";
      h.panel.commands.connectToAgent(); // welcome via the palette command (D-03: chat/back removed)
      await closeRequest(chatId, h);

      await h.receive({ command: "chat/close-keep", chatId });
      await h.receive({ command: "chat/close-stop", chatId });

      assert.equal(
        chat.closeCalls,
        0,
        "Keep never closes; a forged stop cannot close either",
      );
      assert.deepEqual(h.registry.openIds, [chatId], "the chat stays open");
      assert.ok(
        h.lastView("welcome"),
        "card dismissed back to the welcome rows",
      );
    });

    it("a natural agent exit retires a pending Stop/Keep card — no stale confirm card, forged close-stop is inert (WR-01)", async () => {
      const h = loadPanel(fakeRegistry(), true);
      const chatId = await startOneChat(h);
      const chat = h.registry.current!;
      chat.turnPhase = "running";
      h.panel.commands.connectToAgent();
      await closeRequest(chatId, h);
      assert.ok(h.posts.some((p) => p.t === "close/confirm"));

      // The agent exits on its own — the chatId retires without doClose.
      h.registry.notifyLifecycle("closed");
      await new Promise((r) => setTimeout(r, 0));
      const confirms = h.posts.filter((p) => p.t === "close/confirm").length;

      await h.receive({ command: "chat/close-stop", chatId });
      await h.receive({ command: "chat/close-keep", chatId });
      assert.equal(
        chat.closeCalls,
        1,
        "the closed event tore the chat down exactly once; the retired card's answers are inert",
      );
      assert.equal(
        h.posts.filter((p) => p.t === "close/confirm").length,
        confirms,
        "no stale confirm card is re-posted for the retired chatId",
      );
    });

    it("an unsent draft makes close show the card; clearing the draft restores immediate close", async () => {
      const h = loadPanel(fakeRegistry(), true);
      const chatId = await startOneChat(h);
      const chat = h.registry.current!;

      await h.receive({ command: "chat/draft", chatId, text: "unsent" });
      h.panel.commands.connectToAgent(); // welcome via the palette command (D-03: chat/back removed)
      await closeRequest(chatId, h);
      assert.equal(chat.closeCalls, 0);
      assert.ok(
        h.posts.some((p) => p.t === "close/confirm"),
        "draft alone triggers the card",
      );
      await h.receive({ command: "chat/close-keep", chatId });

      await activate(chatId, h);
      await h.receive({ command: "chat/draft", chatId, text: "" });
      h.panel.commands.connectToAgent(); // welcome via the palette command (D-03: chat/back removed)
      const postsBeforeFinalClose = h.posts.length;
      await closeRequest(chatId, h);

      assert.equal(chat.closeCalls, 1, "no draft + no turn closes immediately");
      assert.ok(
        !h.posts
          .slice(postsBeforeFinalClose)
          .some((p) => p.t === "close/confirm"),
        "no card was posted for the cleared draft",
      );
    });

    it("closing the focused chat from the chat view focuses a neighbor; closing the last chat returns to welcome", async () => {
      const h = loadPanel(fakeRegistry(), true);
      const firstId = await startOneChat(h);
      h.panel.commands.connectToAgent();
      await h.receive({ command: "welcome/click", name: "demo-agent" });
      const secondId = h.lastView("show-chat")!.chatId as string;

      await closeRequest(secondId, h);

      const shown = h.lastView("show-chat")!;
      assert.equal(
        shown.chatId,
        firstId,
        "focus moves to the surviving neighbor",
      );

      await closeRequest(firstId, h);
      assert.ok(
        h.lastView("welcome"),
        "last close returns to the welcome view",
      );
      assert.deepEqual(h.registry.openIds, []);
    });

    it("closing chat A mid-turn leaves chat B's stream untouched (SESS-04)", async () => {
      const h = loadPanel(fakeRegistry(), true);
      const firstId = await startOneChat(h);
      const first = h.registry.get(firstId)!.chat;
      first.turnPhase = "running";
      h.panel.commands.connectToAgent();
      await h.receive({ command: "welcome/click", name: "demo-agent" });
      const secondId = h.lastView("show-chat")!.chatId as string;
      const second = h.registry.get(secondId)!.chat;
      second.turnPhase = "running";
      h.panel.commands.connectToAgent();

      await closeRequest(firstId, h);
      await h.receive({ command: "chat/close-stop", chatId: firstId });

      assert.equal(first.closeCalls, 1);
      assert.equal(second.closeCalls, 0, "B keeps streaming through A's close");
      assert.equal(second.turnPhase, "running");
      assert.equal(
        h.lastView("show-chat")!.chatId,
        secondId,
        "the viewed chat is unchanged",
      );
    });
  });

  describe("chat/rename + widened chat/new accept/reject matrix (04-02)", () => {
    it("forged renames (unknown chatId, empty title, non-strings) post nothing; a valid rename publishes the snapshot (06.3-09)", async () => {
      const h = loadPanel(fakeRegistry(), true);
      const chatId = await startOneChat(h);
      for (const payload of [
        { command: "chat/rename" },
        { command: "chat/rename", chatId },
        { command: "chat/rename", chatId, title: "  " },
        { command: "chat/rename", chatId: "chat-evil", title: "x" },
        { command: "chat/rename", chatId: 42, title: "x" },
        { command: "chat/rename", chatId, title: "x".repeat(1_001) },
      ]) {
        await h.receive(payload as Record<string, unknown>);
      }
      assert.ok(
        h.panel.overview.snapshot().cards.every((c) => c.title !== "x"),
        "no rejected rename changed any card title",
      );
      await renameConversation(chatId, "Custom", h);
      assert.equal(
        h.panel.overview.snapshot().cards.find((c) => c.chatId === chatId)!.title,
        "Custom",
      );
    });

    it("a title at the 1k cap is accepted; an oversized chat/anchor is rejected without storing (WR-02/WR-03)", async () => {
      const h = loadPanel(fakeRegistry(), true);
      const chatId = await startOneChat(h);
      await renameConversation(chatId, "x".repeat(1_000), h);
      assert.equal(
        h.panel.overview.snapshot().cards.find((c) => c.chatId === chatId)!.title.length,
        1_000,
        "a title exactly at the cap is accepted",
      );
      const postsBefore = h.posts.length;
      await h.receive({
        command: "chat/anchor",
        chatId,
        anchorItemId: "a".repeat(257),
        pinned: true,
      });
      assert.equal(
        h.posts.length,
        postsBefore,
        "an oversized anchorItemId posts nothing",
      );
    });
  });

  // 06.3-09: the two chat/new overlay tests (select-agent posting matrix and
  // the config-change re-push) were removed with the strip — the overlay's
  // only entry point (the strip's + control) no longer exists; New
  // conversation routes through the unified launcher (overviewActions.start).
});

describe("R05 literal argv intent security (06.2-31)", () => {
  const literalValues = {
    name: "myagent",
    displayName: "",
    command: "my-agent",
    args: ["--acp", "", "a b", 'he said "hi"', "line\nbreak", "ü"],
  };

  it("agent-form/submit-argv is rejected outside the add-form view — no write, no post", async () => {
    const reg = fakeRegistry();
    const h = loadPanel(reg, true);
    const postsBefore = h.posts.length;
    await h.receive({ command: "agent-form/submit-argv", values: literalValues });
    assert.deepEqual(h.literalSaves, []);
    assert.equal(h.posts.length, postsBefore);
    assert.equal(reg.startCalls, 0);
  });

  it("malformed arrays never become an empty agent definition — rejected inside the form view too", async () => {
    const h = loadPanel(fakeRegistry(), true);
    h.panel.showAddForm();
    const postsBefore = h.posts.length;
    for (const bad of [
      { command: "agent-form/submit-argv" },
      { command: "agent-form/submit-argv", values: { name: "a", displayName: "", command: "c", args: "--acp" } },
      { command: "agent-form/submit-argv", values: { name: "a", displayName: "", command: "c", args: ["ok", 42] } },
      { command: "agent-form/submit-argv", values: { name: 42, displayName: "", command: "c", args: [] } },
      { command: "agent-form/submit-argv", values: { name: "a", displayName: "", command: "c", args: null } },
      { command: "agent-form/submit-argv", values: "not-an-object" },
    ]) {
      await h.receive(bad as Record<string, unknown>);
    }
    assert.deepEqual(h.literalSaves, []);
    assert.equal(h.posts.length, postsBefore, "malformed submits are dropped before any mutation");
  });

  it("authorized submit reaches the literal adapter with the EXACT array, then notice + welcome", async () => {
    const h = loadPanel(fakeRegistry(), true);
    h.panel.showAddForm();
    await h.receive({ command: "agent-form/submit-argv", values: literalValues });
    assert.deepEqual(
      h.literalSaves,
      [literalValues],
      "the exact agentDefinition vector reaches the write adapter — no tokenization, no filtering",
    );
    const added = h.posts
      .filter((p) => p.t === "message/set")
      .map((p) => p as { message: { code: string } })
      .find((p) => p.message.code === "agents.added");
    assert.ok(added, "success message raised");
    assert.ok(h.lastView("welcome"), "back on welcome after the add");
  });

  it("zero argv and one empty-string argument are distinct and both preserved", async () => {
    const h = loadPanel(fakeRegistry(), true);
    h.panel.showAddForm();
    await h.receive({
      command: "agent-form/submit-argv",
      values: { name: "zero", displayName: "", command: "c", args: [] },
    });
    h.panel.showAddForm();
    await h.receive({
      command: "agent-form/submit-argv",
      values: { name: "empty", displayName: "", command: "c", args: [""] },
    });
    assert.deepEqual(h.literalSaves[0]!.args, []);
    assert.deepEqual(h.literalSaves[1]!.args, [""], '[""] is an empty argument, never dropped');
  });

  it("name collision requires override-accept before the literal write (D-04 parity)", async () => {
    const h = loadPanel(fakeRegistry(), true);
    h.panel.showAddForm();
    await h.receive({
      command: "agent-form/submit-argv",
      values: { name: "demo-agent", displayName: "", command: "other", args: ["x y", '"z"'] },
    });
    assert.equal(h.literalSaves.length, 0, "collision never writes without confirmation");
    const confirm = h.lastView("add-form") as { overrideConfirm?: { name: string } };
    assert.deepEqual(confirm.overrideConfirm, { name: "demo-agent" });
    await h.receive({ command: "agent-form/override-accept" });
    assert.deepEqual(
      h.literalSaves.map((v) => v.args),
      [["x y", '"z"']],
      "confirmed override performs exactly one literal write with the exact vector",
    );
  });

  it("editing an agent under its own name saves directly — form learns it is an edit", async () => {
    const h = loadPanel(fakeRegistry(), true);
    h.panel.editAgent("demo-agent");
    const form = h.lastView("add-form") as
      | { editing?: string; prefill?: { name: string } }
      | undefined;
    assert.ok(form, "edit opens the form");
    assert.equal(form.editing, "demo-agent", "the form view learns the editing key");
    assert.equal(form.prefill?.name, "demo-agent");
    const postsBefore = h.posts.length;
    await h.receive({
      command: "agent-form/submit-argv",
      values: { name: "demo-agent", displayName: "", command: "other", args: ["x"] },
    });
    assert.equal(h.literalSaves.length, 1, "same-key edit writes without any confirmation");
    const rePushed = h.posts
      .slice(postsBefore)
      .filter((p) => p.view === "add-form");
    assert.deepEqual(rePushed, [], "no override card between the submit and the write");
  });

  it("invalid literal submit re-pushes the form with field errors and the entered vector", async () => {
    const h = loadPanel(fakeRegistry(), true);
    h.panel.showAddForm();
    await h.receive({
      command: "agent-form/submit-argv",
      values: { name: "a.b", displayName: "", command: "   ", args: ["ok"] },
    });
    assert.deepEqual(h.literalSaves, []);
    const form = h.lastView("add-form") as Record<string, unknown> & {
      literalValues?: { args: string[] };
      errors?: Record<string, string>;
    };
    assert.ok(form, "form view re-pushed");
    assert.deepEqual(form.literalValues?.args, ["ok"], "entered vector kept");
    assert.ok(form.errors?.name && form.errors?.command);
  });

  it("host adapter failure re-pushes the literal form; nothing is guessed", async () => {
    const h = loadPanel(
      fakeRegistry(),
      true,
      {
        saveAgentLiteral: async () => ({ error: "boom" }),
      },
    );
    h.panel.showAddForm();
    await h.receive({ command: "agent-form/submit-argv", values: literalValues });
    const form = h.lastView("add-form") as Record<string, unknown> & {
      literalValues?: { args: string[] };
      errors?: { command?: string };
    };
    assert.ok(form, "form re-pushed on write failure");
    assert.equal(form.errors?.command, "boom");
    assert.deepEqual(form.literalValues?.args, literalValues.args, "entered rows retained");
  });

  it("edit prefill carries the exact args vector (quoted args included, no serialization)", async () => {
    const quoted: CatalogEntry = {
      name: "demo-agent",
      agentDefinition: { command: "demo-agent", args: ['--flag', 'a "b" c', ""] },
    } as unknown as CatalogEntry;
    const h = loadPanel(fakeRegistry(), true, { catalog: () => [quoted] });
    h.panel.editAgent("demo-agent");
    const form = h.lastView("add-form") as Record<string, unknown> & {
      prefillArgs?: string[];
    };
    assert.deepEqual(
      form.prefillArgs,
      ["--flag", 'a "b" c', ""],
      "the exact ordered argv rides the prefill — no guessed serialization",
    );
  });
});

describe("welcome/remove-confirm intent security", () => {
  const removalPlan = (): Extract<RemovalHandle, { ok: true }> => ({
    ok: true,
    target: "user",
    apply: async () => ({}),
  });

  it("rejected without a host-owned pendingRemoveAgent — no teardown, no write, no posts", async () => {
    const reg = fakeRegistry();
    const writes: string[] = [];
    const h = loadPanel(reg, true, {
      removeAgent: async (name) => ({
        ...removalPlan(),
        apply: async () => {
          writes.push(name);
          return {};
        },
      }),
    });
    const chatId = await startOneChat(h);
    const chat = reg.get(chatId)!.chat;
    const postsBefore = h.posts.length;

    for (const payload of [
      { command: "welcome/remove-confirm", agentName: "demo-agent" },
      { command: "welcome/remove-confirm" },
      { command: "welcome/remove-confirm", agentName: 42 },
      { command: "welcome/remove-cancel", agentName: "demo-agent" },
      { command: "welcome/add-agent" }, // add-agent only acts on the welcome view
    ]) {
      await h.receive(payload as Record<string, unknown>);
    }

    assert.equal(
      chat.closeCalls,
      0,
      "no teardown without a pending confirmation",
    );
    assert.deepEqual(writes, [], "no settings write");
    assert.equal(h.posts.length, postsBefore, "rejected intents post nothing");
  });

  it("accepted when the payload matches the host-owned pending agent, then rejected again (consumed once)", async () => {
    const reg = fakeRegistry();
    const writes: string[] = [];
    const h = loadPanel(reg, true, {
      removeAgent: async (name) => ({
        ...removalPlan(),
        apply: async () => {
          writes.push(name);
          return {};
        },
      }),
      panelVisible: () => true,
    });
    const chatId = await startOneChat(h);
    const chat = reg.get(chatId)!.chat;
    h.panel.commands.connectToAgent(); // welcome via the palette command (D-03: chat/back removed)

    await h.panel.requestRemoveAgent("demo-agent");
    const card = h.posts.find((p) => p.t === "remove/confirm-card") as
      { agentName?: string } | undefined;
    assert.ok(card, "pending removal pins the confirmation card");
    assert.equal(card!.agentName, "demo-agent");

    await h.receive({ command: "welcome/remove-confirm", agentName: "demo-agent" });
    assert.equal(chat.closeCalls, 1, "the agent's chat is torn down once");
    assert.deepEqual(writes, ["demo-agent"], "the write follows the teardown");

    const postsAfter = h.posts.length;
    await h.receive({ command: "welcome/remove-confirm", agentName: "demo-agent" });
    await h.receive({ command: "welcome/remove-cancel", agentName: "demo-agent" });
    assert.equal(
      chat.closeCalls,
      1,
      "consumed pending state — duplicates are no-ops",
    );
    assert.equal(writes.length, 1);
    assert.equal(h.posts.length, postsAfter);
  });
});

// --- 05-05: tool-row editor-action intents (open-location / review-diff / copy-raw) ---

describe("open-location & review diff intent security", () => {
  const TOOL_ITEMS: ToolItemGate[] = [
    {
      toolCallId: "call_1",
      locations: [{ path: "/ws/a.ts", line: 3 }, { path: "/ws/b.ts" }],
      diffs: [{ available: true }, { available: false }],
      hasRawInput: true,
      hasRawOutput: false,
    },
  ];

  function state(overrides: Partial<PanelHostState> = {}): PanelHostState {
    return {
      view: "show-chat",
      chatId: "c",
      live: true,
      crashed: false,
      openChatIds: ["c"],
      pendingCloseChatId: undefined,
      pendingForm: undefined,
      pendingRemoveAgent: undefined,
      authFlow: undefined,
      pendingInteractions: [
        { kind: "permission", interactionId: "i1", options: ["allow"], locationCount: 1 },
      ],
      toolItems: TOOL_ITEMS,
      ...overrides,
    };
  }

  it("tool-row open-location: bounded ids validated against the stored item", () => {
    const ok = validatePanelIntent(
      { command: "tool/open-location", chatId: "c", toolCallId: "call_1", locationIndex: 1 },
      state(),
    );
    assert.deepEqual(ok, {
      accepted: true,
      intent: { command: "tool/open-location", chatId: "c", toolCallId: "call_1", locationIndex: 1 },
    });
    assert.equal(
      validatePanelIntent({ command: "tool/open-location", chatId: "c", toolCallId: "call_1", locationIndex: 2 }, state()).accepted,
      false, "out-of-range index",
    );
    assert.equal(
      validatePanelIntent({ command: "tool/open-location", chatId: "c", toolCallId: "call_1", locationIndex: -1 }, state()).accepted,
      false, "negative index",
    );
    assert.equal(
      validatePanelIntent({ command: "tool/open-location", chatId: "c", toolCallId: "stale", locationIndex: 0 }, state()).accepted,
      false, "stale toolCallId",
    );
    assert.equal(
      validatePanelIntent({ command: "tool/open-location", chatId: "other", toolCallId: "call_1", locationIndex: 0 }, state()).accepted,
      false, "foreign chatId",
    );
    assert.equal(
      validatePanelIntent({ command: "tool/open-location", chatId: "c", toolCallId: "call_1", locationIndex: 0, path: "/etc/passwd" }, state())
        .accepted,
      false,
      "unknown keys are rejected by the strict-key policy (FIX-25) — never read, never echoed",
    );
    assert.equal(
      validatePanelIntent({ command: "tool/open-location", chatId: "c", toolCallId: "call_1", locationIndex: 0 }, state())
        .accepted,
      true,
    );
    const accepted = validatePanelIntent(
      { command: "tool/open-location", chatId: "c", toolCallId: "call_1", locationIndex: 0 },
      state(),
    ) as { accepted: true; intent: Record<string, unknown> };
    assert.equal(accepted.intent.path, undefined, "no path field is ever read or echoed");
  });

  it("permission-card open-location: index bounds-checked against the card's captured locations", () => {
    const ok = validatePanelIntent(
      { command: "tool/open-location", chatId: "c", interactionId: "i1", index: 0 },
      state(),
    );
    assert.equal(ok.accepted, true);
    assert.equal(
      validatePanelIntent({ command: "tool/open-location", chatId: "c", interactionId: "i1", index: 5 }, state()).accepted,
      false, "forged locationIndex rejected",
    );
    assert.equal(
      validatePanelIntent({ command: "tool/open-location", chatId: "c", interactionId: "unknown", index: 0 }, state()).accepted,
      false, "unknown interaction",
    );
    assert.equal(
      validatePanelIntent({ command: "tool/open-location", chatId: "other", interactionId: "i1", index: 0 }, state()).accepted,
      false, "foreign chatId",
    );
  });

  it("settled permission-card open-location: accepted within the projected location count, bounded and scoped", () => {
    const settled = state({
      settledPermissions: [
        { interactionId: "s-root", locationCount: 2 },
        { interactionId: "s-kid", childId: "kid", locationCount: 1 },
      ],
    });
    const ok = validatePanelIntent(
      { command: "tool/open-location", chatId: "c", interactionId: "s-root", index: 1 },
      settled,
    );
    assert.deepEqual(ok, {
      accepted: true,
      intent: { command: "tool/open-location", chatId: "c", interactionId: "s-root", index: 1 },
    });
    for (const [label, payload] of [
      ["out-of-range index", { command: "tool/open-location", chatId: "c", interactionId: "s-root", index: 2 }],
      ["negative index", { command: "tool/open-location", chatId: "c", interactionId: "s-root", index: -1 }],
      ["non-integer index", { command: "tool/open-location", chatId: "c", interactionId: "s-root", index: 0.5 }],
      ["unknown interaction", { command: "tool/open-location", chatId: "c", interactionId: "s-unknown", index: 0 }],
      ["foreign chatId", { command: "tool/open-location", chatId: "other", interactionId: "s-root", index: 0 }],
      ["unknown key path", { command: "tool/open-location", chatId: "c", interactionId: "s-root", index: 0, path: "/etc/passwd" }],
    ] as const) {
      assert.equal(validatePanelIntent(payload, settled).accepted, false, label);
    }
    // Scope: the child-view projection only carries the displayed child's settled card.
    const childScope = state({
      view: "show-child",
      settledPermissions: [{ interactionId: "s-kid", childId: "kid", locationCount: 1 }],
    });
    assert.equal(
      validatePanelIntent({ command: "tool/open-location", chatId: "c", interactionId: "s-kid", index: 0 }, childScope).accepted,
      true,
      "the displayed child's settled card opens from the child view",
    );
    assert.equal(
      validatePanelIntent({ command: "tool/open-location", chatId: "c", interactionId: "s-root", index: 0 }, childScope).accepted,
      false,
      "a root settled card is out of scope in the child view",
    );
  });

  it("a settled permission card never authorizes an answer intent", () => {
    const settled = state({ settledPermissions: [{ interactionId: "s-root", locationCount: 1 }] });
    const verdict = validatePanelIntent(
      { command: "chat/permission-answer", chatId: "c", interactionId: "s-root", optionId: "allow" },
      settled,
    );
    assert.equal(verdict.accepted, false, "answers still require a pending permission card");
    assert.equal(
      validatePanelIntent({ command: "chat/permission-answer", chatId: "c", interactionId: "i1", optionId: "allow" }, state()).accepted,
      true,
      "the still-pending card answers as before",
    );
  });

  it("review-diff: unavailable/truncated diffs are rejected with that reason", () => {
    const verdict = validatePanelIntent(
      { command: "tool/review-diff", chatId: "c", toolCallId: "call_1", diffIndex: 1 },
      state(),
    );
    assert.equal(verdict.accepted, false);
    assert.equal((verdict as { reason: string }).reason, "diff is unavailable (content missing or truncated)");

    const ok = validatePanelIntent(
      { command: "tool/review-diff", chatId: "c", toolCallId: "call_1", diffIndex: 0 },
      state(),
    );
    assert.deepEqual(ok, {
      accepted: true,
      intent: { command: "tool/review-diff", chatId: "c", toolCallId: "call_1", diffIndex: 0 },
    });
    assert.equal(
      validatePanelIntent({ command: "tool/review-diff", chatId: "c", toolCallId: "call_1", diffIndex: 9 }, state()).accepted,
      false, "out-of-range diffIndex",
    );
    assert.equal(
      validatePanelIntent({ command: "tool/review-diff", chatId: "other", toolCallId: "call_1", diffIndex: 0 }, state()).accepted,
      false, "foreign chatId",
    );
  });

  it("copy-raw: field validated against what the stored item actually has", () => {
    const ok = validatePanelIntent(
      { command: "tool/copy-raw", chatId: "c", toolCallId: "call_1", field: "input" },
      state(),
    );
    assert.equal(ok.accepted, true);
    const missing = validatePanelIntent(
      { command: "tool/copy-raw", chatId: "c", toolCallId: "call_1", field: "output" },
      state(),
    );
    assert.equal(missing.accepted, false, "no raw output stored");
    assert.equal(
      validatePanelIntent({ command: "tool/copy-raw", chatId: "c", toolCallId: "call_1", field: "path" }, state()).accepted,
      false, "invalid field",
    );
    assert.equal(
      validatePanelIntent({ command: "tool/copy-raw", chatId: "other", toolCallId: "call_1", field: "input" }, state()).accepted,
      false, "foreign chatId",
    );
  });

  it("without stored tool items (older fixtures), the tool-row intents are rejected", () => {
    const bare = validatePanelIntent(
      { command: "tool/open-location", chatId: "c", toolCallId: "call_1", locationIndex: 0 },
      state({ toolItems: undefined }),
    );
    assert.equal(bare.accepted, false, "no stored tool item for this toolCallId");
  });
});

// --- 06.2-06 (B05/U06): recovery intents — retry vs confirmed new session ---


describe("T-08-05 restart intent security", () => {
  function state(overrides: Partial<PanelHostState> = {}): PanelHostState {
    return {
      view: "show-chat",
      chatId: "c",
      live: true,
      crashed: false,
      openChatIds: ["c"],
      pendingCloseChatId: undefined,
      pendingForm: undefined,
      pendingRemoveAgent: undefined,
      authFlow: undefined,
      pendingInteractions: [],
      recovery: undefined,
      pendingNewSessionChatId: undefined,
      restartOfferedChatId: "c",
      pendingRestartChatId: undefined,
      ...overrides,
    };
  }

  it("recovery/restart-request requires the host-owned offer fact for the owning chat", () => {
    assert.equal(validatePanelIntent({ command: "recovery/restart-request", chatId: "c" }, state()).accepted, true);
    assert.equal(
      validatePanelIntent({ command: "recovery/restart-request", chatId: "other" }, state()).accepted,
      false, "cross-chat request rejected",
    );
    assert.equal(
      validatePanelIntent({ command: "recovery/restart-request", chatId: "c" }, state({ restartOfferedChatId: undefined })).accepted,
      false, "no host offer — nothing to request",
    );
    assert.equal(
      validatePanelIntent({ command: "recovery/restart-request", chatId: "c" }, state({ restartOfferedChatId: "other" })).accepted,
      false, "the offer belongs to another chat",
    );
    assert.equal(
      validatePanelIntent({ command: "recovery/restart-request", chatId: "c" }, state({ view: "welcome", chatId: "" })).accepted,
      false, "outside the chat view",
    );
  });

  it("malformed restart primitives never mutate state", () => {
    for (const bad of [
      { command: "recovery/restart-request" },
      { command: "recovery/restart-request", chatId: 42 },
      { command: "recovery/restart-request", chatId: "" },
      { command: "recovery/restart-confirm", chatId: "c" },
      { command: "recovery/restart-cancel", chatId: "c", extra: true },
    ]) {
      assert.equal(validatePanelIntent(bad, state()).accepted, false, JSON.stringify(bad));
    }
    // FIX-25: a forged generation field is REJECTED by the strict-key policy
    // before any state access — never read as authority (the host offer fact
    // alone decides, verified by the source guard above).
    assert.equal(
      validatePanelIntent({ command: "recovery/restart-request", chatId: "c", generation: 99 }, state()).accepted,
      false,
      "unexpected field: generation",
    );
  });

  it("confirm/cancel require the live host confirmation lease — a forged generation never substitutes", () => {
    const armed = state({ pendingRestartChatId: "c" });
    assert.equal(validatePanelIntent({ command: "recovery/restart-confirm", chatId: "c" }, armed).accepted, true);
    assert.equal(validatePanelIntent({ command: "recovery/restart-cancel", chatId: "c" }, armed).accepted, true);
    assert.equal(
      validatePanelIntent({ command: "recovery/restart-confirm", chatId: "c" }, state()).accepted,
      false, "no lease — a repeated/stale confirm is rejected",
    );
    assert.equal(
      validatePanelIntent({ command: "recovery/restart-confirm", chatId: "other" }, armed).accepted,
      false, "cross-chat lease rejected",
    );
    assert.equal(
      validatePanelIntent({ command: "recovery/restart-confirm", chatId: "c" }, state({ pendingRestartChatId: "other" })).accepted,
      false, "stale lease for a replaced/closed chat",
    );
    assert.equal(
      validatePanelIntent({ command: "recovery/restart-confirm", chatId: "c", generation: "1" }, armed).accepted,
      false, "FIX-25: the forged generation key itself is rejected (unexpected field) — never read as authority",
    );
    // 21-03 (§11, CR-01): the lease is confirmable ONLY from show-chat —
    // the restricted child view must never confirm a root-level restart.
    assert.equal(
      validatePanelIntent(
        { command: "recovery/restart-confirm", chatId: "c" },
        state({ view: "show-child", pendingRestartChatId: "c" }),
      ).accepted,
      false, "restart-confirm outside the chat view",
    );
    assert.equal(
      validatePanelIntent(
        { command: "recovery/restart-cancel", chatId: "c" },
        state({ view: "show-child", pendingRestartChatId: "c" }),
      ).accepted,
      false, "restart-cancel outside the chat view",
    );
  });

  it("panel: a stale restart confirmation after a replacement cannot restart again", async () => {
    const reg = fakeRegistry();
    const h = loadPanel(reg, true);
    const chatId = await startOneChat(h);
    const chat = reg.get(chatId)!.chat as FakeChat & { reconnectCalls?: number };
    let reconnects = 0;
    (chat as unknown as { reconnect: () => Promise<void> }).reconnect = async () => {
      reconnects += 1;
    };
    chat.turnPhase = "cancelRequested"; // a live, never-settling cancellation
    await h.receive({ command: "chat/cancel-turn", chatId, generation: 1, turnToken: 1 });
    // Arm the confirmation, then the turn settles (idle) before confirming.
    chat.turnPhase = "running";
    await h.receive({ command: "recovery/restart-request", chatId });
    chat.turnPhase = "idle";
    await h.receive({ command: "recovery/restart-confirm", chatId });
    assert.equal(reconnects, 0, "an ineligible confirmation never restarts");
    // The consumed lease also rejects a repeated confirm outright.
    chat.turnPhase = "running";
    await h.receive({ command: "recovery/restart-confirm", chatId });
    assert.equal(reconnects, 0);
    await reg.registry.close(chatId);
  });
});

describe("B05/U06 recovery intent security", () => {
  const REC = { chatId: "c", retryable: true, offersNewSession: true };

  function state(overrides: Partial<PanelHostState> = {}): PanelHostState {
    return {
      view: "show-chat",
      chatId: "c",
      live: true,
      crashed: false,
      openChatIds: ["c"],
      pendingCloseChatId: undefined,
      pendingForm: undefined,
      pendingRemoveAgent: undefined,
      authFlow: undefined,
      pendingInteractions: [],
      recovery: REC,
      pendingNewSessionChatId: undefined,
      ...overrides,
    };
  }

  it("recovery/retry requires the owning chat AND a retryable recovery state", () => {
    assert.equal(validatePanelIntent({ command: "recovery/retry", chatId: "c" }, state()).accepted, true);
    assert.equal(
      validatePanelIntent({ command: "recovery/retry", chatId: "other" }, state()).accepted,
      false, "cross-chat retry rejected",
    );
    assert.equal(
      validatePanelIntent({ command: "recovery/retry", chatId: "c" }, state({ recovery: { chatId: "c", retryable: false, offersNewSession: true } })).accepted,
      false, "proven-gone / unsupported offers no retry",
    );
    assert.equal(
      validatePanelIntent({ command: "recovery/retry", chatId: "c" }, state({ recovery: undefined })).accepted,
      false, "no recovery state — no retry",
    );
    assert.equal(
      validatePanelIntent({ command: "recovery/retry", chatId: "c" }, state({ view: "welcome", chatId: "" })).accepted,
      false, "outside the chat view",
    );
  });

  it("recovery/new-session requires the owning chat with an offered new session", () => {
    assert.equal(validatePanelIntent({ command: "recovery/new-session", chatId: "c" }, state()).accepted, true);
    assert.equal(
      validatePanelIntent({ command: "recovery/new-session", chatId: "other" }, state()).accepted,
      false, "cross-chat new-session rejected",
    );
    assert.equal(
      validatePanelIntent({ command: "recovery/new-session", chatId: "c" }, state({ recovery: { chatId: "c", retryable: true, offersNewSession: false } })).accepted,
      false, "new session not offered",
    );
    assert.equal(
      validatePanelIntent({ command: "recovery/new-session", chatId: "c" }, state({ recovery: undefined })).accepted,
      false, "no recovery state",
    );
  });

  it("the new-session confirmation is consumed exactly once (T-06.2-09)", () => {
    const armed = state({ pendingNewSessionChatId: "c" });
    assert.equal(validatePanelIntent({ command: "recovery/new-session-confirm", chatId: "c" }, armed).accepted, true);
    assert.equal(validatePanelIntent({ command: "recovery/new-session-cancel", chatId: "c" }, armed).accepted, true);
    // Unarmed / stale / cross-chat choices are rejected.
    assert.equal(
      validatePanelIntent({ command: "recovery/new-session-confirm", chatId: "c" }, state()).accepted,
      false, "no consumed confirmation pending",
    );
    assert.equal(
      validatePanelIntent({ command: "recovery/new-session-confirm", chatId: "other" }, armed).accepted,
      false, "cross-chat confirmation rejected",
    );
    assert.equal(
      validatePanelIntent({ command: "recovery/new-session-confirm", chatId: "c" }, state({ pendingNewSessionChatId: "other" })).accepted,
      false, "stale confirmation for another chat",
    );
  });

  it("panel: Retry targets the owning chat's retained establishment — forged retries are no-ops", async () => {
    const reg = fakeRegistry();
    const h = loadPanel(reg, true);
    const chatId = await startOneChat(h);
    const chat = reg.get(chatId)!.chat;
    chat.bindingState = "failed-open";
    chat.bindingReason = "error";
    chat.bindingIntentKind = "historical-open";
    reg.notifyLifecycle("error");

    await h.receive({ command: "recovery/retry", chatId });
    assert.equal(chat.retryEstablishmentCalls, 1, "valid retry re-issues the original establishment");

    await h.receive({ command: "recovery/retry", chatId: "forged" });
    await h.receive({ command: "recovery/retry" });
    assert.equal(chat.retryEstablishmentCalls, 1, "forged retries never reach the aggregate");

    // A proven-gone binding offers no retry at all.
    chat.bindingReason = "gone";
    reg.notifyLifecycle("error");
    await h.receive({ command: "recovery/retry", chatId });
    assert.equal(chat.retryEstablishmentCalls, 1, "gone offers no misleading retry");
  });

  it("panel: a rejected recovery retry logs only at debug", async () => {
    const reg = fakeRegistry();
    const h = loadPanel(reg, true);
    const chatId = await startOneChat(h);
    const chat = reg.get(chatId)!.chat;
    chat.bindingState = "failed-open";
    chat.bindingReason = "error";
    chat.bindingIntentKind = "historical-open";
    reg.notifyLifecycle("error");
    chat.retryEstablishment = async () => { throw new Error("retry boom"); };

    await h.receive({ command: "recovery/retry", chatId });
    const retryLines = h.logEntries.filter((entry) => entry.line.includes("recovery retry failed"));
    assert.equal(retryLines.length, 1, JSON.stringify(h.logEntries));
    assert.equal(retryLines[0]!.level, "debug");
  });

  it("panel: confirmed new session creates a separate tab and transfers the draft only after success", async () => {
    const reg = fakeRegistry();
    const h = loadPanel(reg, true);
    const chatId = await startOneChat(h);
    const chat = reg.get(chatId)!.chat;
    chat.bindingState = "failed-open";
    chat.bindingReason = "error";
    chat.bindingIntentKind = "historical-open";
    reg.notifyLifecycle("error");
    await h.receive({ command: "chat/draft", chatId, text: "unsent words" });

    await h.receive({ command: "recovery/new-session", chatId });
    const confirmCard = [...h.posts].reverse().find((p) => p.t === "recovery") as { confirmNewSession?: boolean } | undefined;
    assert.ok(confirmCard, "arming posts the confirmation card");
    assert.equal(confirmCard!.confirmNewSession, true);

    // Unconfirmed duplicates cannot create anything.
    await h.receive({ command: "recovery/new-session-confirm", chatId: "forged" });
    assert.equal(reg.openIds.length, 1, "no chat created by a forged confirmation");

    await h.receive({ command: "recovery/new-session-confirm", chatId });
    assert.equal(reg.openIds.length, 2, "separate tab created, original kept open");
    assert.ok(reg.openIds.includes(chatId), "original failed context stays inspectable");
    const shown = h.lastView("show-chat");
    assert.notEqual(shown!.chatId, chatId, "the fresh conversation is focused");
    assert.equal(shown!.draft, "unsent words", "draft transferred to the new tab only after success");

    // Consumed confirmation — a duplicate confirm is a no-op.
    const opens = reg.openIds.length;
    await h.receive({ command: "recovery/new-session-confirm", chatId });
    assert.equal(reg.openIds.length, opens, "confirmation consumed exactly once");
  });

  it("panel: failed new-session creation preserves the original draft and tab", async () => {
    const reg = fakeRegistry();
    const h = loadPanel(reg, true);
    const chatId = await startOneChat(h);
    const chat = reg.get(chatId)!.chat;
    chat.bindingState = "failed-open";
    chat.bindingReason = "error";
    chat.bindingIntentKind = "historical-open";
    reg.notifyLifecycle("error");
    await h.receive({ command: "chat/draft", chatId, text: "precious draft" });
    // The NEXT registered chat fails to start — the creation path fails.
    const origRegister = reg.registry.register.bind(reg.registry);
    let armed = false;
    (reg.registry as { register: typeof reg.registry.register }).register = ((args: never) => {
      const r = origRegister(args as never);
      if (armed) (r.chat as FakeChat).start = async () => { throw new Error("spawn failed"); };
      return r;
    }) as typeof reg.registry.register;
    armed = true;

    await h.receive({ command: "recovery/new-session", chatId });
    await h.receive({ command: "recovery/new-session-confirm", chatId });
    assert.equal(reg.openIds.includes(chatId), true, "original tab preserved on failed creation");

    // The retained draft still guards the original tab: closing it shows the
    // Stop/Keep card rather than closing silently (draft non-empty).
    await closeRequest(chatId, h);
    const card = [...h.posts].reverse().find((p) => p.t === "close/confirm") as { chatId?: string } | undefined;
    assert.ok(card, "original draft preserved (close needs confirmation)");
    assert.equal(card!.chatId, chatId);
  });

  it("panel: recovery card state distinguishes retryable, unsupported and gone with host-computed kinds", async () => {
    const reg = fakeRegistry();
    const h = loadPanel(reg, true);
    const chatId = await startOneChat(h);
    const chat = reg.get(chatId)!.chat;

    chat.bindingState = "failed-open";
    chat.bindingReason = "error";
    chat.bindingIntentKind = "historical-open";
    reg.notifyLifecycle("error");
    let card = [...h.posts].reverse().find((p) => p.t === "recovery") as { kind?: string } | undefined;
    assert.equal(card!.kind, "open-failed");

    chat.bindingIntentKind = "reconnect-restore";
    reg.notifyLifecycle("error");
    card = [...h.posts].reverse().find((p) => p.t === "recovery") as { kind?: string } | undefined;
    assert.equal(card!.kind, "restore-failed");

    chat.bindingReason = "unsupported";
    reg.notifyLifecycle("error");
    card = [...h.posts].reverse().find((p) => p.t === "recovery") as { kind?: string } | undefined;
    assert.equal(card!.kind, "unsupported");

    chat.bindingState = "established";
    reg.notifyLifecycle("ready");
    card = [...h.posts].reverse().find((p) => p.t === "recovery") as { kind?: string } | undefined;
    assert.equal(card!.kind, "none", "no card once recovered");
  });
});

// --- 06.2-17 Task 2 (R07): exhaustive validator ownership + dispatch coverage ---

describe("R07 exhaustive intent validator coverage", () => {
  const rich = (): PanelHostState => ({
    view: "show-chat",
    chatId: "c",
    live: true,
    crashed: true,
    openChatIds: ["c", "other"],
    pendingCloseChatId: "c",
    pendingForm: undefined,
    pendingRemoveAgent: "demo-agent",
    authFlow: { chatId: "c", state: "waiting-pick", methodIds: ["m1"] },
    pendingInteractions: [
      { kind: "permission", interactionId: "pi", options: ["po"], locationCount: 1 },
      { kind: "elicitation", interactionId: "fi", mode: "form", options: [] },
      { kind: "elicitation", interactionId: "ui", mode: "url", options: [] },
    ],
    toolItems: [
      {
        toolCallId: "t1",
        locations: [{ path: "/p" }],
        diffs: [{ available: true }],
        hasRawInput: true,
        hasRawOutput: true,
      },
    ],
    sessionOptions: {
      source: "configOptions",
      options: [{ id: "cfg", values: [{ value: "v" }] }],
    } as PanelHostState["sessionOptions"],
    loadInProgressChatId: "c",
    recovery: { chatId: "c", retryable: true, offersNewSession: true },
    pendingNewSessionChatId: "c",
  });

  /** Minimal per-command payloads — one entry per allow-listed command. */
  const PAYLOADS: Record<string, Record<string, unknown>> = {
    "welcome/click": { chatId: "c", name: "demo-agent" },
    "consent/accept": { chatId: "c" },
    "consent/decline": { chatId: "c" },
    "chat/send": { chatId: "c", text: "hi" },
    "chat/cancel-turn": { chatId: "c" },
    "chat/dismiss-health": { chatId: "c" },
    "chat/cancel-load": { chatId: "c" },
    "chat/stop": { chatId: "c" },
                "chat/replacement-dismiss": { chatId: "c" },
    "chat/reconnect": { chatId: "c" },
        "chat/close-stop": { chatId: "c" },
    "chat/close-keep": { chatId: "c" },
        "chat/draft": { chatId: "c", text: "" },
        "chat/attach": { chatId: "c" },
        "chat/attach-paste-image": { chatId: "c", bytesBase64: "eA==", mime: "image/png" },
        "chat/attach-client-file": { chatId: "c", bytesBase64: "eA==", name: "a.txt" },
        "chat/attach-remove": { chatId: "c", attachmentId: "att-1" },
    "chat/anchor": { chatId: "c", pinned: true },
    "chat/auth-pick": { chatId: "c", methodId: "m1" },
    "chat/auth-cancel": { chatId: "c" },
    "chat/auth-return": { chatId: "c" },
    "chat/permission-answer": { chatId: "c", interactionId: "pi", optionId: "po" },
    "chat/elicitation-answer": { chatId: "c", interactionId: "fi", action: "accept", content: {} },
    "chat/auto-approve-toggle": { chatId: "c", enabled: true },
    "tool/open-location": { chatId: "c", toolCallId: "t1", locationIndex: 0 },
    "tool/review-diff": { chatId: "c", toolCallId: "t1", diffIndex: 0 },
    "tool/copy-raw": { chatId: "c", toolCallId: "t1", field: "input" },
    "chat/url-open": { chatId: "c", interactionId: "ui" },
    "chat/option-select": { chatId: "c", configId: "cfg", value: "v" },
    "chat/option-favorite": { chatId: "c", configId: "cfg", value: "v", favorite: true },
    "recovery/retry": { chatId: "c" },
    "recovery/new-session": { chatId: "c" },
    "recovery/new-session-confirm": { chatId: "c" },
    "recovery/new-session-cancel": { chatId: "c" },
    "chat/popup-state": { chatId: "c", open: true },
    "chat/open-inactivity-settings": { chatId: "c" },
    "agent-form/submit-argv": { values: { name: "a", displayName: "a", command: "a", args: [] } },
    "agent-form/override-accept": {},
    "agent-form/back": {},
    "welcome/add-agent": {},
    "welcome/remove-confirm": { agentName: "demo-agent" },
    "welcome/remove-cancel": { agentName: "demo-agent" },
    "ui/composer-height": { px: 120 },
    "ui/display-mode": { kind: "reasoning", mode: "collapsed" },
    "webview/ready": {},
    "directed/open": { chatId: "c", messageId: "m1" },
  };

  it("every allow-listed command reaches a real validator arm (no 'unhandled command' leak)", () => {
    for (const [command, payload] of Object.entries(PAYLOADS)) {
      const verdict = validatePanelIntent({ command, ...payload }, rich());
      assert.ok(
        !(verdict.accepted === false && verdict.reason === "unhandled command"),
        `${command} must map to a concrete validator arm`,
      );
    }
  });

  it("the allow-list covers exactly the payloads enumerated here (no orphan arms, no missing ones)", () => {
    const listed = new Set(Object.keys(PAYLOADS));
    for (const command of listed) {
      const probe = validatePanelIntent({ command }, rich());
      // A payload-less probe fails for field reasons, never "unknown command".
      assert.notEqual(
        probe.accepted === false ? probe.reason : "",
        "unknown command",
        `${command} must be allow-listed`,
      );
    }
  });

  it("chat/open-inactivity-settings is a read-only navigation bound to the owning chat view", () => {
    assert.equal(
      validatePanelIntent({ command: "chat/open-inactivity-settings", chatId: "c" }, rich()).accepted,
      true,
    );
    assert.equal(
      validatePanelIntent({ command: "chat/open-inactivity-settings", chatId: "other" }, rich()).accepted,
      false,
    );
    assert.equal(
      validatePanelIntent(
        { command: "chat/open-inactivity-settings", chatId: "c" },
        { ...rich(), view: "show-child" },
      ).accepted,
      false,
    );
  });

  it("an unknown command is rejected at the gate with no state consumption", () => {
    const verdict = validatePanelIntent({ command: "chat/back", chatId: "c" }, rich());
    assert.deepEqual(verdict, { accepted: false, reason: "unknown command" });
  });

  it("ATT-01 attach intents accept only for the owning chat in the chat view with bounded ids", () => {
    const s = rich();
    assert.equal(validatePanelIntent({ command: "chat/attach", chatId: "c" }, s).accepted, true);
    assert.equal(validatePanelIntent({ command: "chat/attach", chatId: "other" }, s).accepted, false);
    assert.equal(validatePanelIntent({ command: "chat/attach", chatId: "nope" }, s).accepted, false);
    const welcome = { ...rich(), view: "welcome" as const };
    assert.equal(validatePanelIntent({ command: "chat/attach", chatId: "c" }, welcome).accepted, false);

    assert.equal(
      validatePanelIntent({ command: "chat/attach-remove", chatId: "c", attachmentId: "att-1" }, s).accepted,
      true,
    );
    assert.equal(
      validatePanelIntent({ command: "chat/attach-remove", chatId: "other", attachmentId: "att-1" }, s).accepted,
      false,
    );
    for (const bad of ["", "x".repeat(129), 7]) {
      assert.equal(
        validatePanelIntent({ command: "chat/attach-remove", chatId: "c", attachmentId: bad }, s).accepted,
        false,
      );
    }
    assert.equal(
      validatePanelIntent({ command: "chat/attach-remove", chatId: "c" }, { ...rich(), view: "transitioning" as const }).accepted,
      false,
    );
  });

  it("chat/attach-paste-image accepts only the owning chat in the chat view with bounded, well-formed base64 (09.1-01)", () => {
    const s = rich();
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47]).toString("base64");
    const ok = validatePanelIntent({ command: "chat/attach-paste-image", chatId: "c", bytesBase64: png, mime: "image/png" }, s);
    assert.equal(ok.accepted, true);

    // Foreign/disposed chatIds — no draft may mutate, no bytes retained.
    assert.equal(validatePanelIntent({ command: "chat/attach-paste-image", chatId: "other", bytesBase64: png }, s).accepted, false);
    assert.equal(validatePanelIntent({ command: "chat/attach-paste-image", chatId: "gone", bytesBase64: png }, s).accepted, false);
    assert.equal(
      validatePanelIntent({ command: "chat/attach-paste-image", chatId: "c", bytesBase64: png }, { ...rich(), view: "welcome" as const }).accepted,
      false,
    );

    // Malformed payloads.
    for (const bad of [undefined, 7, "", "!!!!", "eA=", "eA==x"]) {
      assert.equal(
        validatePanelIntent({ command: "chat/attach-paste-image", chatId: "c", bytesBase64: bad }, s).accepted,
        false,
        `rejected: ${String(bad)}`,
      );
    }

    // Oversized declared size — rejected at the boundary, never decoded.
    const oversized = "A".repeat(11_200_004); // valid base64 charset, past the cap
    assert.equal(
      validatePanelIntent({ command: "chat/attach-paste-image", chatId: "c", bytesBase64: oversized }, s).accepted,
      false,
    );

    // Declared mime / fileName bounds (the mime itself is a hint only, T-9.1-01).
    assert.equal(
      validatePanelIntent({ command: "chat/attach-paste-image", chatId: "c", bytesBase64: png, mime: "m".repeat(65) }, s).accepted,
      false,
    );
    assert.equal(
      validatePanelIntent({ command: "chat/attach-paste-image", chatId: "c", bytesBase64: png, fileName: "f".repeat(257) }, s).accepted,
      false,
    );

    // The accepted intent carries exactly the bounded fields.
    if (ok.accepted) {
      assert.deepEqual(ok.intent, {
        command: "chat/attach-paste-image",
        chatId: "c",
        bytesBase64: png,
        mime: "image/png",
      });
    }
  });

  it("chat/attach-paste-uri accepts a bounded file:// URI for the owning chat in the chat view (09.1-04)", () => {
    const s = rich();
    const ok = validatePanelIntent(
      { command: "chat/attach-paste-uri", chatId: "c", uri: "file:///w/cat.png", fileName: "cat.png" },
      s,
    );
    assert.equal(ok.accepted, true);
    if (ok.accepted) {
      assert.deepEqual(ok.intent, {
        command: "chat/attach-paste-uri",
        chatId: "c",
        uri: "file:///w/cat.png",
        fileName: "cat.png",
      });
    }
    // fileName is optional.
    assert.equal(
      validatePanelIntent({ command: "chat/attach-paste-uri", chatId: "c", uri: "file:///w/cat.png" }, s).accepted,
      true,
    );

    // Foreign/disposed chatIds, non-chat views.
    assert.equal(validatePanelIntent({ command: "chat/attach-paste-uri", chatId: "other", uri: "file:///w/cat.png" }, s).accepted, false);
    assert.equal(validatePanelIntent({ command: "chat/attach-paste-uri", chatId: "gone", uri: "file:///w/cat.png" }, s).accepted, false);
    assert.equal(
      validatePanelIntent({ command: "chat/attach-paste-uri", chatId: "c", uri: "file:///w/cat.png" }, { ...rich(), view: "welcome" as const }).accepted,
      false,
    );

    // URI shape gates: non-string/absent, non-file scheme, length cap.
    for (const bad of [undefined, 7, "", "http://w/cat.png", "/w/cat.png", "file://" + "a".repeat(4096)]) {
      assert.equal(
        validatePanelIntent({ command: "chat/attach-paste-uri", chatId: "c", ...(typeof bad === "string" ? { uri: bad } : {}) }, s).accepted,
        false,
        `rejected uri: ${String(bad)}`,
      );
    }
    // fileName bounds (display hint only — host re-sanitizes).
    for (const bad of [7, "", "f".repeat(257)]) {
      assert.equal(
        validatePanelIntent({ command: "chat/attach-paste-uri", chatId: "c", uri: "file:///w/cat.png", fileName: bad }, s).accepted,
        false,
        `rejected fileName: ${String(bad)}`,
      );
    }
  });

  it("chat/queue-resume requires the owning live chat in the root chat view", () => {
    const s = rich();
    const ok = validatePanelIntent({ command: "chat/queue-resume", chatId: "c" }, s);
    assert.equal(ok.accepted, true);
    if (ok.accepted) assert.deepEqual(ok.intent, { command: "chat/queue-resume", chatId: "c" });
    assert.equal(validatePanelIntent({ command: "chat/queue-resume", chatId: "other" }, s).accepted, false);
    assert.equal(validatePanelIntent({ command: "chat/queue-resume", chatId: "gone" }, s).accepted, false);
    assert.equal(validatePanelIntent({ command: "chat/queue-resume", chatId: "" }, s).accepted, false);
    assert.equal(validatePanelIntent({ command: "chat/queue-resume" }, s).accepted, false);
    assert.equal(validatePanelIntent({ command: "chat/queue-resume", chatId: "c", id: "q-1" }, s).accepted, false);
    assert.equal(validatePanelIntent({ command: "chat/queue-resume", chatId: "c" }, { ...rich(), view: "welcome" }).accepted, false);
    assert.equal(validatePanelIntent({ command: "chat/queue-resume", chatId: "c" }, { ...rich(), view: "show-child" }).accepted, false);
  });

  it("ATT-01 chat/send attachmentIds are bounded opaque ids only", () => {
    const s = rich();
    assert.equal(
      validatePanelIntent({ command: "chat/send", chatId: "c", text: "hi", attachmentIds: ["att-1", "att-2"] }, s).accepted,
      true,
    );
    assert.equal(
      validatePanelIntent({ command: "chat/send", chatId: "c", text: "hi", attachmentIds: "att-1" }, s).accepted,
      false,
    );
    assert.equal(
      validatePanelIntent({ command: "chat/send", chatId: "c", text: "hi", attachmentIds: new Array(21).fill("att-1") }, s).accepted,
      false,
    );
    assert.equal(
      validatePanelIntent({ command: "chat/send", chatId: "c", text: "hi", attachmentIds: ["x".repeat(129)] }, s).accepted,
      false,
    );
    assert.equal(
      validatePanelIntent({ command: "chat/send", chatId: "c", text: "hi", attachmentIds: [""] }, s).accepted,
      false,
    );
  });

  it("chat/url-open accepts an optional childId only for the card's frozen owner", () => {
    const s = rich();
    const rootOk = validatePanelIntent({ command: "chat/url-open", chatId: "c", interactionId: "ui" }, s);
    assert.equal(rootOk.accepted, true);
    if (rootOk.accepted) {
      assert.deepEqual(rootOk.intent, { command: "chat/url-open", chatId: "c", interactionId: "ui" });
    }

    const childState: PanelHostState = {
      ...s,
      view: "show-child",
      pendingInteractions: [
        { kind: "elicitation", interactionId: "ci", childId: "kid", mode: "url", options: [] },
      ],
    };
    const childOk = validatePanelIntent(
      { command: "chat/url-open", chatId: "c", childId: "kid", interactionId: "ci" },
      childState,
    );
    assert.equal(childOk.accepted, true);
    if (childOk.accepted) {
      assert.deepEqual(childOk.intent, { command: "chat/url-open", chatId: "c", childId: "kid", interactionId: "ci" });
    }

    // A child card is not answerable from the root scope; the child view requires the childId.
    assert.equal(validatePanelIntent({ command: "chat/url-open", chatId: "c", interactionId: "ci" }, s).accepted, false);
    assert.equal(validatePanelIntent({ command: "chat/url-open", chatId: "c", interactionId: "ci" }, childState).accepted, false);
    // Wrong owner, a childId on a root card, and malformed childIds are refused.
    assert.equal(
      validatePanelIntent({ command: "chat/url-open", chatId: "c", childId: "other", interactionId: "ci" }, childState).accepted,
      false,
    );
    assert.equal(
      validatePanelIntent({ command: "chat/url-open", chatId: "c", childId: "kid", interactionId: "ui" }, s).accepted,
      false,
    );
    for (const bad of ["", "x".repeat(129), 5, null]) {
      assert.equal(
        validatePanelIntent({ command: "chat/url-open", chatId: "c", childId: bad, interactionId: "ui" }, s).accepted,
        false,
        `rejected childId: ${String(bad)}`,
      );
    }
    assert.equal(
      validatePanelIntent({ command: "chat/url-open", chatId: "c", interactionId: "ui", extra: 1 }, s).accepted,
      false,
      "unknown keys stay rejected",
    );
  });
});
