// Bundled `vscode` API stub, extension loader with an explicit cache-bust list
// and a deactivate that restores the same list. Harnesses overlay their
// recording seams and pass module interceptors for the seams they fake.

import { bustRequireCache, createVscodeApi, loadWithVscodeStub } from "./vscodeStub.js";

/** One native Quick Pick presentation observed by a probe. */
export type QuickPickView = {
  title: string | undefined;
  items: Array<{ label: string; description: string | undefined; detail: string | undefined; methodId?: string }>;
};

/** One terminal launch observed by a probe (literal argv/env). */
export type TerminalLaunchView = {
  name: string;
  cwd: string;
  command: string;
  args: string[];
  env: Record<string, string>;
};

export type QuickPickResponder = (
  items: QuickPickView["items"],
  options: { title: string | undefined },
) => Promise<{ label: string; methodId?: string } | undefined>;

export type VscodeExtensionProbeOptions = {
  agentName: string;
  /** Catalog agents beyond the primary one. */
  agentNames: readonly string[];
  cwd: string;
  agentDefinitionCommand: string;
  defaultWorkingDirectory?: string;
  trusted: boolean;
  quickPick?: QuickPickResponder;
  openDialogResult?: string[];
  declineTerminal?: boolean;
  terminalCreateError?: string;
};

export type WebviewViewProviderLike = {
  resolveWebviewView(view: unknown, resolveContext: { state?: unknown }, token?: unknown): void;
};

export type VscodeExtensionProbe = {
  api: Record<string, unknown>;
  commands: Map<string, (...args: unknown[]) => unknown>;
  executedCommands: Array<{ command: string; args: unknown[] }>;
  logs: string[];
  quickPicks: QuickPickView[];
  windowMessages: string[];
  terminalLaunches: TerminalLaunchView[];
  terminalShows: string[];
  readonly webviewProvider: WebviewViewProviderLike | undefined;
  readonly setting: string | undefined;
  setSetting(value: string | undefined): void;
  setAgentDefinitionCommand(command: string): void;
  fireConfiguration(key: string): void;
  setWorkspaceFolders(paths: string[]): void;
  closeTerminal(exitCode: number | undefined): void;
};

export function createVscodeExtensionProbe(options: VscodeExtensionProbeOptions): VscodeExtensionProbe {
  const mutable = {
    setting: options.defaultWorkingDirectory,
    agentDefinitionCommand: options.agentDefinitionCommand,
    folders: [{ name: "ws", uri: { fsPath: options.cwd } }] as Array<{ name: string; uri: { fsPath: string } }>,
  };
  const commands = new Map<string, (...args: unknown[]) => unknown>();
  const executedCommands: Array<{ command: string; args: unknown[] }> = [];
  const logs: string[] = [];
  const quickPicks: QuickPickView[] = [];
  const windowMessages: string[] = [];
  const terminalLaunches: TerminalLaunchView[] = [];
  const terminalShows: string[] = [];
  const configListeners: Array<(e: { affectsConfiguration(key: string): boolean }) => void> = [];
  const workspaceFolderListeners: (() => void)[] = [];
  const closeTerminalListeners: Array<(terminal: { exitStatus: { code: number } | undefined; dispose(): void }) => void> = [];
  const terminals: Array<{ exitStatus: { code: number } | undefined; disposed: boolean; dispose(): void }> = [];
  let webviewProvider: WebviewViewProviderLike | undefined;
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

  const api: Record<string, unknown> = createVscodeApi({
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
      isTrusted: options.trusted,
      get workspaceFolders() {
        return mutable.folders;
      },
      getConfiguration: () => ({
        get: (key: string) => (key === "agents"
          ? Object.fromEntries(options.agentNames.map((n) => [n, { command: mutable.agentDefinitionCommand, args: [] }]))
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
        if (options.terminalCreateError !== undefined) throw new Error(options.terminalCreateError);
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
        provider: WebviewViewProviderLike,
      ) => {
        if (id === "schaltpult-sessions") webviewProvider = provider;
        return disposable;
      },
      showWarningMessage: async (message: string, ...rest: unknown[]) => {
        windowMessages.push(message);
        // The review of a terminal sign-in's added arguments and variables.
        return rest.includes("Run in terminal") && options.declineTerminal !== true ? "Run in terminal" : undefined;
      },
      showErrorMessage: async (message: string) => {
        windowMessages.push(message);
        return undefined;
      },
      showInformationMessage: async (message: string) => {
        windowMessages.push(message);
        return undefined;
      },
      showQuickPick: async (rawItems: unknown[], quickPickOptions: { title?: string }) => {
        const items = (rawItems as Array<{ label: string; description?: string; detail?: string; methodId?: string }>).map((i) => ({
          label: i.label,
          description: i.description,
          detail: i.detail,
          ...(i.methodId !== undefined ? { methodId: i.methodId } : {}),
        }));
        quickPicks.push({ title: quickPickOptions?.title, items });
        const answer = options.quickPick !== undefined
          ? await options.quickPick(items, { title: quickPickOptions?.title })
          : undefined;
        if (answer === undefined) return undefined;
        return (rawItems as Array<{ label: string; methodId?: string }>).find((i) =>
          i.methodId !== undefined && answer.methodId !== undefined
            ? i.methodId === answer.methodId
            : i.label === answer.label);
      },
      showWorkspaceFolderPick: async () => undefined,
      showOpenDialog: async () =>
        options.openDialogResult?.map((fsPath) => ({ fsPath, toString: () => `file://${fsPath}` })),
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
  });

  return {
    api,
    commands,
    executedCommands,
    logs,
    quickPicks,
    windowMessages,
    terminalLaunches,
    terminalShows,
    get webviewProvider() {
      return webviewProvider;
    },
    get setting() {
      return mutable.setting;
    },
    setSetting: (value) => {
      mutable.setting = value;
    },
    setAgentDefinitionCommand: (command) => {
      mutable.agentDefinitionCommand = command;
    },
    fireConfiguration: (key) => {
      for (const fn of [...configListeners]) fn({ affectsConfiguration: (k) => k === key });
    },
    setWorkspaceFolders: (paths) => {
      mutable.folders = paths.map((p) => ({ name: p, uri: { fsPath: p } }));
      for (const fn of [...workspaceFolderListeners]) fn();
    },
    closeTerminal: (exitCode) => {
      const terminal = terminals[terminals.length - 1];
      if (terminal === undefined) return;
      terminal.exitStatus = exitCode === undefined ? undefined : { code: exitCode };
      for (const fn of [...closeTerminalListeners]) fn(terminal);
    },
  };
}

export type ExtModule = {
  activate(context: unknown): void;
  deactivate(): Thenable<void>;
  __chatInitializeForTest?(): (agentName: string, peer: unknown) => Promise<unknown>;
};

export type ModuleInterceptContext = {
  request: string;
  rest: unknown[];
  parent: { filename?: string } | undefined;
  srcDir: string;
  thisArg: unknown;
  origLoad: (...args: unknown[]) => unknown;
};

export type ModuleInterceptResult = { matched: true; value: unknown } | { matched: false };

export type LoadedExtension = {
  activate(context: unknown): void;
  deactivate(): Promise<void>;
  readonly module: ExtModule | undefined;
};

/** Load `extensionPath` against `api`, busting exactly `bust` before and after.
 *  `intercept` sees every unresolved request while activate() runs. */
export function loadExtension(options: {
  api: Record<string, unknown>;
  bust: readonly string[];
  extensionPath: string;
  srcDir: string;
  intercept?: (ctx: ModuleInterceptContext) => ModuleInterceptResult;
}): LoadedExtension {
  let ext: ExtModule | undefined;
  return {
    activate(context: unknown): void {
      loadWithVscodeStub({
        api: options.api,
        bust: options.bust,
        intercept: ({ request, rest, origLoad, thisArg }) => {
          if (options.intercept === undefined) return { matched: false };
          const parent = rest[0] as { filename?: string } | undefined;
          return options.intercept({
            request,
            rest,
            parent,
            srcDir: options.srcDir,
            thisArg,
            origLoad: origLoad as (...args: unknown[]) => unknown,
          });
        },
      }, () => {
        // eslint-disable-next-line @typescript-eslint/no-var-requires
        ext = require(options.extensionPath) as ExtModule;
        ext.activate(context);
      });
    },
    async deactivate(): Promise<void> {
      if (ext !== undefined) await ext.deactivate();
      bustRequireCache(options.bust);
      ext = undefined;
    },
    get module() {
      return ext;
    },
  };
}
