// Shared host-trace harness (04-01 Task 1): the compiled panel controller driven
// through a vscode stub (Module._load), wired to the REAL chat registry, REAL
// chat aggregates, and per-chat mock ACP agents — posts recorded host-side.
// This is the D-11 fixture substrate: every race is a deterministic trace.
//
// The pieces live in test/support/panelHost/: types, stub surfaces/API, the
// aggregate-deps factory and the flow helpers. This module owns the harness
// assembly and keeps the public surface the 80+ panel suites import.

import { createChatRegistry, type ChatRegistry } from "../../src/chat/chatRegistry.js";
import type { PanelHandle } from "../../src/vscode/panelTypes.js";
import type { MockAgent, MockAgentOverrides } from "../mocks/agent.js";
import type { CatalogEntry } from "../../src/discovery/catalog.js";
import type { PermissionRuleDraft } from "../../src/chat/permissionRules.js";
import type { ConsentStore } from "../../src/discovery/consent.js";
import { createRecordingLog } from "./recordingLog.js";
import type { Log, LogLevel } from "../../src/util/log.js";
import { fixturePanelService } from "./chatServiceFixture.js";
import { loadPanelWithFreshModules } from "./panelRendererHarness.js";
import { trackHost } from "./panelHostLifecycle.js";
import type { HostHarness, LoadHostPanelOptions, SpawnedTools, StubSurface } from "./panelHost/types.js";
import { createHostDepsFactory } from "./panelHost/deps.js";
import { createPanelVscodeApi, createStubMemento, createSurface, StubTabInputWebview, type PanelSerializer, type SurfaceHost } from "./panelHost/stubs.js";

export type { HostHarness, LoadHostPanelOptions, SpawnedTools, StubSurface, StubMemento } from "./panelHost/types.js";
export type { PostedMessage } from "./panelHost/flows.js";
export { createStubMemento } from "./panelHost/stubs.js";
export * from "./panelHost/flows.js";

/** A consent store that denies every launch, with optional overrides. */
export function denyConsent(overrides: Partial<ConsentStore> = {}): ConsentStore {
  return {
    has: () => false,
    grant: () => {},
    revoke: () => {},
    flush: () => Promise.resolve(),
    ...overrides,
  };
}

const ENTRY = {
  name: "demo-agent",
  agentDefinition: { command: "mock" },
} satisfies CatalogEntry;

/** Dispose every chat the harness's registry still holds, then release the
 *  host subscriptions (finally cleanup; idempotent). */
export async function disposeHost(h: HostHarness): Promise<void> {
  try {
    await Promise.all(h.registry.all().map((entry) => entry.chat.dispose()));
  } finally {
    h.dispose();
  }
}

/** Legacy name for {@link disposeHost}; existing suites still call it. */
export const disposeAll = disposeHost;

export function loadHostPanel(
  agentOverrides: (
    getMock: () => MockAgent,
  ) => MockAgentOverrides = () => ({}),
  wrapRegistry?: (real: ChatRegistry) => ChatRegistry,
  opts?: LoadHostPanelOptions,
): HostHarness {
  const posts: Record<string, unknown>[] = [];
  let postObserver: (message: Record<string, unknown>) => void = () => {};
  const logs: string[] = [];
  const recording = createRecordingLog();
  const recordAt = (level: LogLevel) => (line: string): void => {
    recording.log[level](line);
    logs.push(line);
  };
  const log: Log = {
    error: recordAt("error"),
    warn: recordAt("warn"),
    info: recordAt("info"),
    debug: recordAt("debug"),
  };
  const spawned: SpawnedTools[] = [];
  const quickPicks: unknown[][] = [];
  const infoMessages: { message: string; items: unknown[] }[] = [];
  const turnKeys: boolean[] = [];
  const popupKeys: boolean[] = [];
  const focusKeys: boolean[] = [];
  const uriParseCalls: string[] = [];
  // Harness-level Uri.parse approximation: scheme from the "://" split.
  let uriParseImpl: (input: string) => { scheme: string; toString(): string } = (input) => ({
    scheme: input.includes("://") ? input.slice(0, input.indexOf("://")) : "",
    toString: () => input,
  });
  const statCalls: string[] = [];
  const readFileCalls: string[] = [];
  let nextStat: { size: number } | Error = { size: 0 };
  let nextReadFile: Uint8Array | Error = new Uint8Array(0);
  // toolsFor keys spawns by chatId, never by array position: closes,
  // reconnects and cross-file registry order all shift an index mapping.
  // Binding is lazy: createHostDeps runs INSIDE realRegistry.register (the
  // aggregate's host deps are created during registration), so the factory
  // cannot see its chatId yet — register binds the just-created factory slot
  // to the resulting chatId after it returns, and the first spawn fills it.
  const chatSlots = new Map<string, { tools?: SpawnedTools }>();
  const unboundSlots: { tools?: SpawnedTools }[] = [];
  const realRegistry = wrapRegistry
    ? wrapRegistry(createChatRegistry())
    : createChatRegistry();
  const registry: ChatRegistry = {
    ...realRegistry,
    register: (args) => {
      const result = realRegistry.register(args);
      while (unboundSlots.length > 0) chatSlots.set(result.chatId, unboundSlots.shift()!);
      return result;
    },
  };

  const workspaceState = opts?.workspaceState ?? createStubMemento();
  const commandCalls: { command: string; args: unknown[] }[] = [];
  const contextKeys: { key: string; value: unknown }[] = [];
  const tabs: StubSurface[] = [];
  const tabRequests: HostHarness["tabRequests"] = [];
  const editorTabs: { input: unknown }[] = [];
  const closedTabs: unknown[] = [];
  let tabCreationError: Error | undefined;
  let serializer: PanelSerializer | undefined;
  let receive: (raw: unknown) => void = () => {};
  const subscriptions: { dispose(): unknown }[] = [];
  const providers = new Map<string, { resolveWebviewView(v: unknown, context?: { state?: unknown }): void }>();

  const surfaceHost: SurfaceHost = {
    posts,
    observePost: (message) => postObserver(message),
    onReceive: (callback) => { receive = callback; },
  };
  const sidebarSurface = createSurface("sidebar", surfaceHost);
  const webview = sidebarSurface.api.webview as { html: string };
  const vscodeApi = createPanelVscodeApi({
    opts,
    posts,
    observePost: surfaceHost.observePost,
    onReceive: surfaceHost.onReceive,
    providers,
    tabs,
    editorTabs,
    closedTabs,
    tabRequests,
    commandCalls,
    contextKeys,
    infoMessages,
    quickPicks,
    uriParseCalls,
    getUriParseImpl: () => uriParseImpl,
    statCalls,
    readFileCalls,
    getNextStat: () => nextStat,
    getNextReadFile: () => nextReadFile,
    getTabCreationError: () => tabCreationError,
    setTabCreationError: (error) => { tabCreationError = error; },
    getSerializer: () => serializer,
    setSerializer: (next) => { serializer = next; },
  });
  const hostDepsFactory = createHostDepsFactory({
    opts,
    agentOverrides,
    unboundSlots,
    spawned,
    log,
  });
  let pickFolder: ((dir: string | undefined) => Promise<string | undefined>) | undefined =
    opts?.pickFolder;
  if (pickFolder === undefined) {
    pickFolder = () => Promise.resolve(undefined);
  }
  const ports = {
    registry,
    catalog: () => opts?.catalog ?? [ENTRY],
    consent: opts?.consent ?? { has: () => true, grant: () => {}, revoke: () => {}, flush: () => Promise.resolve() },
    resolveCwd: async () => ({ dir: "/w" }),
    pickFolder,
    history: opts?.history,
    createHostDeps: () => hostDepsFactory(),
    log,
  };
  const service = opts?.service ?? fixturePanelService(ports);
  // Mirror extension.ts: the application owns the project-facts registry subscription.
  subscriptions.push({ dispose: () => service.facts.dispose() });

  const panelHandle = loadPanelWithFreshModules<PanelHandle>({ api: vscodeApi }, (panelModule) =>
    panelModule.createPanel(
    {
        subscriptions,
        extensionUri: {},
        workspaceState,
      },
      {
        registry,
        defaultChatLocation: opts?.defaultChatLocation,
        ...service,
        catalog: () => ports.catalog(),
        consent: ports.consent,
        pickFolder: ports.pickFolder,
        openExternal: typeof opts?.openExternal === "object" ? undefined : opts?.openExternal ?? (async () => true),
        openLocation: opts?.openLocation,
        openDiff: opts?.openDiff,
        copyText: opts?.copyText,
        openInactivitySettings: opts?.openInactivitySettings,
        cachedOptions: opts?.cachedOptions,
        cachedCommands: opts?.cachedCommands,
        modelFavorites: opts?.modelFavorites,
        savePermissionRule: (draft: PermissionRuleDraft) => opts!.permissionRules!.rules.add("workspace", draft),
        setTurnInProgress: (on: boolean) => {
          turnKeys.push(on);
        },
        setPopupOpen: (on: boolean) => {
          popupKeys.push(on);
        },
        setChatFocused: (on: boolean) => {
          focusKeys.push(on);
        },
        confirm: opts?.confirm ?? { confirm: async () => false },
        showAttentionNotification: opts?.showInformationMessage,
        chatRecreatable: opts?.chatRecreatable,
        ...(opts?.auth !== undefined ? { auth: opts.auth } : {}),
        ...(opts?.nativeMessages !== undefined ? { nativeMessages: opts.nativeMessages } : {}),
        ...(opts?.showLog !== undefined ? { showLog: opts.showLog } : {}),
        ...(opts?.displayDefaults !== undefined ? { displayDefaults: opts.displayDefaults } : {}),
        ...(opts?.persistDisplayMode !== undefined ? { persistDisplayMode: opts.persistDisplayMode } : {}),
        ...(opts?.telemetry !== undefined ? { telemetry: opts.telemetry } : {}),
        ...(opts?.editMessage !== undefined ? { editMessage: opts.editMessage } : {}),
        ...(opts?.removeAgent !== undefined ? { removeAgent: opts.removeAgent } : {}),
        log,
      },
    ),
  );
  if (panelHandle === undefined) throw new Error("createPanel did not return a panel handle");
  const createdPanel = panelHandle;
  const provider = providers.get("schaltpult.chat.view")!;
  const viewStub = sidebarSurface.api;
  provider.resolveWebviewView(viewStub, { state: {} });

  const flush = () => new Promise((r) => setTimeout(r, 0));

  const harness: HostHarness = {
    posts,
    sidebar: sidebarSurface.stub,
    tabs,
    tab: () => [...tabs].reverse().find((t) => !t.disposed),
    workspaceState,
    commandCalls,
    contextKeys,
    tabRequests,
    addUnrestoredTab: (viewType) => {
      const tab = { input: new StubTabInputWebview(viewType) };
      editorTabs.push(tab);
      return tab;
    },
    closedTabs,
    failNextTab: (error) => { tabCreationError = error ?? new Error("createWebviewPanel failed"); },
    restoreTab: async (state) => {
      if (serializer === undefined) throw new Error("no webview panel serializer registered");
      const { api, stub } = createSurface("editor", surfaceHost);
      stub.title = "restored";
      tabs.push(stub);
      await serializer.deserializeWebviewPanel(api, state);
      return stub;
    },
    service,
    onPost: (callback) => { postObserver = callback; },
    registry,
    overrideChat: (chatId, patch) => {
      const entry = registry.get(chatId);
      if (entry === undefined) throw new Error(`no chat registered for ${chatId}`);
      Object.assign(entry.chat, patch);
    },
    /** 06.3-08: the panel handle (commands + overviewActions). */
    panel: createdPanel,
    /** 06.2-17 (R01): the last HTML shell assigned by the host controller. */
    html: () => webview.html,
    receive: async (msg) => {
      receive(msg);
      await flush();
      await flush();
    },
    toolsFor: (chatId) => {
      const tools = chatSlots.get(chatId)?.tools;
      if (!tools) throw new Error(`no spawned tools for ${chatId}`);
      return tools;
    },
    rpcCount: () =>
      spawned.reduce(
        (n, t) =>
          n +
          t.mock.received.initialize.length +
          t.mock.received.sessionNew.length +
          t.mock.received.prompt.length,
        0,
      ),
    // AO-09 (06.3-05): the real API fires onDidChangeVisibility on BOTH
    // transitions — the host visibility hint depends on the hide event.
    setViewVisible: (visible: boolean) => sidebarSurface.stub.setVisible(visible),
    disposeView: () => sidebarSurface.stub.dispose(),
    dispose: () => {
      for (const subscription of subscriptions.splice(0)) subscription.dispose();
    },
    reResolve: (state?: unknown) => {
      // VS Code resolves a view only when it is being shown again.
      sidebarSurface.stub.visible = true;
      provider.resolveWebviewView(viewStub, { state: state ?? {} });
    },
    quickPicks,
    infoMessages,
    turnKeys,
    popupKeys,
    focusKeys,
    uriParse: {
      calls: uriParseCalls,
      setImpl: (fn) => { uriParseImpl = fn; },
    },
    workspaceFs: {
      statCalls,
      readFileCalls,
      setStat: (next) => { nextStat = next; },
      setReadFile: (next) => { nextReadFile = next; },
    },
    log: logs,
    logEntries: recording.entries,
  };
  if (opts?.manualTeardown !== true) {
    let cleanup: Promise<void> | undefined;
    trackHost(() => (cleanup ??= disposeHost(harness)));
  }
  return harness;
}
