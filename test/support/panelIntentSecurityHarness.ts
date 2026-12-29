// Shared compiled-panel loader and fakes for the panel-intent security suites.
import { MAX_TOOL_CALL_ID_LENGTH } from "../../src/domain/acpProjection.js";
import { completeChat } from "./fakeChat.js";
import assert from "node:assert/strict";
import { panelHostState } from "./panelHostState.js";
import { hostDepsStub } from "./panelStubs.js";
import { deferred } from "./deferred.js";
import { flushTwice } from "./panelHostHarness.js";
import type { ChatAggregate, ChatAggregateArgs, ChatViewState } from "../../src/chat/chatTypes.js";
import { fixturePanelService } from "./chatServiceFixture.js";
import { createRecordingLog, type RecordedLogLine } from "./recordingLog.js";
import type { ChatRegistry, ChatRegistryChange } from "../../src/chat/chatRegistry.js";
import type { CatalogEntry } from "../../src/discovery/catalog.js";
import type { ConsentStore } from "../../src/discovery/consent.js";
import type { WorkingDirResult } from "../../src/util/workingDir.js";
import type { RemovalHandle } from "../../src/vscode/agentManagementController.js";
import { validatePanelIntent, type PanelHostState } from "../../src/wire/intentValidator.js";
import type { ToolItemGate } from "../../src/wire/protocol.js";
import { createVscodeApi, withCompiledPanelModule } from "./vscodeStub.js";
import { PANEL_LOG_PREFIX } from "../../src/vscode/panelLog.js";
import { PROMPT_TOO_LONG_REASON } from "../../src/wire/intentRules/chat.js";

// --- self-contained fakes ----------------------------------------------------

export type FakeChat = ChatAggregate & {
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

export function fakeChat(): FakeChat {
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
      return false;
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
    state: (): ChatViewState => ({ background: [],
      lifecycle: { phase: chat.lifecyclePhase as ChatViewState["lifecycle"]["phase"] },
      turn: { phase: chat.turnPhase } as ChatViewState["turn"],
      binding: {
        state: chat.bindingState,
        ...(chat.bindingSessionId !== undefined ? { sessionId: chat.bindingSessionId } : {}),
        ...(chat.bindingReason !== undefined ? { reason: chat.bindingReason } : {}),
        intent: { kind: chat.bindingIntentKind },
      } as ChatViewState["binding"],
      sendNowOffered: false,
      sendNowDefault: false,
      turnIdentity: { status: "absent" },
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
    promptCapabilities: () => null,
    sessionTitle: () => undefined,
    // 08-02: the restart controller's read-only identity observation.
    connectionIdentity: () => ({ chatId: "fake", generation: 1 }),
  };
  return completeChat(chat);
}

export const ENTRY: CatalogEntry = {
  name: "demo-agent",
  agentDefinition: { command: "demo-agent", args: [] },
};

export function fakeRegistry() {
  const entries = new Map<
    string,
    { chatId: string; agentName: string; cwd: string; chat: FakeChat }
  >();
  let current: FakeChat | undefined;
  let focusedId: string | undefined;
  let startCalls = 0;
  let chatSeq = 0;
  let nextStartError: string | undefined;
  let lastStateChange:
    | ((s: { lifecycle: { phase: string }; turn: { phase: string } }) => void)
    | undefined;
  const listeners = new Set<(change: ChatRegistryChange) => void>();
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
      if (nextStartError !== undefined) {
        const message = nextStartError;
        nextStartError = undefined;
        current.start = async () => { throw new Error(message); };
      }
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
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    findBySession: () => undefined,
    reserveBySession: () => Promise.reject(new Error("not used")),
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
    /** The next registered chat's start throws this message. */
    failNextStart(message: string) {
      nextStartError = message;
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

export type PanelHarness = {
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
export const settle = flushTwice;
export const activate = async (chatId: string, h: PanelHarness): Promise<void> => {
  h.panel.activateChat(chatId, "panel");
  await settle();
};
export const closeRequest = async (chatId: string, h: PanelHarness): Promise<void> => {
  h.panel.overviewActions.closeRequest(chatId);
  await settle();
};
export const renameConversation = async (chatId: string, title: string, h: PanelHarness): Promise<void> => {
  h.panel.overviewActions.rename(chatId, title);
  await settle();
};

export function loadPanel(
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
  const cwdDone = deferred<void>();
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
    visible: extraDeps.panelVisible?.() ?? true,
    onDidDispose: () => ({ dispose: () => undefined }),
    onDidChangeVisibility: () => ({ dispose: () => undefined }),
  };
  const providers = new Map<string, { resolveWebviewView(v: unknown): void }>();
  const vscodeApi = createVscodeApi({
    Uri: { joinPath: () => ({ toString: () => "" }) },
    window: {
      registerWebviewViewProvider: (
        id: string,
        provider: { resolveWebviewView(v: unknown): void },
      ) => {
        providers.set(id, provider);
        return { dispose: () => undefined };
      },
    },
  });
  const context = {
    subscriptions: [] as unknown[],
    extensionUri: {},
    workspaceState: new Map(),
  };
  const consentStore = {
    has: () => consentGranted,
    grant: (name: string) => {
      grants.push({ name });
      consentGranted = true;
    },
    revoke: () => {},
    flush: () => Promise.resolve(),
  } as ConsentStore;
  const handle = withCompiledPanelModule<PanelHandleForTest>({ api: vscodeApi }, (panelModule) =>
    panelModule.createPanel(context, {
      registry: registry.registry,
      ...fixturePanelService({
        registry: registry.registry,
        catalog: extraDeps.catalog ?? (() => [ENTRY]),
        consent: consentStore,
        resolveCwd: async () => {
          while (held) await cwdDone.promise;
          return { dir: "/w" } as WorkingDirResult;
        },
        createHostDeps: () => hostDepsStub(),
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
      confirm: { confirm: async () => false },
      log: recording.log,
    }) as PanelHandleForTest,
  );
  const provider = providers.get("schaltpult.chat.view");
  assert.ok(provider, "panel must register its webview view provider");
  provider.resolveWebviewView(view);

  const wrappedReceive: Receive = async (msg) => {
    receive(msg);
    await flushTwice();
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
        cwdDone.resolve();
        await flushTwice();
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
export async function startOneChat(h: PanelHarness): Promise<string> {
  await h.receive({ command: "welcome/click", name: "demo-agent" });
  const shown = h.lastView("show-chat");
  assert.ok(shown, "positive control: a chat must have started and be shown");
  assert.equal(typeof shown.chatId, "string");
  return shown.chatId as string;
}

/** Starts a chat, then shows the welcome view via the palette command (the
 * removed chat/back affordance is replaced by the tab strip, D-03). */
export async function startChatAndShowWelcome(
  h: PanelHarness,
): Promise<{ liveId: string; live: FakeChat }> {
  const liveId = await startOneChat(h);
  const live = h.registry.current!;
  h.panel.commands.connectToAgent();
  return { liveId, live };
}
export const startChatAndGoBack = startChatAndShowWelcome;
