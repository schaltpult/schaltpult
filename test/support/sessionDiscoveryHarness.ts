// 06-05 (G-06-2): shared compiled-extension harness for the session-discovery
// refresh regressions. Adapted from the diagnosis artifact
// (temp/session-discovery-refresh-loop.cjs) into a typed harness that drives
// the REAL activate() / provider / discoveryListing / initializeConnection /
// model / stores — only VS Code, the spawn/transport/RPC boundaries, and the
// unused chat panel are stubbed. The real agent-version greeting is observed
// from the real initialize path (D-02), never fabricated.
//
// The Module._load patch lives ONLY inside loadExtension() and is restored on
// every exit (incl. setup exceptions); module-cache state is reset the same
// way. No real child processes exist (fake process boundaries), so the
// AGENTS.md leak mode cannot trigger here.

import assert from "node:assert/strict";
import * as path from "node:path";
import type { ChildProcess } from "node:child_process";
import { encodeConsentIdentity } from "../../src/storage/consentIdentity.js";
import type { SpawnedAgent } from "../../src/connection/spawnTypes.js";
import { messageText } from "../../src/messages/catalog.js";
import type { MessageCode } from "../../src/messages/model.js";
import { failureText } from "../../src/messages/boundary.js";
import type { Failure } from "../../src/messages/failure.js";

/** Root repo dir (this file runs compiled from dist-test/test/support/). */
const ROOT = path.resolve(__dirname, "..", "..", "..");
const EXT_PATH = path.join(ROOT, "dist-test", "src", "extension.js");
// 27-05: the SDK client factory moved into this module when the discovery
// connector was extracted; the SDK fake must follow it or the real SDK is
// used with a stub child that has no stdio.
const DISCOVERY_CONNECTION_PATH = path.join(ROOT, "dist-test", "src", "discovery", "discoveryConnection.js");

/** One SessionInfo-shaped row the fake agent reports. */
export type FakeSession = { sessionId: string; cwd: string; title?: string; updatedAt?: string };

/** Minimal discovery-connection surface the fake RPC boundary exposes. */
export type FakeDiscoveryConn = {
  agent: { request(method: unknown, params: Record<string, unknown>): Promise<unknown> };
  close(): void;
};

/** One native Quick Pick presentation observed by the harness (06.2-08). */
export type QuickPickView = {
  title: string | undefined;
  items: Array<{ label: string; description: string | undefined; detail: string | undefined; methodId?: string }>;
};

/** One terminal launch observed by the harness (06.2-08, D-08 literal argv). */
export type TerminalLaunchView = {
  name: string;
  cwd: string;
  command: string;
  args: string[];
  env: Record<string, string>;
};

export type HarnessOpts = {
  agentName?: string;
  /** Catalog agents beyond the primary one (FIX-17 correlation negatives). */
  extraAgents?: string[];
  agentDefinitionCommand?: string;
  cwd?: string;
  /** Seeded capability cache record (D-00 gate). Default: sessionList+loadSession. */
  caps?: { sessionList?: boolean; loadSession?: boolean; sessionResume?: boolean };
  /** Seed no capability cache record at all — the agent's capabilities are
   * unknown until a real initialize delivers them (default: seeded). */
  unknownCapabilities?: boolean;
  consented?: boolean;
  /** Custom initialize responder (default: a valid v1 greeting). */
  initializeRequest?: () => Promise<unknown> | unknown;
  /** Custom session/list responder. */
  listRequest?: (params: { cwd?: string; cursor?: string }) => Promise<unknown> | unknown;
  /** Custom connect seam per spawned process (default: the fake RPC boundary).
   * 06.2 (B01/T02): throw here to reproduce setup failure after spawn. */
  connect?: (spawnOrdinal: number) => FakeDiscoveryConn;
  /** 06.2 (T02): number of leading connect() calls that throw after spawn. */
  connectFailures?: number;
  /** 06.2 (T02): custom process-kill seam per spawned owner (defer the
   * promise to observe kill initiation separately from completion). */
  kill?: (spawnOrdinal: number) => Promise<void>;
  /** Workspace trust (T-6-08/A4 gate). Default true. */
  trusted?: boolean;
  /** Seeded local metadata-store entries (HIST-03/HIST-04 reconciliation). */
  localHistory?: Array<{ agentName?: string; sessionId: string; cwd?: string; title?: string }>;
  /** showOpenDialog answer for schaltpult.chooseHistoryFolder (fsPath strings). */
  openDialogResult?: string[];
  /** Initial schaltpult.defaultWorkingDirectory (overridable later via setSetting). */
  defaultWorkingDirectory?: string;
  /** 06.2-08 (B09/D-03): native picker responder. Default: Escape (undefined). */
  /** Decline the review shown before a terminal sign-in (default: approve). */
  declineTerminal?: boolean;
  quickPick?: (
    items: QuickPickView["items"],
    options: { title: string | undefined },
  ) => Promise<{ label: string; methodId?: string } | undefined>;
  /** 06.2-08 (T-06.2-14): make window.createTerminal throw after recording. */
  terminalCreateError?: string;
};

export type SessionRowLike = {
  type: string;
  id: string;
  agentName?: string;
  label: string;
  icon: string;
  command?: string;
  args?: unknown[];
  description?: string | undefined;
  tooltip?: string;
  cwd?: string;
  sessionId?: string;
};

export type ProviderLike = {
  onDidChangeTreeData(listener: (e: SessionRowLike | undefined) => void): { dispose(): void };
  getChildren(parent?: SessionRowLike): SessionRowLike[];
  getTreeItem(row: SessionRowLike): {
    iconPath?: { id?: string };
    command?: { command: string; arguments?: unknown[] };
  };
};

export type SessionDiscoveryHarness = {
  activate(): void;
  deactivate(): Promise<void>;
  /** The compiled provider (real rows from the pure model). */
  provider: ProviderLike;
  /** Registered command handlers (real registrations from activate()). */
  commands: Map<string, (...args: unknown[]) => unknown>;
  /** Every vscode.commands.executeCommand call (id + arguments). */
  executedCommands: Array<{ command: string; args: unknown[] }>;
  /** Observational reads (never user intent). */
  readRoot(): SessionRowLike[];
  readChildren(agent: SessionRowLike): SessionRowLike[];
  /** Explicit workbench expand/collapse events. */
  fireExpand(element: SessionRowLike): void;
  fireCollapse(element: SessionRowLike): void;
  /** One coalesced workbench turn of microtasks. */
  turn(times?: number): Promise<void>;
  /** Drains the queued invalidation/readback queue: one coalesced root
   * invalidation per turn re-reads the expanded branch. Returns the number
   * of drained turns; asserts boundedness (finite — no sleep scheduling). */
  drainWorkbench(maxTurns?: number): Promise<number>;
  /** Pending queued invalidations (0 = quiescent). */
  pendingRefreshes(): number;
  counts: {
    spawns: number;
    initialize: number;
    list: number;
    kills: number;
    closes: number;
    /** FIX-17: panel.activateChat calls (focus an existing session). */
    focus: number;
    /** FIX-17: historyStore.entriesFor calls made OUTSIDE the coordinator's
     * authorization probe — i.e. the downstream label lookup. */
    historyLookups: number;
  };
  /** FIX-17: every openSessionAllowed evaluation on the real coordinator. */
  gateChecks: Array<{ agentName: string; cwd: string; sessionId: string }>;
  /** FIX-17: real provider inbound message through the resolved webview. */
  receiveIntent(raw: unknown): void;
  /** Simulate an already-open chat for focus-existing coverage. */
  markSessionOpen(ref: { agentName: string; cwd: string; sessionId: string }): void;
  /** Spawn ordinal of every killed process, in kill order (per-owner trace). */
  killLog: number[];
  /** Spawn ordinal of every forced process, in force order (FIX-15). */
  forceLog: number[];
  /** Connection ordinal of every closed connection, in close order. */
  closeLog: number[];
  /** Connection ordinal that served each session/list request. */
  listConnLog: number[];
  /** Every `session/list` cursor param ("FIRST" when absent). */
  cursors: string[];
  /** Count of real initialize greetings ("agent x.y.z · ACP v1") in the client log. */
  greetingCount(): number;
  logs: string[];
  /** Tree-item iconPath ids observed for the agent row across reads. */
  agentIcons: string[];
  /** The workspaceState backing map (read schaltpult.history / caches). */
  store: Map<string, unknown>;
  /** authenticate(methodId) calls on parked discovery connections. */
  authRequests: string[];
  /** cwd param of every session/list request. */
  listCwds: string[];
  /** schaltpult.grantAgentAccess routings to the panel consent card (D-04). */
  consentRequests: string[];
  /** The real consent store's grant — the panel's consent/accept write —
   * including its onGranted hook (the listing the consent gate held back). */
  grantConsent(agentName: string, launchTuple: { command: string; args?: string[] }): void;
  /** Drive the chat-initialize hook with a settled initialize result (the
   * capability-cache write + expanded-branch listing check a real chat start
   * performs); the chat itself stays stubbed. */
  chatInitialize(agentName: string, init: unknown): Promise<unknown>;
  /** 06.2-07: live-editable schaltpult.defaultWorkingDirectory (B06 transitions). */
  setSetting(value: string | undefined): void;
  /** 06.2-07: fire onDidChangeConfiguration for one key. */
  fireConfiguration(key: string): void;
  /** 06.2-07: replace workspace folders and fire the event. */
  setWorkspaceFolders(paths: string[]): void;
  /** 06.2-07: replace the schaltpult.agents agent definition map and fire the event. */
  setAgentDefinitionCommand(command: string): void;
  /** 06.2-07: openExistingSession invocations (stale-click trace). */
  openSessionRequests: Array<{ agentName: string; cwd: string; sessionId: string }>;
  /** 06.2-08: every native Quick Pick presentation (title + rendered items). */
  quickPicks: QuickPickView[];
  /** 06.2-13 (B13): every warning/info/error notification text, in order. */
  windowMessages: string[];
  /** 06.2-08: every terminal launch (literal argv/env, never logged). */
  terminalLaunches: TerminalLaunchView[];
  /** Names of created terminals whose show() was called. */
  terminalShows: string[];
  /** 06.2-08: fire onDidCloseTerminal for the most recently created terminal. */
  closeTerminal(exitCode: number | undefined): void;
  cwd: string;
  agentName: string;
};

type ExtModule = {
  activate(context: unknown): void;
  deactivate(): Thenable<void>;
  __chatInitializeForTest?(): (agentName: string, peer: unknown) => Promise<unknown>;
};

export function createSessionDiscoveryHarness(opts: HarnessOpts = {}): SessionDiscoveryHarness {
  const agentName = opts.agentName ?? "mock";
  const agentNames = [agentName, ...(opts.extraAgents ?? [])];
  const agentDefinitionCommand = opts.agentDefinitionCommand ?? "discovery-agent";
  const cwd = opts.cwd ?? "/ws";
  const agentDefinition = { command: agentDefinitionCommand, args: [] };
  const caps = {
    sessionList: true,
    loadSession: true,
    sessionResume: false,
    ...(opts.caps ?? {}),
  };

  const counts = {
    spawns: 0, initialize: 0, list: 0, kills: 0, closes: 0, focus: 0, historyLookups: 0,
  };
  const gateChecks: Array<{ agentName: string; cwd: string; sessionId: string }> = [];
  const openSessionRefs: Array<{ agentName: string; cwd: string; sessionId: string; chatId: string }> = [];
  // Depth of the coordinator's own local-history membership probe: entriesFor
  // calls made inside it are authorization, not downstream lookup.
  let gateProbeDepth = 0;
  const cursors: string[] = [];
  const killLog: number[] = [];
  const forceLog: number[] = [];
  const closeLog: number[] = [];
  const listConnLog: number[] = [];
  const logs: string[] = [];
  const agentIcons: string[] = [];
  const authRequests: string[] = [];
  const listCwds: string[] = [];
  const consentRequests: string[] = [];
  const refreshQueue: number[] = [];
  const commands = new Map<string, (...args: unknown[]) => unknown>();
  // 06.2-07 (B06/A03): mutable host inputs the tests flip mid-flight.
  const mutable = {
    setting: opts.defaultWorkingDirectory as string | undefined,
    agentDefinitionCommand,
    folders: [{ name: "ws", uri: { fsPath: cwd } }],
  };
  const configListeners: Array<(e: { affectsConfiguration(key: string): boolean }) => void> = [];
  const workspaceFolderListeners: (() => void)[] = [];
  const openSessionRequests: Array<{ agentName: string; cwd: string; sessionId: string }> = [];
  const quickPicks: QuickPickView[] = [];
  const executedCommands: Array<{ command: string; args: unknown[] }> = [];
  const windowMessages: string[] = [];
  const terminalLaunches: TerminalLaunchView[] = [];
  const terminalShows: string[] = [];
  const closeTerminalListeners: Array<(terminal: { exitStatus: { code: number } | undefined; dispose(): void }) => void> = [];
  const terminals: Array<{ exitStatus: { code: number } | undefined; disposed: boolean; dispose(): void }> = [];

  const store = new Map<string, unknown>();
  if (opts.consented !== false) {
    // B11: seed the versioned tuple — legacy ambiguous strings no longer confer trust.
    store.set("consentedAgents", [encodeConsentIdentity(agentName, { command: agentDefinitionCommand })]);
  }
  if (opts.unknownCapabilities !== true) {
    store.set("schaltpult.capabilityCache", { version: 1, agents: { [agentName]: caps } });
  }
  if (opts.localHistory !== undefined) {
    store.set("schaltpult.history", {
      version: 1,
      entries: opts.localHistory.map((e) => ({
        agentName: e.agentName ?? agentName,
        cwd: e.cwd ?? cwd,
        sessionId: e.sessionId,
        ...(e.title !== undefined ? { title: e.title } : {}),
        createdAt: 1,
        lastActiveAt: 1,
      })),
    });
  }

  const disposable = { dispose(): void {} };
  class Emitter<T> {
    listeners: ((v: T) => void)[] = [];
    event = (fn: (v: T) => void) => {
      this.listeners.push(fn);
      return disposable;
    };
    fire = (value: T) => {
      for (const fn of [...this.listeners]) fn(value);
    };
  }

  // 13-01: the agents view is a webview — the harness captures the
  // WebviewViewProvider, resolves a fake visible view, and reads rows from
  // the posted snapshots (Plan 02 will move this fully behind a snapshot API).
  type WebviewRow = {
    id: string;
    type: "agent" | "session" | "hint" | "load-more";
    label: string;
    description?: string;
    tooltip?: string;
    expanded?: boolean;
    spinner?: boolean;
    source?: "live" | "local";
    commandHint?: string;
    agentName?: string;
    cwd?: string;
    sessionId?: string;
  };
  type WebviewSnapshot = { rev: number; rows: WebviewRow[]; focusedRowId: string | null };
  let webviewProvider: {
    resolveWebviewView(view: unknown, resolveContext: { state?: unknown }, token?: unknown): void;
  } | undefined;
  let provider!: ProviderLike;
  let sendIntent: ((raw: unknown) => void) | undefined;
  const snapshots: WebviewSnapshot[] = [];
  const rowsNow = (): WebviewRow[] =>
    (snapshots.length > 0 ? snapshots[snapshots.length - 1]!.rows : []);

  const hintIcon = (r: WebviewRow): string => {
    if (r.type === "load-more") return "$(chevron-down)";
    if (r.id.endsWith(":loading")) return "$(loading~spin)";
    if (r.id.endsWith(":error")) return "$(error)";
    if (r.id.endsWith(":auth")) return "$(key)";
    if (r.id.endsWith(":consent")) return "$(shield)";
    return "$(info)";
  };
  const rowLike = (r: WebviewRow): SessionRowLike =>
    r.type === "agent"
      ? {
          type: "agent", id: r.id, agentName: r.agentName, label: r.label,
          description: r.description, tooltip: r.tooltip ?? "",
          icon: r.spinner ? "$(sync~spin)" : "$(robot)",
        }
      : r.type === "session"
        ? {
            type: "session", id: r.id, agentName: r.agentName ?? "", cwd: r.cwd ?? "",
            sessionId: r.sessionId ?? "", label: r.label, description: r.description,
            tooltip: r.tooltip ?? "", icon: "$(comment-discussion)",
          }
        : {
            type: "hint", id: r.id, label: r.label, icon: hintIcon(r),
            command: r.commandHint,
            args: r.commandHint === undefined ? undefined
              : r.commandHint === "schaltpult.chooseHistoryFolder" ? []
                : r.commandHint === "schaltpult.grantAgentAccess" ? [{ agentName: r.agentName }]
                  : [{ agentName: r.agentName, cwd: r.cwd }],
          };

  const api: Record<string, unknown> = {
    EventEmitter: Emitter,
    TreeItem: class {
      constructor(label: string, collapsibleState: number) {
        Object.assign(this, { label, collapsibleState });
      }
    },
    ThemeIcon: class {
      id: string;
      constructor(id: string) {
        this.id = id;
      }
    },
    TreeItemCollapsibleState: { None: 0, Collapsed: 1, Expanded: 2 },
    languages: { registerCodeActionsProvider: () => ({ dispose() {} }) },
    CodeActionKind: { QuickFix: "quickfix" },
    workspace: {
      isTrusted: opts.trusted !== false,
      get workspaceFolders() {
        return mutable.folders;
      },
      getConfiguration: () => ({
        get: (key: string) => (key === "agents"
          ? Object.fromEntries(agentNames.map((n) => [n, { command: mutable.agentDefinitionCommand, args: [] }]))
          : key === "defaultWorkingDirectory" ? mutable.setting : undefined),
        inspect: (key: string) => (key === "agents" ? {} : undefined),
        update: async () => {},
      }),
      registerFileSystemProvider: () => ({ dispose: () => undefined }),
      onDidCloseTextDocument: () => ({ dispose: () => undefined }),
      registerTextDocumentContentProvider: () => disposable,
      onDidChangeConfiguration: (cb: (e: { affectsConfiguration(key: string): boolean }) => void) => {
        configListeners.push(cb);
        return disposable;
      },
      onDidChangeWorkspaceFolders: (cb: () => void) => {
        workspaceFolderListeners.push(cb);
        return disposable;
      },
    },
    window: {
      createOutputChannel: () => ({
        appendLine: (line: string) => logs.push(line),
        append() {},
        show() {},
        dispose() {},
      }),
      onDidCloseTerminal: (cb: (terminal: { exitStatus: { code: number } | undefined; dispose(): void }) => void) => {
        closeTerminalListeners.push(cb);
        return disposable;
      },
      createTerminal: (raw: {
        name?: string;
        cwd?: string;
        shellPath?: string;
        shellArgs?: string[];
        command?: string;
        args?: string[];
        env?: Record<string, string>;
      }) => {
        const launch: TerminalLaunchView = {
          name: raw.name ?? "",
          cwd: raw.cwd ?? "",
          command: raw.shellPath ?? raw.command ?? "",
          args: raw.shellArgs ?? raw.args ?? [],
          env: raw.env ?? {},
        };
        terminalLaunches.push(launch);
        if (opts.terminalCreateError !== undefined) throw new Error(opts.terminalCreateError);
        const terminal = {
          exitStatus: undefined as { code: number } | undefined,
          disposed: false,
          show() {
            terminalShows.push(launch.name);
          },
          dispose() {
            this.disposed = true;
          },
        };
        terminals.push(terminal);
        return terminal;
      },
      createTreeView: () => {
        throw new Error("13-01: the schaltpult-sessions view is a webview — createTreeView is gone");
      },
      registerWebviewPanelSerializer: () => ({ dispose: () => undefined }),
      registerWebviewViewProvider: (
        id: string,
        p: { resolveWebviewView(view: unknown, resolveContext: { state?: unknown }, token?: unknown): void },
      ) => {
        if (id === "schaltpult-sessions") webviewProvider = p;
        return disposable;
      },
      showWarningMessage: async (message: string, ...rest: unknown[]) => {
        windowMessages.push(message);
        // The review of a terminal sign-in's added arguments and variables.
        return rest.includes("Run in terminal") && opts.declineTerminal !== true ? "Run in terminal" : undefined;
      },
      showErrorMessage: async (message: string) => {
        windowMessages.push(message);
        return undefined;
      },
      showInformationMessage: async (message: string) => {
        windowMessages.push(message);
        return undefined;
      },
      showQuickPick: async (rawItems: unknown[], options: { title?: string }) => {
        const items = (rawItems as Array<{ label: string; description?: string; detail?: string; methodId?: string }>).map((i) => ({
          label: i.label,
          description: i.description,
          detail: i.detail,
          ...(i.methodId !== undefined ? { methodId: i.methodId } : {}),
        }));
        quickPicks.push({ title: options?.title, items });
        const answer = opts.quickPick !== undefined
          ? await opts.quickPick(items, { title: options?.title })
          : undefined;
        if (answer === undefined) return undefined;
        return (rawItems as Array<{ label: string; methodId?: string }>).find((i) =>
          i.methodId !== undefined && answer.methodId !== undefined
            ? i.methodId === answer.methodId
            : i.label === answer.label);
      },
      showWorkspaceFolderPick: async () => undefined,
      showOpenDialog: async () =>
        opts.openDialogResult?.map((fsPath) => ({ fsPath, toString: () => `file://${fsPath}` })),
      showTextDocument: async () => ({ document: {} }),
    },
    env: {
      appName: "test",
      uriScheme: "vscode-test",
      appHost: "test",
      createTelemetryLogger: () => ({ logUsage() {}, logError() {} }),
      openExternal: async () => true,
      clipboard: { writeText: async () => {} },
    },
    commands: {
      registerCommand: (id: string, fn: (...args: unknown[]) => unknown) => {
        commands.set(id, fn);
        return disposable;
      },
      executeCommand: async (command: string, ...args: unknown[]) => {
        executedCommands.push({ command, args });
        return undefined;
      },
    },
    Uri: { file: (p: string) => ({ fsPath: p }), joinPath: (a: unknown) => a },
    ConfigurationTarget: { Global: 1, Workspace: 2, WorkspaceFolder: 3 },
    Position: class {},
    Selection: class {},
    Range: class {},
  };

  const context = {
    subscriptions: [] as unknown[],
    extension: { packageJSON: { version: "0.0.0-test" } },
    workspaceState: {
      get: (k: string) => store.get(k),
      update: (k: string, v: unknown) => {
        store.set(k, v);
      },
    },
  };

  const initializeRequest =
    opts.initializeRequest ??
    (() => ({
      protocolVersion: 1,
      agentInfo: { name: agentName, version: "1.2.3" },
      agentCapabilities: { loadSession: true, sessionCapabilities: { list: {} } },
    }));
  const listRequest =
    opts.listRequest ??
    (() => ({ sessions: [{ sessionId: "s1", cwd, title: "Session one" }] }));

  // --- fake RPC boundary (only for the discovery spawn path) ---------------
  type FakeConn = FakeDiscoveryConn;
  let spawnOrdinal = 0;
  let connectFailuresLeft = opts.connectFailures ?? 0;
  const fakeConnection = (connOrdinal: number): FakeConn => ({
    agent: {
      request: async (method: unknown, params: Record<string, unknown>) => {
        // eslint-disable-next-line @typescript-eslint/no-var-requires
        const sdk = require("@agentclientprotocol/sdk/unstable") as {
          methods: { agent: { initialize: unknown; session: { list: unknown } } };
        };
        if (method === sdk.methods.agent.initialize) {
          counts.initialize += 1;
          return initializeRequest();
        }
        if (method === sdk.methods.agent.session.list) {
          counts.list += 1;
          listConnLog.push(connOrdinal);
          listCwds.push(typeof params.cwd === "string" ? params.cwd : "");
          cursors.push(typeof params.cursor === "string" ? params.cursor : "FIRST");
          return listRequest(params as { cwd?: string; cursor?: string });
        }
        if (String(method) === "authenticate") {
          authRequests.push(String(params.methodId));
          return {};
        }
        throw new Error(`unexpected RPC: ${String(method)}`);
      },
    },
    close() {
      counts.closes += 1;
      closeLog.push(connOrdinal);
    },
  });

  let ext: ExtModule | undefined;
  let origLoad: ((...args: unknown[]) => unknown) | undefined;
  let consentStore:
    | { grant(agentName: string, launchTuple: { command: string; args?: string[] }): void }
    | undefined;

  const activate = (): void => {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const Module = require("node:module") as { _load: (...args: unknown[]) => unknown };
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const realSdk = require("@agentclientprotocol/sdk/unstable") as Record<string, unknown>;
    const srcDir = path.join(ROOT, "dist-test", "src");
    origLoad = Module._load;
    Module._load = function (
      this: unknown,
      request: string,
      ...rest: unknown[]
    ) {
      if (request === "vscode") return api;
      const parent = rest[0] as { filename?: string } | undefined;
      // 9B: the extension and the discovery connector now sit in different
      // directories, so a relative request is compared by its resolved path.
      const canon = (name: string): boolean =>
        request.startsWith(".") && parent?.filename !== undefined
          ? path.resolve(path.dirname(parent.filename), request) === path.join(srcDir, name)
          : false;
      if (parent?.filename === EXT_PATH || parent?.filename === DISCOVERY_CONNECTION_PATH) {
        if (request === "@agentclientprotocol/sdk/unstable") {
          return {
            ...realSdk,
            client: () => ({
              connect: () => {
                if (opts.connect !== undefined) return opts.connect(spawnOrdinal);
                if (connectFailuresLeft > 0) {
                  connectFailuresLeft -= 1;
                  throw new Error(`discovery connect failure (spawn ${spawnOrdinal})`);
                }
                return fakeConnection(spawnOrdinal);
              },
            }),
          };
        }
        if (canon("connection/spawn.js")) {
          return {
            warmShellEnv: async () => {},
            captureShellEnv: () => ({}),
            spawnAgent: (
              _agentDefinition: unknown,
              _cwd: unknown,
              options?: { onRetired?: () => void },
            ): SpawnedAgent & { forceKill(): void } => {
              counts.spawns += 1;
              spawnOrdinal = counts.spawns;
              const ordinal = spawnOrdinal;
              let retired = false;
              // FIX-15: the production adapter releases ownership through
              // SpawnOptions.onRetired — fire it once on actual retirement.
              const observeRetired = (): void => {
                if (retired) return;
                retired = true;
                try { options?.onRetired?.(); } catch { /* observer errors never disturb retirement */ }
              };
              let killCompletion: Promise<void> | undefined;
              return {
                child: {} as ChildProcess,
                mechanism: "posix" as const,
                // 13-05: full SpawnedAgent surface — discoveryListing wires
                // stderr/crash/exit observation on every spawned child.
                exited: new Promise<never>(() => {}),
                onStderrLine() {},
                onCrash() {},
                // Idempotent like the production owner: the shutdown inventory
                // may initiate ordinary retirement before the branch/map
                // teardown does; one completion, one counted kill.
                kill: () => {
                  if (killCompletion === undefined) {
                    counts.kills += 1;
                    killLog.push(ordinal);
                    killCompletion = opts.kill !== undefined ? opts.kill(ordinal) : Promise.resolve();
                    void killCompletion.then(observeRetired, observeRetired);
                  }
                  return killCompletion;
                },
                // Required force signature ahead of the public contract
                // (28-05); force records the same synchronous accounting.
                forceKill() {
                  counts.kills += 1;
                  killLog.push(ordinal);
                  forceLog.push(ordinal);
                  observeRetired();
                },
              };
            },
          };
        }
        if (canon("connection/transport.js")) return { connectTransport: () => ({}) };
        if (canon("discovery/consent.js")) {
          const real = origLoad!.apply(this, [request, ...rest]) as {
            createConsentStore: (...args: unknown[]) => NonNullable<typeof consentStore>;
          };
          return {
            ...real,
            createConsentStore: (...args: unknown[]) => {
              consentStore = real.createConsentStore(...args);
              return consentStore;
            },
          };
        }
        if (canon("chat/historyStore.js")) {
          const real = origLoad!.apply(this, [request, ...rest]) as {
            createHistoryStore: (...args: unknown[]) => {
              entriesFor(agentName: string, cwd: string): unknown[];
            };
          };
          return {
            ...real,
            createHistoryStore: (...args: unknown[]) => {
              const store = real.createHistoryStore(...args);
              const entriesFor = store.entriesFor.bind(store);
              store.entriesFor = (name: string, cwd: string) => {
                if (gateProbeDepth === 0) counts.historyLookups += 1;
                return entriesFor(name, cwd);
              };
              return store;
            },
          };
        }
        if (request === "./host/historyDiscoveryCoordinator.js") {
          const real = origLoad!.apply(this, [request, ...rest]) as {
            createHistoryDiscoveryCoordinator: (deps: Record<string, unknown>) => {
              openSessionAllowed(agentName: string, cwd: string, sessionId: string): boolean;
            };
          };
          return {
            ...real,
            createHistoryDiscoveryCoordinator: (deps: Record<string, unknown>) => {
              const local = deps.hasLocalEntry as
                | ((agentName: string, cwd: string, sessionId: string) => boolean)
                | undefined;
              const wrapped = local === undefined
                ? deps
                : {
                    ...deps,
                    hasLocalEntry: (name: string, cwd: string, sessionId: string) => {
                      gateProbeDepth += 1;
                      try {
                        return local(name, cwd, sessionId);
                      } finally {
                        gateProbeDepth -= 1;
                      }
                    },
                  };
              const coordinator = real.createHistoryDiscoveryCoordinator(wrapped);
              const allowed = coordinator.openSessionAllowed.bind(coordinator);
              coordinator.openSessionAllowed = (name: string, cwd: string, sessionId: string) => {
                gateChecks.push({ agentName: name, cwd, sessionId });
                return allowed(name, cwd, sessionId);
              };
              return coordinator;
            },
          };
        }
        if (canon("chat/chatRegistry.js")) {
          const real = origLoad!.apply(this, [request, ...rest]) as {
            createChatRegistry: (deps: unknown) => {
              findBySession(agentName: string, cwd: string, sessionId: string): { chatId: string } | undefined;
            };
          };
          return {
            ...real,
            createChatRegistry: (deps: unknown) => {
              const registry = real.createChatRegistry(deps);
              const findBySession = registry.findBySession.bind(registry);
              registry.findBySession = (name: string, cwd: string, sessionId: string) =>
                openSessionRefs.find(
                  (o) => o.agentName === name && o.cwd === cwd && o.sessionId === sessionId,
                ) ?? findBySession(name, cwd, sessionId);
              return registry;
            },
          };
        }
        if (request === "./application/chatApplication.js") {
          // A08 (06.2-21): the tree now invokes the service directly —
          // record the same reopen trace the panel stub used to capture.
          return {
            createChatApplication: (ports: { registry: unknown }) => ({ registry: ports.registry, service: {
              attach() {},
              aggregateDeps: () => ({}),
              startConversation: async () => ({ status: "started", chatId: "stub" }),
              openSession: async (ref: { agentName: string; cwd: string; sessionId: string }) => {
                openSessionRequests.push(ref);
                return { status: "opened", chatId: "stub" };
              },
              submitPrompt: async () => ({ status: "sent", chatId: "stub", firstPrompt: false }),
              closeConversation: async (chatId: string) => ({ status: "closed", chatId }),
            } }),
          };
        }
        if (request === "./vscode/panel.js") {
          return {
            PANEL_VIEW_ID: "schaltpult.chat.view",
            createPanel: () => ({
              overviewPort: {
                        subscribe: () => () => undefined,
                        snapshot: () => ({ overviewRev: 0, selection: { t: "none" }, cards: [], counts: { open: 0 } }),
                        openChatIds: () => [],
                        restartOfferedChatIds: () => [],
                        childIdsByChat: () => ({}),
                        childIntents: {
                          select: () => undefined,
                          toggleExpand: () => undefined,
                          toggleIdleGroup: () => undefined,
                          cancel: () => undefined,
                        },
                        actions: {
                          start: () => undefined,
                          find: () => undefined,
                          nextInput: () => undefined,
                          rename: () => undefined,
                          cancelTurn: () => undefined,
                          restartRequest: () => undefined,
                          closeRequest: () => undefined,
                          closeConfirm: () => undefined,
                          closeCancel: () => undefined,
                        },
                      },
              overview: {
                subscribe: () => () => undefined,
                snapshot: () => ({ overviewRev: 0, selection: { t: "none" }, cards: [], counts: { open: 0 } }),
                openChatIds: () => [],
              },
              onAuthFlowChange() {},
              requestConsent: (name: string) => consentRequests.push(name),
              presentOpenSessionOutcome() {},
              activateChat: () => {
                counts.focus += 1;
              },
              onAgentsConfigChanged() {},
              flushMessageDismissals: async () => undefined,
              location: { reveal: async () => undefined, latch() {}, openInEditor: async () => undefined, moveToSidebar: async () => undefined },
              // 4G: the real handle routes these to the bar or a native notification;
              // this harness records the sentence the user would see.
              notify: (code: MessageCode, params?: unknown) => {
                windowMessages.push((messageText as (c: MessageCode, p?: unknown) => string)(code, params));
              },
              reportFailure: (failure: Failure) => {
                windowMessages.push(failureText(failure));
              },
            }),
          };
        }
        void srcDir;
      }
      return origLoad!.apply(this, [request, ...rest]);
    } as typeof Module._load;
    try {
      // eslint-disable-next-line @typescript-eslint/no-var-requires
      const requireCache = require.cache as Record<string, unknown>;
      delete requireCache[EXT_PATH];
      // 27-05: the connector module caches its `client`/`connectTransport`
      // bindings; re-resolve it per activation against THIS harness's fakes.
      delete requireCache[DISCOVERY_CONNECTION_PATH];
      // The provider binds vscode at require time; under the full suite an
      // earlier harness may have cached it against a stub without
      // TreeItemCollapsibleState. Re-resolve it against this harness's api.
      delete requireCache[path.join(ROOT, "dist-test", "src", "agentsView", "provider.js")];
      ext = require(EXT_PATH) as ExtModule;
      ext.activate(context);
    } finally {
      Module._load = origLoad as typeof Module._load;
      origLoad = undefined;
    }
    assert.ok(webviewProvider, "activate() must register the agents webview view");
    const fakeView = {
      visible: true,
      webview: {
        options: {},
        html: "",
        asWebviewUri: (u: unknown) => u,
        postMessage: (m: { t?: string; snapshot?: WebviewSnapshot }) => {
          if (m?.t === "agents" && m.snapshot) {
            // The resolve-time replay mirrors the old adapter's observational
            // model (no invalidation); later pushes are refresh invalidations.
            if (snapshots.length > 0) refreshQueue.push(refreshQueue.length);
            snapshots.push(m.snapshot);
          }
          return Promise.resolve(true);
        },
        onDidReceiveMessage: (fn: (raw: unknown) => void) => {
          sendIntent = fn;
          return disposable;
        },
      },
      onDidDispose: () => disposable,
      onDidChangeVisibility: () => disposable,
    };
    webviewProvider.resolveWebviewView(fakeView, { state: {} }, undefined);
    assert.ok(sendIntent, "resolveWebviewView must wire the intent handler");
    provider = {
      onDidChangeTreeData: () => disposable,
      getChildren: (parent?: SessionRowLike): SessionRowLike[] => {
        const rows = rowsNow();
        if (parent === undefined) return rows.filter((r) => r.type === "agent").map(rowLike);
        const at = rows.findIndex((r) => r.id === parent.id);
        if (at < 0) return [];
        const out: WebviewRow[] = [];
        for (let i = at + 1; i < rows.length && rows[i]!.type !== "agent"; i += 1) out.push(rows[i]!);
        return out.map(rowLike);
      },
      getTreeItem: (row: SessionRowLike) => {
        const r = rowsNow().find((x) => x.id === row.id);
        const icon = r === undefined
          ? "$(info)"
          : r.type === "agent" ? (r.spinner ? "$(sync~spin)" : "$(robot)")
            : r.type === "session" ? "$(comment-discussion)" : hintIcon(r);
        const command = r === undefined || r.type === "agent" || r.commandHint === undefined ? undefined
          : r.type === "session"
            ? { command: "schaltpult.openSession", arguments: [{ agentName: r.agentName, cwd: r.cwd, sessionId: r.sessionId }] }
            : {
                command: r.commandHint,
                arguments: r.commandHint === "schaltpult.chooseHistoryFolder" ? []
                  : r.commandHint === "schaltpult.grantAgentAccess" ? [{ agentName: r.agentName }]
                    : [{ agentName: r.agentName, cwd: r.cwd }],
              };
        return { iconPath: { id: icon.replace(/^\$\(|\)$/g, "") }, ...(command ? { command } : {}) };
      },
    };
  };

  const deactivate = async (): Promise<void> => {
    if (ext !== undefined) await ext.deactivate();
    const requireCache = require.cache as Record<string, unknown>;
    delete requireCache[EXT_PATH];
    delete requireCache[DISCOVERY_CONNECTION_PATH];
    delete requireCache[path.join(ROOT, "dist-test", "src", "agentsView", "provider.js")];
    ext = undefined;
  };

  let expanded = false;
  const readRoot = (): SessionRowLike[] => {
    const top = provider.getChildren(undefined) as SessionRowLike[];
    const agent = top[0];
    if (agent !== undefined) agentIcons.push(agent.icon);
    return top;
  };
  const readChildren = (agent: SessionRowLike): SessionRowLike[] =>
    provider.getChildren(agent) as SessionRowLike[];

  const turn = async (times = 30): Promise<void> => {
    for (let i = 0; i < times; i += 1) await Promise.resolve();
  };

  const drainWorkbench = async (maxTurns = 24): Promise<number> => {
    let drained = 0;
    // Settle in-flight promise continuations first: a just-resolved deferred
    // schedules its discovery events on the microtask queue before any
    // invalidation lands here.
    await turn();
    while (refreshQueue.length > 0) {
      drained += 1;
      assert.ok(drained <= maxTurns, `workbench queue never quiesced within ${maxTurns} turns`);
      refreshQueue.splice(0); // one coalesced root invalidation per workbench turn
      readRoot();
      if (expanded) {
        const agent = provider.getChildren(undefined) as SessionRowLike[];
        if (agent[0] !== undefined) readChildren(agent[0]);
      }
      await turn();
    }
    return drained;
  };

  return {
    activate,
    deactivate,
    get provider() {
      return provider;
    },
    commands,
    executedCommands,
    readRoot,
    readChildren,
    fireExpand: (element) => {
      expanded = true;
      // Renderer parity (D13-15): expanding a collapsed branch toggles open;
      // the old tree's expand-event-on-expanded-row quirk (D-07 genuine
      // re-expansion) is the Refresh row action under the webview UI.
      if (rowsNow().find((r) => r.id === element.id)?.expanded !== true) {
        sendIntent?.({ command: "agents/toggle-expand", agentName: element.agentName });
      }
    },
    fireCollapse: (element) => {
      expanded = false;
      if (rowsNow().find((r) => r.id === element.id)?.expanded === true) {
        sendIntent?.({ command: "agents/toggle-expand", agentName: element.agentName });
      }
    },
    turn,
    drainWorkbench,
    pendingRefreshes: () => refreshQueue.length,
    counts,
    cursors,
    killLog,
    forceLog,
    closeLog,
    listConnLog,
    greetingCount: () => {
      const greeting = `${agentName} 1.2.3 · ACP v1`;
      return logs.filter((l) =>
        /^\S+ \[(?:error|warn|info|debug)\] /.test(l) && l.endsWith(`] ${greeting}`)).length;
    },
    logs,
    agentIcons,
    store,
    authRequests,
    listCwds,
    consentRequests,
    setSetting: (value) => {
      mutable.setting = value;
    },
    fireConfiguration: (key) => {
      for (const fn of [...configListeners]) fn({ affectsConfiguration: (k) => k === key });
    },
    setWorkspaceFolders: (paths) => {
      mutable.folders = paths.map((p) => ({ name: p, uri: { fsPath: p } }));
      for (const fn of [...workspaceFolderListeners]) fn();
    },
    setAgentDefinitionCommand: (command) => {
      mutable.agentDefinitionCommand = command;
    },
    grantConsent: (agentName, launchTuple) => {
      assert.ok(consentStore, "activate() must create the real consent store");
      consentStore.grant(agentName, launchTuple);
    },
    chatInitialize: (agentName, init) => {
      const hook = ext?.__chatInitializeForTest?.();
      assert.ok(hook, "activate() must publish the chat-initialize hook");
      return hook(agentName, { initialize: async () => init });
    },
    openSessionRequests,
    gateChecks,
    receiveIntent: (raw) => {
      assert.ok(sendIntent, "resolveWebviewView must wire the intent handler");
      sendIntent(raw);
    },
    markSessionOpen: (ref) => {
      openSessionRefs.push({ ...ref, chatId: `open:${ref.agentName}:${ref.cwd}:${ref.sessionId}` });
    },
    quickPicks,
    windowMessages,
    terminalLaunches,
    terminalShows,
    closeTerminal: (exitCode) => {
      const terminal = terminals[terminals.length - 1];
      if (terminal === undefined) return;
      terminal.exitStatus = exitCode === undefined ? undefined : { code: exitCode };
      for (const fn of [...closeTerminalListeners]) fn(terminal);
    },
    cwd,
    agentName,
  };
}
