// One shared `vscode` module stub and Module._load loader for the VS Code
// harnesses. Each harness used to patch Module._load with its own partial API
// and its own cache-bust list; a module it forgot to bust stayed bound to an
// earlier stub. The base below is the superset every provider/panel module may
// touch; harnesses overlay their recording seams and pass exact bust lists.

import { isAbsolute } from "node:path";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function mergeOverrides(base: Record<string, unknown>, overrides: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = { ...base };
  for (const [key, value] of Object.entries(overrides)) {
    const previous = base[key];
    if (isRecord(previous) && isRecord(value) && typeof value !== "function") {
      // Copy descriptors so getters over mutable harness state stay live.
      const merged: Record<string, unknown> = { ...previous };
      for (const member of Reflect.ownKeys(value)) {
        const descriptor = Object.getOwnPropertyDescriptor(value, member);
        if (descriptor !== undefined) Object.defineProperty(merged, member, descriptor);
      }
      out[key] = merged;
    } else {
      out[key] = value;
    }
  }
  return out;
}

/** The shared `vscode` namespace; `overrides` replaces top-level sections or
 *  merges their members one level deep. */
export function createVscodeApi(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  const base: Record<string, unknown> = {
    Uri: {
      file: (path: string) => ({
        scheme: "file",
        fsPath: path,
        path,
        toString: () => "file://" + path.replace(/\\/g, "/").split("/").map(encodeURIComponent).join("/"),
      }),
      parse: (input: string) => {
        const match = /^([a-zA-Z][a-zA-Z0-9+.-]*):\/\/(.*)$/.exec(input);
        return {
          scheme: match?.[1] ?? "",
          path: match?.[2] ?? input,
          toString: () => input,
        };
      },
      joinPath: (uri: { toString(): string } | string, ...parts: string[]) => ({
        toString: () => [uri, ...parts].map(String).join("/"),
      }),
    },
    workspace: {
      fs: {
        stat: async () => ({ size: 0 }),
        readFile: async () => new Uint8Array(0),
      },
      registerFileSystemProvider: () => ({ dispose() {} }),
      onDidCloseTextDocument: () => ({ dispose() {} }),
      registerTextDocumentContentProvider: () => ({ dispose() {} }),
      onDidChangeConfiguration: () => ({ dispose() {} }),
      onDidChangeWorkspaceFolders: () => ({ dispose() {} }),
      getConfiguration: () => ({
        get: () => undefined,
        inspect: () => undefined,
        update: async () => {},
      }),
      workspaceFolders: [],
      isTrusted: true,
    },
    window: {
      showInformationMessage: async () => undefined,
      showWarningMessage: async () => undefined,
      showErrorMessage: async () => undefined,
      showQuickPick: async () => undefined,
      showWorkspaceFolderPick: async () => undefined,
      showOpenDialog: async () => undefined,
      showTextDocument: async () => ({ document: {} }),
      createOutputChannel: () => ({ appendLine() {}, append() {}, show() {}, dispose() {} }),
      createTerminal: () => ({ exitStatus: undefined, show() {}, dispose() {} }),
      registerWebviewViewProvider: () => ({ dispose() {} }),
      registerWebviewPanelSerializer: () => ({ dispose() {} }),
      onDidCloseTerminal: () => ({ dispose() {} }),
      createTreeView: () => ({
        dispose() {},
        reveal() {},
        onDidCollapseElement: () => ({ dispose() {} }),
        onDidExpandElement: () => ({ dispose() {} }),
      }),
      tabGroups: { all: [], close: async () => true },
    },
    commands: {
      registerCommand: () => ({ dispose() {} }),
      executeCommand: async () => undefined,
    },
    env: {
      appName: "test",
      uriScheme: "vscode-test",
      appHost: "test",
      clipboard: { writeText: async () => {} },
      openExternal: async () => true,
      createTelemetryLogger: () => ({ logUsage() {}, logError() {} }),
    },
    ViewColumn: { Active: -1, Beside: -2, One: 1, Two: 2, Three: 3 },
    TabInputWebview: class {},
    EventEmitter: class {
      event = () => ({ dispose() {} });
      fire(): void {}
      dispose(): void {}
    },
    ThemeIcon: class {
      constructor(readonly id: string) {}
    },
    TreeItem: class {
      constructor(readonly label: string, readonly collapsibleState: number) {}
    },
    TreeItemCollapsibleState: { None: 0, Collapsed: 1, Expanded: 2 },
    ConfigurationTarget: { Global: 1, Workspace: 2, WorkspaceFolder: 3 },
    Position: class {},
    Selection: class {},
    Range: class {},
    languages: {
      registerCodeActionsProvider: () => ({ dispose() {} }),
    },
    CodeActionKind: { QuickFix: "quickfix" },
  };
  return mergeOverrides(base, overrides);
}

/** Delete require-cache entries matching any pattern: an absolute path, a path
 *  suffix, or a RegExp tested against the resolved key. */
export function bustRequireCache(patterns: readonly (string | RegExp)[]): void {
  const cache = require.cache as Record<string, unknown>;
  for (const key of Object.keys(cache)) {
    const matched = patterns.some(pattern =>
      pattern instanceof RegExp
        ? pattern.test(key)
        : isAbsolute(pattern)
          ? key === pattern
          : key.endsWith(pattern),
    );
    if (matched) delete cache[key];
  }
}

/** `getConfiguration` view over a plain mutable settings record. */
export function createSettingsConfiguration(settings: Record<string, unknown>): {
  get(key: string, fallback?: unknown): unknown;
  inspect(key: string): unknown;
  update(key: string, value: unknown): Promise<void>;
} {
  return {
    get: (key: string, fallback?: unknown) => (key in settings ? settings[key] : fallback),
    inspect: (key: string) => (key in settings ? settings[key] : undefined),
    update: async (key: string, value: unknown) => { settings[key] = value; },
  };
}

/** Full vscode namespace with no-op defaults; `settings` backs
 *  `workspace.getConfiguration` so tests can flip a value without restubbing. */
export function hostVscodeStub(
  overrides: Record<string, unknown> = {},
  settings: Record<string, unknown> = {},
): Record<string, unknown> {
  return createVscodeApi({
    workspace: { getConfiguration: () => createSettingsConfiguration(settings) },
    ...overrides,
  });
}

export type ModuleLoadInterceptor = (ctx: {
  request: string;
  rest: unknown[];
  origLoad: (...args: unknown[]) => unknown;
  thisArg: unknown;
}) => { matched: true; value: unknown } | { matched: false };

/** Bust the listed modules, install `vscode` -> `api` for the duration of
 *  `fn`, and restore Module._load in `finally`. */
export function loadWithVscodeStub<T>(
  options: { api: unknown; bust?: readonly (string | RegExp)[]; intercept?: ModuleLoadInterceptor },
  fn: () => T,
): T {
  const Module = require("node:module") as {
    _load: (this: unknown, request: string, ...rest: unknown[]) => unknown;
  };
  if (options.bust !== undefined) bustRequireCache(options.bust);
  const origLoad = Module._load;
  Module._load = function (this: unknown, request: string, ...rest: unknown[]) {
    if (request === "vscode") return options.api;
    if (options.intercept !== undefined) {
      const result = options.intercept({ request, rest, origLoad: origLoad as (...args: unknown[]) => unknown, thisArg: this });
      if (result.matched) return result.value;
    }
    return origLoad.apply(this, [request, ...rest] as never);
  } as typeof Module._load;
  try {
    return fn();
  } finally {
    Module._load = origLoad;
  }
}

/** The compiled extension's module graph: extension.js plus every src/vscode
 *  module that binds `vscode` at require time. */
export const EXTENSION_MODULE_PATTERNS: readonly RegExp[] = [
  /\/src\/extension\.js$/,
  /\/src\/vscode\//,
];

/** The compiled panel modules that bind `vscode` at require time. */
export const PANEL_MODULE_PATTERNS: readonly RegExp[] = [
  /\/src\/vscode\/panel\.js$/,
  /\/src\/vscode\/panelSurface\.js$/,
  /\/src\/vscode\/panelCommands\.js$/,
  /\/src\/vscode\/handlers\/composer\.js$/,
];

/** Bust the canonical extension module graph so the next require binds the
 *  current stub instead of an earlier test's. */
export function resetExtensionModules(): void {
  bustRequireCache(EXTENSION_MODULE_PATTERNS);
}

/** Require (and by default activate) the compiled extension under `api`,
 *  busting the canonical graph and any extra modules. */
export function loadCompiledExtension<T extends { activate(context: unknown): void }>(options: {
  api: Record<string, unknown>;
  context: unknown;
  bust?: readonly (string | RegExp)[];
  intercept?: ModuleLoadInterceptor;
  activate?: boolean;
  entry?: string;
}): T {
  let ext!: T;
  loadWithVscodeStub(
    {
      api: options.api,
      bust: [...EXTENSION_MODULE_PATTERNS, ...(options.bust ?? [])],
      intercept: options.intercept,
    },
    () => {
      ext = require(options.entry ?? require.resolve("../../src/extension.js")) as T;
      if (options.activate !== false) ext.activate(options.context);
    },
  );
  return ext;
}

/** Require the compiled panel module under `api` with the canonical panel
 *  graph busted, running `fn` inside the stub scope. */
export function withCompiledPanelModule<T>(
  options: {
    api: Record<string, unknown>;
    bust?: readonly (string | RegExp)[];
    intercept?: ModuleLoadInterceptor;
  },
  fn: (panelModule: { createPanel(context: unknown, deps: unknown): T }) => T,
): T {
  return loadWithVscodeStub(
    {
      api: options.api,
      bust: [...PANEL_MODULE_PATTERNS, ...(options.bust ?? [])],
      intercept: options.intercept,
    },
    () => fn(require(require.resolve("../../src/vscode/panel.js")) as { createPanel(context: unknown, deps: unknown): T }),
  );
}

export type VscodeStubBehavior = {
  warningAnswer?: string;
  openDialogResult?: { fsPath: string }[] | undefined;
  /** The clipboard write rejects (denied permission). */
  copyRejects?: boolean;
};

/** A recorded vscode namespace for extension suites: messages, registered and
 *  executed commands and the workspaceState map are observable. */
export function createVscodeStub(behavior: VscodeStubBehavior = {}) {
  const commands = new Map<string, (...args: unknown[]) => unknown>();
  const warnings: { message: string; buttons: string[] }[] = [];
  const infos: string[] = [];
  const errors: string[] = [];
  const executedCommands: { command: string; args: unknown[] }[] = [];
  const store = new Map<string, unknown>();
  const api = createVscodeApi({
    workspace: { workspaceFolders: undefined },
    env: {
      clipboard: {
        writeText: async () => {
          if (behavior.copyRejects === true) throw new Error("clipboard denied");
        },
      },
    },
    window: {
      showWarningMessage: async (message: string, ...buttons: string[]) => {
        warnings.push({ message, buttons });
        return behavior.warningAnswer;
      },
      showInformationMessage: async (message: string) => {
        infos.push(message);
        return undefined;
      },
      showErrorMessage: async (message: string) => {
        errors.push(message);
        return undefined;
      },
      showOpenDialog: async () => behavior.openDialogResult,
    },
    commands: {
      registerCommand: (id: string, cb: (...args: unknown[]) => unknown) => {
        commands.set(id, cb);
        return { dispose: () => undefined };
      },
      executeCommand: async (command: string, ...args: unknown[]) => {
        executedCommands.push({ command, args });
      },
    },
  });
  return {
    api,
    context: {
      subscriptions: [] as unknown[],
      extension: { id: "schaltpult-dev.schaltpult", packageJSON: { version: "0.0.0-test" } },
      workspaceState: {
        get: (key: string) => store.get(key),
        update: async (key: string, value: unknown) => void store.set(key, value),
      },
    },
    commands,
    warnings,
    infos,
    errors,
    executedCommands,
    store,
  };
}

