// Types shared by the panelHost harness modules. Static imports only: the
// options shape used to carry ~85 lines of inline `import("...")` types.
import type { MockAgent, MockAgentOverrides } from "../../mocks/agent.js";
import type { ChatRegistry, ChatRegistryEntry } from "../../../src/chat/chatRegistry.js";
import type { ChatAggregate } from "../../../src/chat/chatTypes.js";
import type { ChatLocation } from "../../../src/vscode/chatLocation.js";
import type { SessionOptionsView, SlashCommandView } from "../../../src/domain/acpProjection.js";
import type { ModelFavoritesStore } from "../../../src/chat/modelFavorites.js";
import type { PermissionRules } from "../../../src/chat/permissionRules.js";
import type { ConsentStore } from "../../../src/discovery/consent.js";
import type { HistoryRecorder } from "../../../src/chat/historyStore.js";
import type { WatchdogPorts, TurnHealth } from "../../../src/host/turnWatchdog.js";
import type { HostAggregateDeps } from "../../../src/application/chatService.js";
import type { Telemetry } from "../../../src/util/telemetry.js";
import type { AuthController } from "../../../src/connection/authController.js";
import type { NativeMessagePort } from "../../../src/vscode/nativeMessages.js";
import type { DisplayDefaults } from "../../../src/wire/displayModes.js";
import type { DisplayModeKind, VisibilityMode } from "../../../src/wire/visibilityMode.js";
import type { PanelDeps, PanelHandle } from "../../../src/vscode/panelTypes.js";
import type { DurableAutoApproveSetting } from "../../../src/subagents/interactions.js";
import type { CrashInfo, SpawnedAgent } from "../../../src/connection/spawnTypes.js";
import type { CatalogEntry } from "../../../src/discovery/catalog.js";
import type { Log, LogLevel } from "../../../src/util/log.js";
import type { RecordedLogLine } from "../recordingLog.js";
import type { fixturePanelService } from "../chatServiceFixture.js";

export type { CatalogEntry, Log, LogLevel, MockAgent, MockAgentOverrides, RecordedLogLine, SpawnedAgent };

export type SpawnedTools = {
  mock: MockAgent;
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
  /** Test seam: patch methods on one live aggregate instance (for states the
   *  mock agent cannot drive through the real protocol). */
  overrideChat(chatId: string, patch: Partial<ChatAggregate>): void;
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
  panel: PanelHandle;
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

export type LoadHostPanelOptions = {
  autoApproveSetting?: () => DurableAutoApproveSetting;
  service?: ReturnType<typeof fixturePanelService>;
  /** `schaltpult.defaultChatLocation`; absent means the sidebar. */
  defaultChatLocation?: ChatLocation;
  /** 3A: the context's workspaceState (default: an empty Map). A test that
   * restarts the host passes the same store to both loads. */
  workspaceState?: { get(key: string): unknown; update(key: string, value: unknown): Thenable<void> | void };
  /** 06-04 (HIST-07): the panel's options-cache read seam. */
  cachedOptions?: (agentName: string) => SessionOptionsView | undefined;
  /** Quick 261007-jom: the panel's commands-cache read seam. */
  cachedCommands?: (agentName: string) => SlashCommandView[] | undefined;
  /** 39-02: the panel's agent-scoped model favorites store (default absent). */
  modelFavorites?: ModelFavoritesStore;
  /** The "always allow" rules; `raw` stands for the frame observer of a real stream. */
  permissionRules?: { rules: PermissionRules; raw(): unknown };
  /** 06-04 (HIST-07): the aggregate's capture seam (create/load/resume). */
  onSessionOptions?: (view: SessionOptionsView) => void;
  /** Quick 261007-jom: the aggregate's commands capture seam. */
  onCommands?: (commands: SlashCommandView[]) => void;
  /** 05-03: URL-card opener seam (default: succeed). */
  openExternal?: ((url: string) => Promise<boolean | void>) | { state: "unavailable" };
  /** 05-05: editor-action seams (open-location / review-diff / copy-raw). */
  openLocation?: (path: string, line?: number) => Promise<void>;
  openDiff?: (title: string, oldText: string | null, newText: string) => Promise<void>;
  copyText?: (text: string) => Promise<void>;
  /** A09 (06.2-22): mutable consent state — false makes welcome/click run
   * the consent overlay (covering a focused chat) instead of starting. */
  consent?: ConsentStore;
  /** 36-01: catalog entries driven through the real welcome/click flow
   * (default: the single `demo-agent` fixture entry). */
  catalog?: CatalogEntry[];
  /** 06.3-08: the value the native QuickPick stub resolves with — a plain
   * value or a () => value for chatIds only known after startup (default:
   * undefined — cancel). */
  pickResult?: unknown | (() => unknown);
  /** 06.3-08 (§10.1): folder picker stub for the launcher's Change folder…. */
  pickFolder?: (dir: string | undefined) => Promise<string | undefined>;
  /** 10-04 (COMP-02): history recorder port handed to the fixture service —
   * present = the service records session metadata into it during the run. */
  history?: HistoryRecorder;
  /** 08-01: showInformationMessage replacement for attention-toast tests
   * (default: resolves undefined — native dismissal). */
  showInformationMessage?: (message: string, items: readonly string[]) => Promise<string | undefined>;
  /** 08-02: Chat-surface access override (default: available). */
  chatRecreatable?: (chatId: string) => "available" | "unavailable";
  /** 08-03: injected watchdog ports (clock + timer). Present = every
   * service-built aggregate gets a real observe-only watchdog driven by
   * these ports; absent = no watchdog at all (default fixture behavior). */
  watchdogPorts?: WatchdogPorts;
  /** The warning card's settings link host port. */
  openInactivitySettings?: () => void;
  /** 10-02 (D-01): per-chat aggregate-deps override merged over the
   * in-process defaults (spawnAgent/createConnection/initialize/...) —
   * the soak driver's real-child seam. `chatIndex` counts factory calls
   * (creation order, like the mock slots above). */
  aggregateDeps?: (chatIndex: number) => Partial<HostAggregateDeps>;
  /** 28-07: the panel's telemetry port — a recorder proves a refused send
   * never counts as a sent message (the harness injects none by default). */
  telemetry?: Telemetry;
  /** The panel's auth controller (`deps.auth`); absent = no auth surface. */
  auth?: AuthController;
  /** 3B: the native-notification port (decision 1); absent = bar only. */
  nativeMessages?: NativeMessagePort;
  /** 3B: reveals the client log channel ("Details"); absent = inert. */
  showLog?: () => void;
  /** The host-resolved starting display modes (`PanelDeps.displayDefaults`). */
  displayDefaults?: () => DisplayDefaults;
  /** What `chat/edit-message` opens (`PanelDeps.editMessage`). */
  editMessage?: (chatId: string, name: string, text: string) => Promise<void>;
  /** Recorder seam for the renderer's `ui/display-mode` cycles (`PanelDeps.persistDisplayMode`). */
  persistDisplayMode?: (kind: DisplayModeKind, mode: VisibilityMode) => void;
  /** Removal adapter (agent-removal flows). */
  removeAgent?: PanelDeps["removeAgent"];
  /** Confirmation port override (default: always decline). */
  confirm?: PanelDeps["confirm"];
  /** The caller owns disposal (suite-scoped host); skip the afterEach hook. */
  manualTeardown?: boolean;
};

export type { ChatRegistry, ChatRegistryEntry, TurnHealth };
