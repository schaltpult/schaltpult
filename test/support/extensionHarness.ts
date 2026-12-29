// Shared compiled-extension harness: a controlled VS Code API stub plus the
// real compiled extension loaded through it.
import assert from "node:assert/strict";
import {
  AgentConfigurationRepository,
  type AgentConfigurationHost,
} from "../../src/host/agentConfigurationRepository.js";
import type { DurableAutoApproveSetting } from "../../src/subagents/interactions.js";
import { memoryState, type MemoryState } from "./memoryState.js";
import { createVscodeApi, loadCompiledExtension } from "./vscodeStub.js";

// --- fake VS Code surface --------------------------------------------------------

type UpdateCall = {
  resource?: unknown;
  section: string;
  value: unknown;
  target: unknown;
};
type WarningCall = { message: string; items: unknown[] };
type ConfigEvent = { affectsConfiguration(section: string): boolean };

export const ConfigurationTarget = {
  Global: 1,
  Workspace: 2,
  WorkspaceFolder: 3,
} as const;

export function folderUri(fsPath: string) {
  return { fsPath, toString: () => `file://${fsPath}` };
}

export type HarnessOpts = {
  /** inspect("agents") result — decides the write target scope. */
  inspection?: Record<string, unknown>;
  workspaceFolders?: { name: string; uri: ReturnType<typeof folderUri> }[];
  /** Sequential QuickPick answers (finder functions over the item list). */
  pickSteps?: ((
    items: Record<string, unknown>[],
  ) => Record<string, unknown> | undefined)[];
  /** What showWarningMessage resolves with (undefined = dismissal). */
  warningResult?: string;
  /** What showInformationMessage resolves with (08-01 attention adapter). */
  infoResult?: string;
  /** showInformationMessage rejects instead of resolving (08-01). */
  infoRejects?: boolean;
  /** Runs inside showWarningMessage — simulates a concurrent settings edit in the confirm window (WR-02). */
  onWarning?: () => void;
  panelVisible?: boolean;
  /** schaltpult.autoApprovePermissions value visible through the getConfiguration("schaltpult") section. */
  autoApprovePermissions?: string;
  /** schaltpult.busySendMode value visible through the getConfiguration("schaltpult") section. */
  busySendMode?: unknown;
  /** schaltpult.responseReasoningDisplay / responseToolCallDisplay values visible through the "schaltpult" section. */
  responseReasoningDisplay?: unknown;
  responseToolCallDisplay?: unknown;
  /** schaltpult.logLevel value visible through the "schaltpult" section (default: undefined -> info). */
  logLevel?: unknown;
  /** inspect("autoApprovePermissions") result — names the defining VSIX layer. */
  autoApproveInspection?: {
    globalValue?: unknown;
    workspaceValue?: unknown;
    workspaceFolderValue?: unknown;
  };
  /** 09 review WR-02: what showOpenDialog resolves with (default: undefined — cancel). */
  openDialog?: unknown[];
  /** 09 review WR-02: workspace.fs.stat replacement (absent = the guard throws). */
  fsStat?: (uri: { fsPath: string }) => { size: number };
  /** FIX-10: `context.extension` seen by activate() (default: a valid packaged version). */
  extensionContext?: Record<string, unknown>;
};

/** The parts of the panel deps under test; captured from createPanel. */
type CapturedPanelDeps = {
  displayDefaults?(): unknown;
  persistDisplayMode?(kind: string, mode: string): void;
};

export type Harness = {
  activate(): void;
  updates: UpdateCall[];
  posts: Record<string, unknown>[];
  warnings: WarningCall[];
  infos: string[];
  errors: string[];
  /** Items passed to each showInformationMessage call (08-01). */
  infoItems: unknown[][];
  picks: Record<string, unknown>[][];
  usage: { name: string; data: unknown }[];
  logErrors: unknown[];
  loggerCalls: { sender: unknown; options: unknown }[];
  openDocs: { content?: string; language?: string }[];
  shownDocs: unknown[];
  /** The activate()-wired autoApproveSetting adapter (CR-01 regression seam). */
  autoApproveSetting: () => DurableAutoApproveSetting;
  /** The activate()-wired busy-send default adapter. */
  sendNowDefault: () => boolean;
  /** How many times the config listener re-pushed the busy-send default. */
  busySendModeChanges(): number;
  /** The `context.globalState` double activate() ran against. */
  globalState: MemoryState;
  /** The `context.workspaceState` Map activate() ran against. */
  workspaceState: Map<string, unknown>;
  /** The deps object activate() handed to createPanel. */
  panelDeps(): CapturedPanelDeps;
  /** Options passed to vscode.window.createTerminal by the auth adapter. */
  createdTerminals: Record<string, unknown>[];
  /** Names of terminals whose show() was called (reveal + focus recording). */
  terminalShows: string[];
  /** Commands routed through vscode.commands.executeCommand. */
  executedCommands: string[];
  /** The compiled extension module exports captured by the last activate(). */
  extension(): Record<string, unknown> | undefined;
  commands: Map<string, (...args: unknown[]) => unknown>;
  fireConfigChange(...sections: string[]): void;
  receive(msg: Record<string, unknown>): Promise<void>;
  lastView(view: string): Record<string, unknown> | undefined;
  flush(): Promise<void>;
};

export function createHarness(opts: HarnessOpts = {}): Harness {
  const updates: UpdateCall[] = [];
  const posts: Record<string, unknown>[] = [];
  const warnings: WarningCall[] = [];
  const infos: string[] = [];
  const infoItems: unknown[][] = [];
  const picks: Record<string, unknown>[][] = [];
  const usage: { name: string; data: unknown }[] = [];
  const errors: string[] = [];
  const logErrors: unknown[] = [];
  const loggerCalls: { sender: unknown; options: unknown }[] = [];
  const openDocs: { content?: string; language?: string }[] = [];
  const shownDocs: unknown[] = [];
  const createdTerminals: Record<string, unknown>[] = [];
  const terminalShows: string[] = [];
  const executedCommands: string[] = [];
  const commands = new Map<string, (...args: unknown[]) => unknown>();
  const providers = new Map<string, { resolveWebviewView(v: unknown): void }>();
  const configListeners: ((e: ConfigEvent) => void)[] = [];
  const pickSteps = [...(opts.pickSteps ?? [])];
  let receive: (raw: unknown) => void = () => {};

  const effectiveAgents = () =>
    opts.inspection?.workspaceFolderValue ??
    opts.inspection?.workspaceValue ??
    opts.inspection?.globalValue;

  const makeConfiguration = (resource?: unknown) => ({
    // Mirrors real section semantics: keys are relative to "schaltpult", so only
    // the exact section-relative name resolves (the CR-01 doubled-key guard).
    get: (key: string) =>
      key === "agents" ? effectiveAgents()
        : key === "autoApprovePermissions" ? opts.autoApprovePermissions
        : key === "busySendMode" ? opts.busySendMode
        : key === "responseReasoningDisplay" ? opts.responseReasoningDisplay
        : key === "responseToolCallDisplay" ? opts.responseToolCallDisplay
        : key === "logLevel" ? opts.logLevel
        : undefined,
    inspect: (key: string) =>
      key === "agents" ? { ...opts.inspection }
        : key === "autoApprovePermissions" ? opts.autoApproveInspection
        : undefined,
    update: async (section: string, value: unknown, target: unknown) => {
      updates.push({ resource, section, value, target });
    },
  });

  const outputChannel = () => ({
    appendLine: () => undefined,
    append: () => undefined,
    replace: () => undefined,
    clear: () => undefined,
    show: () => undefined,
    hide: () => undefined,
    dispose: () => undefined,
  });

  const vscodeApi: Record<string, unknown> = createVscodeApi({
    EventEmitter: class { event = () => ({ dispose: () => undefined }); fire() {} dispose() {} },
    ConfigurationTarget,
    Uri: {
      joinPath: (...args: unknown[]) => args[0],
      file: (p: string) => folderUri(p),
    },
    languages: { registerCodeActionsProvider: () => ({ dispose() {} }) },
    CodeActionKind: { QuickFix: "quickfix" },
    workspace: {
      registerFileSystemProvider: () => ({ dispose: () => undefined }),
      onDidCloseTextDocument: () => ({ dispose: () => undefined }),
      registerTextDocumentContentProvider: () => ({ dispose: () => undefined }),
      isTrusted: true,
      workspaceFolders: opts.workspaceFolders,
      getConfiguration: (_section: string, resource?: unknown) =>
        makeConfiguration(resource),
      onDidChangeConfiguration: (cb: (e: ConfigEvent) => void) => {
        configListeners.push(cb);
        return { dispose: () => undefined };
      },
      onDidChangeWorkspaceFolders: () => ({ dispose: () => undefined }),
      openTextDocument: async (o: { content?: string; language?: string }) => {
        openDocs.push(o);
        return { uri: folderUri(`untitled:doc-${openDocs.length}`) };
      },
      // The guard stays for un-configured use; WR-02 opts in a stat seam.
      fs: {
        stat: async (uri: { fsPath: string }) => {
          if (opts.fsStat === undefined) throw new Error("workspace.fs must not be touched");
          return opts.fsStat(uri);
        },
      },
    },
    env: {
      appName: "test-host-app",
      uriScheme: "vscode-test",
      appHost: "test",
      createTelemetryLogger: (sender: unknown, options: unknown) => {
        loggerCalls.push({ sender, options });
        return {
          logUsage: (name: string, data: unknown) => usage.push({ name, data }),
          logError: (nameOrError: unknown, data: unknown) =>
            logErrors.push({ nameOrError, data }),
        };
      },
    },
    window: {
      createOutputChannel: () => outputChannel(),
      createTreeView: () => ({ dispose: () => undefined, reveal: () => undefined, onDidCollapseElement: () => ({ dispose: () => undefined }), onDidExpandElement: () => ({ dispose: () => undefined }) }),
      registerWebviewPanelSerializer: () => ({ dispose: () => undefined }),
      registerWebviewViewProvider: (
        id: string,
        provider: { resolveWebviewView(v: unknown): void },
      ) => {
        providers.set(id, provider);
        return { dispose: () => undefined };
      },
      showWarningMessage: async (message: string, ...items: unknown[]) => {
        warnings.push({ message, items });
        opts.onWarning?.();
        return opts.warningResult;
      },
      showInformationMessage: async (text: string, ...items: unknown[]) => {
        infos.push(text);
        infoItems.push(items);
        if (opts.infoRejects) throw new Error("notification surface unavailable");
        return opts.infoResult;
      },
      showErrorMessage: async (text: string) => {
        errors.push(text);
        return undefined;
      },
      showTextDocument: async (doc: unknown) => {
        shownDocs.push(doc);
        return { document: doc };
      },
      showQuickPick: async (items: Record<string, unknown>[]) => {
        picks.push(items);
        const step = pickSteps.shift();
        return step === undefined ? undefined : step(items);
      },
      showWorkspaceFolderPick: async () => undefined,
      showOpenDialog: async () => opts.openDialog,
      createTerminal: (options: Record<string, unknown>) => {
        createdTerminals.push(options);
        return {
          exitStatus: undefined,
          show() {
            terminalShows.push(String(options.name));
          },
          dispose: () => undefined,
        };
      },
      onDidCloseTerminal: () => ({ dispose: () => undefined }),
    },
    commands: {
      registerCommand: (id: string, cb: (...args: unknown[]) => unknown) => {
        commands.set(id, cb);
        return { dispose: () => undefined };
      },
      executeCommand: async (id: string) => {
        executedCommands.push(id);
      },
    },
  });

  const globalState = memoryState();
  const workspaceState = new Map<string, unknown>();
  let capturedPanelDeps: CapturedPanelDeps = {};
  const context = {
    subscriptions: [] as unknown[],
    extensionUri: folderUri("/ext"),
    workspaceState,
    globalState,
    extension: opts.extensionContext ?? { packageJSON: { version: "0.0.0-test" } },
  };
  let autoApproveSetting: () => DurableAutoApproveSetting = () => ({ mode: "ask" });
  let sendNowDefault: () => boolean = () => false;
  let busySendModeChangeCalls = 0;
  let lastExtension: Record<string, unknown> | undefined;

  const webview = {
    options: undefined as unknown,
    html: "",
    asWebviewUri: (u: unknown) => ({ toString: () => String(u) }),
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
    visible: opts.panelVisible ?? false,
    onDidDispose: () => ({ dispose: () => undefined }),
    onDidChangeVisibility: () => ({ dispose: () => undefined }),
  };

  const activate = () => {
    const loaded = loadCompiledExtension<{
      activate(context: unknown): void;
      __autoApproveSettingForTest(): DurableAutoApproveSetting;
      __sendNowDefaultForTest(): boolean;
    }>({
      api: vscodeApi,
      context,
      intercept: ({ request, rest, origLoad }) => {
        if (request !== "./vscode/panel.js") return { matched: false };
        const real = origLoad(request, ...rest) as {
          createPanel(context: unknown, deps: typeof capturedPanelDeps): unknown;
        };
        return {
          matched: true,
          value: {
            ...real,
            createPanel(ctx: unknown, deps: typeof capturedPanelDeps) {
              capturedPanelDeps = deps;
              const handle = real.createPanel(ctx, deps) as { onBusySendModeChanged(): void };
              const original = handle.onBusySendModeChanged.bind(handle);
              handle.onBusySendModeChanged = () => {
                busySendModeChangeCalls++;
                original();
              };
              return handle;
            },
          },
        };
      },
    });
    lastExtension = loaded as Record<string, unknown>;
    autoApproveSetting = loaded.__autoApproveSettingForTest;
    sendNowDefault = loaded.__sendNowDefaultForTest;
    const provider = providers.get("schaltpult.chat.view");
    assert.ok(provider, "activate() must register the schaltpult.chat.view provider");
    provider.resolveWebviewView(view);
  };

  const flush = () =>
    new Promise<void>((r) => {
      setTimeout(r, 0);
    });

  const harness: Harness = {
    activate,
    updates,
    posts,
    warnings,
    infos,
    errors,
    infoItems,
    picks,
    usage,
    logErrors,
    loggerCalls,
    openDocs,
    shownDocs,
    createdTerminals,
    terminalShows,
    executedCommands,
    // Live read: the adapter is wired by activate(), which runs after this
    // literal is built — a bare shorthand would freeze the default.
    autoApproveSetting: () => autoApproveSetting(),
    sendNowDefault: () => sendNowDefault(),
    busySendModeChanges: () => busySendModeChangeCalls,
    globalState,
    workspaceState,
    panelDeps: () => capturedPanelDeps,
    commands,
    extension: () => lastExtension,
    fireConfigChange: (...sections: string[]) => {
      const set = new Set(sections);
      for (const cb of [...configListeners]) {
        cb({ affectsConfiguration: (s: string) => set.has(s) });
      }
    },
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
  return harness;
}

/** Fresh activated harness (helper — every test activates its own instance). */
export function activatedHarness(opts: HarnessOpts = {}): Harness {
  const h = createHarness(opts);
  h.activate();
  return h;
}


/** R05 (06.2-31): the literal-array form the typed host route submits. */
export const VALID_LITERAL = {
  name: "myagent",
  displayName: "",
  command: "my-agent",
  args: ["--acp"],
};

/** Opens the add form via the registered schaltpult.addAgent command. */
export async function openAddForm(h: Harness): Promise<void> {
  await h.commands.get("schaltpult.addAgent")!();
  await h.flush();
}
