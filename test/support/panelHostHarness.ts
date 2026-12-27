// Shared host-trace harness (04-01 Task 1): the compiled panel controller driven
// through a vscode stub (Module._load), wired to the REAL chat registry, REAL
// chat aggregates, and per-chat mock ACP agents — posts recorded host-side.
// This is the D-11 fixture substrate: every race is a deterministic trace.

import type { ChildProcess } from "node:child_process";
import { deliverV1 } from "./v1Updates.js";
import {
  client,
  methods,
  type PermissionOption,
  type PromptResponse,
  type RequestPermissionResponse,
} from "@agentclientprotocol/sdk/unstable";
import {
  createChatRegistry,
  type ChatRegistry,
} from "../../src/chat/chatRegistry.js";
import { registerAgentRequestHandlers } from "../../src/connection/connection.js";
import type { AgentRequestPort } from "../../src/connection/agentRequestTypes.js";
import type { AcpPeer } from "../../src/protocol/peer.js";
import { registerSessionUpdateListener } from "../../src/protocol/sessionUpdateListener.js";
import type { CrashInfo, SpawnedAgent } from "../../src/connection/spawnTypes.js";
import type { CatalogEntry } from "../../src/discovery/catalog.js";
import { createMockAgent, DEFAULT_INITIALIZE_RESPONSE, type MockAgent, type MockAgentOverrides } from "../mocks/agent.js";
import { createTurnWatchdog } from "../../src/host/turnWatchdog.js";
import type { DurableAutoApproveSetting } from "../../src/subagents/interactions.js";
import { fixturePanelService } from "./chatServiceFixture.js";
import { TEST_CLIENT_VERSION, testV1Connection } from "./testInitialize.js";
import type { Log, LogLevel } from "../../src/util/log.js";
import { createRecordingLog, type RecordedLogLine } from "./recordingLog.js";

export type SpawnedTools = {
  mock: ReturnType<typeof createMockAgent>;
  deliver: (params: unknown) => void;
  stderr: (line: string) => void;
  crash: (info: CrashInfo) => void;
};

/** One webview host stub (sidebar WebviewView or editor-tab WebviewPanel) with its own
 * post log and listener bookkeeping. */
export type StubSurface = {
  kind: "sidebar" | "editor";
  /** Only the frames posted to THIS surface's webview. */
  posts: Record<string, unknown>[];
  html(): string;
  visible: boolean;
  disposed: boolean;
  title: string | undefined;
  iconPath: unknown;
  options: unknown;
  /** WebviewView.badge (the sidebar view only). */
  badge: { value: number; tooltip: string } | undefined;
  /** `reveal()` / `show()` calls: the column argument (undefined = keep) and preserveFocus. */
  reveals: { viewColumn: unknown; preserveFocus: unknown }[];
  /** Deliver a message to the listeners still registered, then let the host settle. */
  send(msg: Record<string, unknown>): Promise<void>;
  /** Deliver to EVERY listener ever registered, disposed or not (a retired surface's late message). */
  sendLate(msg: Record<string, unknown>): void;
  /** Flip `visible` and fire the visibility event (the tab fires its view-state event). */
  setVisible(visible: boolean): void;
  /** Fire the tab's view-state event WITHOUT a visibility change (a focus or column change). */
  fireViewState(): void;
  /** Fire the dispose listeners still registered, as VS Code does when the surface goes away. */
  dispose(): void;
  /** Dispose/visibility/message listeners still registered. */
  liveListeners(): { dispose: number; visibility: number; message: number };
};

/** A workspaceState stand-in with the real `get`/`update` shape. */
export type StubMemento = {
  values: Map<string, unknown>;
  get(key: string): unknown;
  update(key: string, value: unknown): Promise<void>;
  keys(): string[];
};

export function createStubMemento(): StubMemento {
  const values = new Map<string, unknown>();
  return {
    values,
    get: (key) => values.get(key),
    update: async (key, value) => {
      if (value === undefined) values.delete(key);
      else values.set(key, value);
    },
    keys: () => [...values.keys()],
  };
}

export type HostHarness = {
  posts: Record<string, unknown>[];
  /** The sidebar view stub (the surface the harness resolves at start). */
  sidebar: StubSurface;
  /** Every editor-tab stub created or restored, oldest first. */
  tabs: StubSurface[];
  /** The newest tab that is not disposed. */
  tab(): StubSurface | undefined;
  /** The workspaceState the panel was given. */
  workspaceState: { get(key: string): unknown; update(key: string, value: unknown): Thenable<void> | void };
  /** Every `vscode.commands.executeCommand` call, in order. */
  commandCalls: { command: string; args: unknown[] }[];
  /** `setContext` calls as `key = value`, in order. */
  contextKeys: { key: string; value: unknown }[];
  /** The next `createWebviewPanel` throws this. */
  failNextTab(error?: Error): void;
  /** VS Code hands the panel back to the registered serializer (window reload). */
  restoreTab(state?: unknown): Promise<StubSurface>;
  /** Tab creation requests (viewType, column, options). */
  tabRequests: { viewType: string; title: string; viewColumn: unknown; options: unknown }[];
  /** Put a webview tab without a panel in the tab strip (a background tab after a reload). */
  addUnrestoredTab(viewType: string): unknown;
  /** Tabs closed through `window.tabGroups.close`. */
  closedTabs: unknown[];
  service: ReturnType<typeof fixturePanelService>;
  onPost: (callback: (message: Record<string, unknown>) => void) => void;
  registry: ChatRegistry;
  /** 06.2-17 (R01): the last HTML shell assigned by the host controller. */
  html: () => string;
  receive: (msg: Record<string, unknown>) => Promise<void>;
  /** Mock-agent tool bundle owning the named chat (creation-order matched). */
  toolsFor: (chatId: string) => SpawnedTools;
  /** Total inbound ACP requests across all mock agents (initialize/new/prompt). */
  rpcCount: () => number;
  /** D-09 fixture seam: flip the webview view's `visible` flag. */
  setViewVisible: (visible: boolean) => void;
  /** G-04-4: dispose the view stub (fires onDidDispose) without a new resolve. */
  disposeView: () => void;
  dispose: () => void;
  /** G-04-4: re-resolve the provider with the given WebviewViewResolveContext.state. */
  reResolve: (state?: unknown) => void;
  /** QuickPick item arrays shown (pickChat switcher labels, UI-09). */
  quickPicks: unknown[][];
  /** 08-01: the public showInformationMessage calls made through the panel
   * (attention toasts; shape: (message, ...items) → chosen item | undefined). */
  infoMessages: { message: string; items: unknown[] }[];
  /** 06.3-08: the panel handle (commands + overviewActions). */
  panel: import("../../src/vscode/panelTypes.js").PanelHandle;
  /** Recorded schaltpult.turnInProgress context-key values (UI-10). */
  turnKeys: boolean[];
  /** Recorded schaltpult.popupOpen context-key values (05-06 CROSS-03, belt 2). */
  popupKeys: boolean[];
  /** Recorded schaltpult.chatFocused context-key values. */
  focusKeys: boolean[];
  /** 09.1-04: the vscode.Uri.parse seam — calls recorded, impl overridable. */
  uriParse: {
    calls: string[];
    setImpl: (fn: (input: string) => { scheme: string; toString(): string }) => void;
  };
  /** 09.1-04: the vscode.workspace.fs seam — stat/readFile recorded, settable. */
  workspaceFs: {
    statCalls: string[];
    readFileCalls: string[];
    setStat: (next: { size: number } | Error) => void;
    setReadFile: (next: Uint8Array | Error) => void;
  };
  /** Raw log line content, unprefixed (the harness injects a Log directly). */
  log: string[];
  /** The same calls with their levels. */
  logEntries: RecordedLogLine[];
};

const ENTRY: CatalogEntry = {
  name: "demo-agent",
  agentDefinition: { command: "mock" },
} as unknown as CatalogEntry;

export function loadHostPanel(
  agentOverrides: (
    getMock: () => ReturnType<typeof createMockAgent>,
  ) => MockAgentOverrides = () => ({}),
  wrapRegistry?: (real: ChatRegistry) => ChatRegistry,
  opts?: {
    autoApproveSetting?: () => DurableAutoApproveSetting;
    service?: ReturnType<typeof fixturePanelService>;
    /** `schaltpult.defaultChatLocation`; absent means the sidebar. */
    defaultChatLocation?: import("../../src/vscode/chatLocation.js").ChatLocation;
    /** 3A: the context's workspaceState (default: an empty Map). A test that
     * restarts the host passes the same store to both loads. */
    workspaceState?: { get(key: string): unknown; update(key: string, value: unknown): Thenable<void> | void };
    /** 06-04 (HIST-07): the panel's options-cache read seam. */
    cachedOptions?: (agentName: string) => import("../../src/domain/acpProjection.js").SessionOptionsView | undefined;
    /** Quick 261007-jom: the panel's commands-cache read seam. */
    cachedCommands?: (agentName: string) => import("../../src/domain/acpProjection.js").SlashCommandView[] | undefined;
    /** 39-02: the panel's agent-scoped model favorites store (default absent). */
    modelFavorites?: import("../../src/chat/modelFavorites.js").ModelFavoritesStore;
    /** The "always allow" rules; `raw` stands for the frame observer of a real stream. */
    permissionRules?: { rules: import("../../src/chat/permissionRules.js").PermissionRules; raw(): unknown };
    /** 06-04 (HIST-07): the aggregate's capture seam (create/load/resume). */
    onSessionOptions?: (view: import("../../src/domain/acpProjection.js").SessionOptionsView) => void;
    /** Quick 261007-jom: the aggregate's commands capture seam. */
    onCommands?: (commands: import("../../src/domain/acpProjection.js").SlashCommandView[]) => void;
    /** 05-03: URL-card opener seam (default: succeed). */
    openExternal?: ((url: string) => Promise<boolean | void>) | { state: "unavailable" };
    /** 05-05: editor-action seams (open-location / review-diff / copy-raw). */
    openLocation?: (path: string, line?: number) => Promise<void>;
    openDiff?: (title: string, oldText: string | null, newText: string) => Promise<void>;
    copyText?: (text: string) => Promise<void>;
    /** A09 (06.2-22): mutable consent state — false makes welcome/click run
     * the consent overlay (covering a focused chat) instead of starting. */
    consent?: import("../../src/discovery/consent.js").ConsentStore;
    /** 36-01: catalog entries driven through the real welcome/click flow
     * (default: the single `demo-agent` fixture entry). */
    catalog?: CatalogEntry[];
    /** 06.3-08: the value the native QuickPick stub resolves with — a plain
     * value or a () => value for chatIds only known after startup (default:
     * undefined — cancel). */
    pickResult?: unknown | (() => unknown);
    /** 06.3-08 (§10.1): folder picker stub for the launcher's Change folder…. */
    pickFolder?: (dir: string | undefined) => Promise<string | undefined>;
    /** ATT-01 (09-01): native multi-file picker stub for chat/attach. */
    /** 10-04 (COMP-02): history recorder port handed to the fixture service —
     * present = the service records session metadata into it during the run. */
    history?: import("../../src/chat/historyStore.js").HistoryRecorder;
    /** 08-01: showInformationMessage replacement for attention-toast tests
     * (default: resolves undefined — native dismissal). */
    showInformationMessage?: (message: string, items: readonly string[]) => Promise<string | undefined>;
    /** 08-02: Chat-surface access override (default: available). */
    chatRecreatable?: (chatId: string) => "available" | "unavailable";
    /** 08-03: injected watchdog ports (clock + timer). Present = every
     * service-built aggregate gets a real observe-only watchdog driven by
     * these ports; absent = no watchdog at all (default fixture behavior). */
    watchdogPorts?: import("../../src/host/turnWatchdog.js").WatchdogPorts;
    /** The warning card's settings link host port. */
    openInactivitySettings?: () => void;
    /** 10-02 (D-01): per-chat aggregate-deps override merged over the
     * in-process defaults (spawnAgent/createConnection/initialize/...) —
     * the soak driver's real-child seam. `chatIndex` counts factory calls
     * (creation order, like the mock slots above). */
    aggregateDeps?: (
      chatIndex: number,
    ) => Partial<import("../../src/application/chatService.js").HostAggregateDeps>;
    /** 28-07: the panel's telemetry port — a recorder proves a refused send
     * never counts as a sent message (the harness injects none by default). */
    telemetry?: import("../../src/util/telemetry.js").Telemetry;
    /** The panel's auth controller (`deps.auth`); absent = no auth surface. */
    auth?: import("../../src/connection/authController.js").AuthController;
    /** 3B: the native-notification port (decision 1); absent = bar only. */
    nativeMessages?: import("../../src/vscode/nativeMessages.js").NativeMessagePort;
    /** 3B: reveals the client log channel ("Details"); absent = inert. */
    showLog?: () => void;
    /** The host-resolved starting display modes (`PanelDeps.displayDefaults`). */
    displayDefaults?: () => import("../../src/wire/displayModes.js").DisplayDefaults;
    /** What `chat/edit-message` opens (`PanelDeps.editMessage`). */
    editMessage?: (chatId: string, name: string, text: string) => Promise<void>;
    /** Recorder seam for the renderer's `ui/display-mode` cycles (`PanelDeps.persistDisplayMode`). */
    persistDisplayMode?: (kind: import("../../src/wire/visibilityMode.js").DisplayModeKind, mode: import("../../src/wire/visibilityMode.js").VisibilityMode) => void;
    /** Removal adapter (agent-removal flows). */
    removeAgent?: import("../../src/vscode/panelTypes.js").PanelDeps["removeAgent"];
    /** Confirmation port override (default: always decline). */
    confirm?: import("../../src/vscode/panelTypes.js").PanelDeps["confirm"];
  },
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
  class StubTabInputWebview { constructor(readonly viewType: string) {} }
  const editorTabs: { input: unknown }[] = [];
  const closedTabs: unknown[] = [];
  let tabCreationError: Error | undefined;
  let serializer: { deserializeWebviewPanel(panel: unknown, state: unknown): Promise<void> } | undefined;
  let receive: (raw: unknown) => void = () => {};
  let panelHandle: import("../../src/vscode/panelTypes.js").PanelHandle = undefined as never;
  const subscriptions: { dispose(): unknown }[] = [];
  const flushSurface = () => new Promise((r) => setTimeout(r, 0));
  /** One host stub exposing BOTH the WebviewView and the WebviewPanel surface. */
  function createSurface(kind: "sidebar" | "editor"): { api: Record<string, unknown>; stub: StubSurface } {
    const surfacePosts: Record<string, unknown>[] = [];
    const received = new Set<(raw: unknown) => void>();
    const everReceived: ((raw: unknown) => void)[] = [];
    const disposeListeners = new Set<() => void>();
    const visibilityListeners = new Set<() => void>();
    const viewStateListeners = new Set<() => void>();
    const webview = {
      options: undefined as unknown,
      html: "",
      asWebviewUri: () => ({ toString: () => "" }),
      postMessage: async (m: Record<string, unknown>) => {
        if (stub.disposed) return false;
        posts.push(m);
        surfacePosts.push(m);
        postObserver(m);
        return true;
      },
      onDidReceiveMessage: (cb: (raw: unknown) => void) => {
        received.add(cb);
        everReceived.push(cb);
        receive = cb;
        return { dispose: () => { received.delete(cb); } };
      },
    };
    const subscribe = (set: Set<() => void>) => (cb: () => void) => {
      set.add(cb);
      return { dispose: () => { set.delete(cb); } };
    };
    const reveals: StubSurface["reveals"] = [];
    const api: Record<string, unknown> = {
      webview,
      visible: true,
      title: undefined,
      iconPath: undefined,
      onDidDispose: subscribe(disposeListeners),
      onDidChangeVisibility: subscribe(visibilityListeners),
      onDidChangeViewState: subscribe(viewStateListeners),
      show: (preserveFocus?: boolean) => { reveals.push({ viewColumn: undefined, preserveFocus }); },
      reveal: (viewColumn?: unknown, preserveFocus?: boolean) => { reveals.push({ viewColumn, preserveFocus }); },
      dispose: () => { stub.dispose(); },
    };
    const stub: StubSurface = {
      kind,
      posts: surfacePosts,
      html: () => webview.html,
      get visible() { return api.visible as boolean; },
      set visible(v: boolean) { api.visible = v; },
      disposed: false,
      get title() { return api.title as string | undefined; },
      set title(v: string | undefined) { api.title = v; },
      get iconPath() { return api.iconPath; },
      set iconPath(v: unknown) { api.iconPath = v; },
      get options() { return webview.options; },
      set options(v: unknown) { webview.options = v; },
      get badge() { return api.badge as { value: number; tooltip: string } | undefined; },
      set badge(v: { value: number; tooltip: string } | undefined) { api.badge = v; },
      reveals,
      send: async (msg) => {
        for (const cb of [...received]) cb(msg);
        await flushSurface();
        await flushSurface();
      },
      sendLate: (msg) => { for (const cb of everReceived) cb(msg); },
      setVisible: (visible) => {
        api.visible = visible;
        for (const cb of [...(kind === "sidebar" ? visibilityListeners : viewStateListeners)]) cb();
      },
      fireViewState: () => { for (const cb of [...viewStateListeners]) cb(); },
      dispose: () => {
        if (stub.disposed && kind === "editor") return;
        if (kind === "editor") stub.disposed = true;
        for (const cb of [...disposeListeners]) cb();
      },
      liveListeners: () => ({
        dispose: disposeListeners.size,
        visibility: visibilityListeners.size + viewStateListeners.size,
        message: received.size,
      }),
    };
    return { api, stub };
  }
  const sidebarSurface = createSurface("sidebar");
  const webview = sidebarSurface.api.webview as { html: string };
  const providers = new Map<string, { resolveWebviewView(v: unknown, context?: { state?: unknown }): void }>();
  const vscodeApi = {
    Uri: {
      joinPath: () => ({ toString: () => "" }),
      // Mirrors vscode.Uri.file().toString(): file scheme + encoded segments.
      file: (path: string) => ({
        toString: () =>
          "file://" +
          path.replace(/\\/g, "/").split("/").map(encodeURIComponent).join("/"),
      }),
      parse: (input: string) => {
        uriParseCalls.push(input);
        return uriParseImpl(input);
      },
    },
    workspace: {
      fs: {
        stat: async (uri: unknown) => {
          statCalls.push(String(uri));
          if (nextStat instanceof Error) throw nextStat;
          return nextStat;
        },
        readFile: async (uri: unknown) => {
          readFileCalls.push(String(uri));
          if (nextReadFile instanceof Error) throw nextReadFile;
          return nextReadFile;
        },
      },
    },
    window: {
      registerWebviewViewProvider: (
        id: string,
        p: { resolveWebviewView(v: unknown, context?: { state?: unknown }): void },
      ) => {
        providers.set(id, p);
        return { dispose: () => undefined };
      },
      showInformationMessage: async (message: string, ...items: unknown[]) => {
        infoMessages.push({ message, items });
        return opts?.showInformationMessage?.(message, items as string[]) ?? undefined;
      },
      createWebviewPanel: (viewType: string, title: string, viewColumn: unknown, options: unknown) => {
        tabRequests.push({ viewType, title, viewColumn, options });
        if (tabCreationError !== undefined) {
          const error = tabCreationError;
          tabCreationError = undefined;
          throw error;
        }
        const { api, stub } = createSurface("editor");
        stub.title = title;
        stub.options = options;
        tabs.push(stub);
        return api;
      },
      tabGroups: {
        all: [{ tabs: editorTabs }],
        close: async (closing: unknown[]) => { closedTabs.push(...closing); return true; },
      },
      registerWebviewPanelSerializer: (
        _viewType: string,
        s: { deserializeWebviewPanel(panel: unknown, state: unknown): Promise<void> },
      ) => {
        serializer = s;
        return { dispose: () => undefined };
      },
      showQuickPick: async (items: unknown[]) => {
        quickPicks.push(items);
        return typeof opts?.pickResult === "function" ? opts.pickResult() : opts?.pickResult;
      },
    },
    ViewColumn: { Active: -1, Beside: -2 },
    TabInputWebview: StubTabInputWebview,
    commands: {
      registerCommand: () => ({ dispose: () => undefined }),
      executeCommand: async (command: string, ...args: unknown[]) => {
        commandCalls.push({ command, args });
        if (command === "setContext") contextKeys.push({ key: String(args[0]), value: args[1] });
        return undefined;
      },
    },
  };
  const hostDepsFactory = () => {
          // One factory per aggregate; the owning chatId is bound by the
          // registry wrapper after register returns (see chatSlots).
          const slot: { tools?: SpawnedTools } = {};
          unboundSlots.push(slot);

          let mock!: ReturnType<typeof createMockAgent>;
          mock = createMockAgent({
            // Default scripted turn: one agent chunk per prompt so every chat
            // has a live timeline (aggregates are lazy — no session until prompt).
            prompt: async () => {
              const n = mock.received.prompt.length;
              mock.emitSessionUpdate("s1", {
                sessionUpdate: "agent_message_chunk",
                messageId: `p${n}`,
                content: { type: "text", text: `turn ${n}` },
              });
              await new Promise<void>((resolve) => setImmediate(resolve));
              return { stopReason: "end_turn" };
            },
            ...agentOverrides(() => mock),
          });
          let deliver: (params: unknown) => void = () => {};
          let stderr: (line: string) => void = () => {};
          let crash: (info: CrashInfo) => void = () => {};
          const tools: SpawnedTools = {
            mock,
            deliver: (p) => deliver(p),
            stderr: (l) => stderr(l),
            crash: (i) => crash(i),
          };
          spawned.push(tools);
          slot.tools = tools;
          const baseDeps = {
            ...(opts?.permissionRules === undefined ? {} : { permissionRules: opts.permissionRules.rules.forChat("workspace", "demo-agent") }),
            spawnAgent: () => ({
              child: {} as ChildProcess,
              mechanism: "posix" as const,
              exited: new Promise<never>(() => {}),
              onStderrLine(cb: (line: string) => void) {
                stderr = cb;
              },
              onCrash(cb: (info: CrashInfo) => void) {
                crash = cb;
              },
              async kill() {},
              // Required force signature ahead of the public contract (28-05).
              forceKill() {},
            } satisfies SpawnedAgent & { forceKill(): void }),
            createConnection: (
              _child: unknown,
              hooks: { onUpdate(p: unknown): void } & AgentRequestPort,
            ) => {
              deliver = (p) => deliverV1(hooks, p);
              // 21-03: production registration order — the parser sits at the
              // session/update slot (subagent_update parses into association
              // ops only through it), request handlers on top.
              const app = registerAgentRequestHandlers(
                registerSessionUpdateListener(client({ name: "handshake-fixture" }), hooks),
                hooks,
                {},
                opts?.permissionRules?.raw,
              );
              const conn = app.connect(mock.app);
              return testV1Connection(conn);
            },
            initialize: (peer: AcpPeer) => peer.initialize(),
            ...(opts?.onSessionOptions !== undefined
              ? { onSessionOptions: opts.onSessionOptions }
              : {}),
            ...(opts?.onCommands !== undefined
              ? { onCommands: opts.onCommands }
              : {}),
            isAuthIntent: () => false,
            isAuthRequired: () => false,
            autoApproveSetting: opts?.autoApproveSetting ?? (() => ({ mode: "ask" as const })),
            ...(opts?.watchdogPorts !== undefined
              ? {
                  createWatchdog: ({ onHealthChange }: { onHealthChange(h: import("../../src/host/turnWatchdog.js").TurnHealth): void }) =>
                    createTurnWatchdog(opts!.watchdogPorts!, onHealthChange),
                }
              : {}),
            log,
            onStateChange: () => undefined,
          } as unknown as import("../../src/application/chatService.js").HostAggregateDeps;
          return {
            ...baseDeps,
            ...(opts?.aggregateDeps ? opts.aggregateDeps(spawned.length - 1) : {}),
          } as unknown as import("../../src/application/chatService.js").HostAggregateDeps;
  };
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
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const Module = require("node:module") as {
    _load: (...args: unknown[]) => unknown;
  };
  const origLoad = Module._load;
  Module._load = function (this: unknown, request: string, ...rest: unknown[]) {
    if (request === "vscode") return vscodeApi;
    return origLoad.apply(this, [request, ...rest]);
  } as typeof Module._load;
  try {
    const panelPath = require.resolve("../../src/vscode/panel.js");
    delete require.cache[panelPath as keyof typeof require.cache];
    const panelSurfacePath = require.resolve("../../src/vscode/panelSurface.js");
    delete require.cache[panelSurfacePath as keyof typeof require.cache];
    const panelCommandsPath = require.resolve("../../src/vscode/panelCommands.js");
    delete require.cache[panelCommandsPath as keyof typeof require.cache];
    // The composer handlers bind `vscode` at load time like panel.js: reload them with the stub.
    const composerPath = require.resolve("../../src/vscode/handlers/composer.js");
    delete require.cache[composerPath as keyof typeof require.cache];
    const panelModule = require(panelPath);
    panelHandle = panelModule.createPanel(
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
        savePermissionRule: (draft: import("../../src/chat/permissionRules.js").PermissionRuleDraft) => opts!.permissionRules!.rules.add("workspace", draft),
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
    );
  } finally {
    Module._load = origLoad;
  }
  const provider = providers.get("schaltpult.chat.view")!;
  const viewStub = sidebarSurface.api;
  provider.resolveWebviewView(viewStub, { state: {} });

  const flush = () => new Promise((r) => setTimeout(r, 0));

  return {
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
      const { api, stub } = createSurface("editor");
      stub.title = "restored";
      tabs.push(stub);
      await serializer.deserializeWebviewPanel(api, state);
      return stub;
    },
    service,
    onPost: (callback) => { postObserver = callback; },
    registry,
    /** 06.3-08: the panel handle (commands + overviewActions). */
    panel: panelHandle,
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
}

/** An agent that takes text files in a prompt; the default one takes none. */
export const takesFiles = (): MockAgentOverrides => ({
  initialize: { ...DEFAULT_INITIALIZE_RESPONSE, agentCapabilities: { promptCapabilities: { embeddedContext: true } } },
});

/** Attach text files the way the composer's file picker does. */
export async function attachFiles(h: HostHarness, chatId: string, ...names: string[]): Promise<void> {
  for (const name of names) {
    await h.receive({ command: "chat/attach-client-file", chatId, name, bytesBase64: Buffer.from(`text of ${name}`).toString("base64") });
  }
}

/** 06.3-09: host-side activation — the strip's chat/focus intent is gone;
 * tests drive the same entry the overview card and palette route through. */
export async function activateChat(h: HostHarness, chatId: string): Promise<void> {
  h.panel.activateChat(chatId, "panel");
  await flushTwice();
}

/** 06.3-09: host-side close request — the strip's chat/close intent is gone;
 * routes through the SAME §10.4 guard the palette and overview cards use. */
export async function requestClose(h: HostHarness, chatId: string): Promise<void> {
  h.panel.overviewActions.closeRequest(chatId);
  await flushTwice();
}

/** 06.3-09: host-side rename — the strip's chat/rename intent is gone;
 * the shared title write the overview card menu uses. */
export async function renameConversation(h: HostHarness, chatId: string, title: string): Promise<void> {
  h.panel.overviewActions.rename(chatId, title);
  await flushTwice();
}

/** A host message posted to this webview (`message/set`). */
export type PostedMessage = {
  key: string;
  code: string;
  text: string;
  scope: { kind: string; chatId?: string; projectId?: string; field?: string };
};

/** Every host message posted to this webview, oldest first (4F). */
export function postedMessages(h: { posts: Record<string, unknown>[] }): PostedMessage[] {
  return h.posts
    .filter((p) => p.t === "message/set")
    .map((p) => (p as unknown as { message: PostedMessage }).message);
}

/** The keys of every `message/clear` this host published, oldest first. */
export function clearedMessageKeys(h: { posts: Record<string, unknown>[] }): string[] {
  return h.posts
    .filter((p) => p.t === "message/clear")
    .map((p) => (p as unknown as { key: string }).key);
}

/** The newest host message, optionally for one chat's own scopes only. */
export function lastPostedMessage(h: { posts: Record<string, unknown>[] }, chatId?: string): PostedMessage | undefined {
  const all = postedMessages(h);
  const scoped = chatId === undefined
    ? all
    : all.filter((m) => m.scope.chatId === chatId || m.scope.projectId !== undefined);
  return scoped[scoped.length - 1];
}

/** Starts one chat through the real welcome/click flow; returns its chatId. */
export async function startChat(h: HostHarness): Promise<string> {
  // WR-04: welcome/click from the show-chat view must name the owning chat.
  const current = [...h.posts]
    .reverse()
    .find((p) => p.t === "view" && p.view === "show-chat") as
    { chatId?: string } | undefined;
  await h.receive({
    command: "welcome/click",
    name: "demo-agent",
    ...(typeof current?.chatId === "string" ? { chatId: current.chatId } : {}),
  });
  const shown = [...h.posts]
    .reverse()
    .find((p) => p.t === "view" && p.view === "show-chat") as
    { chatId?: string } | undefined;
  if (!shown || typeof shown.chatId !== "string")
    throw new Error("chat did not start");
  return shown.chatId;
}

/** Starts a chat and runs one scripted prompt so it has a live timeline. */
export async function startChatted(h: HostHarness): Promise<string> {
  const chatId = await startChat(h);
  await h.receive({ command: "chat/send", chatId, text: "hello" });
  return chatId;
}

export const flushTwice = async (): Promise<void> => {
  await new Promise((r) => setTimeout(r, 0));
  await new Promise((r) => setTimeout(r, 0));
};

/**
 * Bounded poll for host-work assertions: resolves as soon as `predicate`
 * holds, or rejects after `ms` (default 1000). Fixed flush counts break each
 * time the host pipeline gains an awaited hop (e.g. 06.3-12 title wiring);
 * wait for the observable instead of guessing the tick count.
 */
export const waitFor = async <T>(
  predicate: () => T | undefined,
  ms = 1000,
): Promise<T> => {
  const deadline = Date.now() + ms;
  for (;;) {
    const value = predicate();
    if (value !== undefined) return value;
    if (Date.now() > deadline) throw new Error("waitFor: condition not met in time");
    await new Promise((r) => setTimeout(r, 0));
  }
};

/** Scripted agent: every prompt fires one session/request_permission with the
 * given options and settles the turn from the answer (or stays hung until
 * answered). */
export function permitOnPrompt(options: PermissionOption[]) {
  const answers: RequestPermissionResponse[] = [];
  let n = 0;
  const overrides = (getMock: () => MockAgent) => ({
    prompt: () =>
      new Promise<PromptResponse>((resolve) => {
        n += 1;
        getMock()
          .requestPermission({
            sessionId: "s1",
            toolCall: { toolCallId: `t${n}`, title: "Run tool", kind: "execute", status: "pending" },
            options,
          })
          .then((answer) => {
            answers.push(answer);
            resolve({ stopReason: "end_turn" });
          })
          .catch(() => resolve({ stopReason: "end_turn" }));
      }),
  });
  return { overrides, answers };
}
