// Stub vscode surfaces for the panel harness: the memento, the WebviewView /
// WebviewPanel surface pair, and the vscode API overlay over the shared base.
import { createVscodeApi } from "../vscodeStub.js";
import type { HostHarness, LoadHostPanelOptions, StubMemento, StubSurface } from "./types.js";

/** A workspaceState stand-in with the real `get`/`update` shape. */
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

export type SurfaceHost = {
  posts: Record<string, unknown>[];
  observePost(message: Record<string, unknown>): void;
  onReceive(callback: (raw: unknown) => void): void;
};

/** One host stub exposing BOTH the WebviewView and the WebviewPanel surface. */
export function createSurface(
  kind: "sidebar" | "editor",
  host: SurfaceHost,
): { api: Record<string, unknown>; stub: StubSurface } {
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
      host.posts.push(m);
      surfacePosts.push(m);
      host.observePost(m);
      return true;
    },
    onDidReceiveMessage: (cb: (raw: unknown) => void) => {
      received.add(cb);
      everReceived.push(cb);
      host.onReceive(cb);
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
      await new Promise(r => setTimeout(r, 0));
      await new Promise(r => setTimeout(r, 0));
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

export class StubTabInputWebview {
  constructor(readonly viewType: string) {}
}

export type PanelSerializer = {
  deserializeWebviewPanel(panel: unknown, state: unknown): Promise<void>;
};

export type PanelVscodeState = {
  opts: LoadHostPanelOptions | undefined;
  posts: Record<string, unknown>[];
  observePost: (message: Record<string, unknown>) => void;
  onReceive: (callback: (raw: unknown) => void) => void;
  providers: Map<string, { resolveWebviewView(v: unknown, context?: { state?: unknown }): void }>;
  tabs: StubSurface[];
  editorTabs: { input: unknown }[];
  closedTabs: unknown[];
  tabRequests: HostHarness["tabRequests"];
  commandCalls: HostHarness["commandCalls"];
  contextKeys: HostHarness["contextKeys"];
  infoMessages: HostHarness["infoMessages"];
  quickPicks: unknown[][];
  uriParseCalls: string[];
  getUriParseImpl(): (input: string) => { scheme: string; toString(): string };
  statCalls: string[];
  readFileCalls: string[];
  getNextStat(): { size: number } | Error;
  getNextReadFile(): Uint8Array | Error;
  getTabCreationError(): Error | undefined;
  setTabCreationError(error: Error | undefined): void;
  getSerializer(): PanelSerializer | undefined;
  setSerializer(serializer: PanelSerializer | undefined): void;
};

/** The panel tests' vscode namespace: the shared base plus their recorders. */
export function createPanelVscodeApi(state: PanelVscodeState): Record<string, unknown> {
  const { opts } = state;
  return createVscodeApi({
    Uri: {
      joinPath: () => ({ toString: () => "" }),
      // Mirrors vscode.Uri.file().toString(): file scheme + encoded segments.
      file: (path: string) => ({
        toString: () =>
          "file://" +
          path.replace(/\\/g, "/").split("/").map(encodeURIComponent).join("/"),
      }),
      parse: (input: string) => {
        state.uriParseCalls.push(input);
        return state.getUriParseImpl()(input);
      },
    },
    workspace: {
      fs: {
        stat: async (uri: unknown) => {
          state.statCalls.push(String(uri));
          const next = state.getNextStat();
          if (next instanceof Error) throw next;
          return next;
        },
        readFile: async (uri: unknown) => {
          state.readFileCalls.push(String(uri));
          const next = state.getNextReadFile();
          if (next instanceof Error) throw next;
          return next;
        },
      },
    },
    window: {
      registerWebviewViewProvider: (
        id: string,
        p: { resolveWebviewView(v: unknown, context?: { state?: unknown }): void },
      ) => {
        state.providers.set(id, p);
        return { dispose: () => undefined };
      },
      showInformationMessage: async (message: string, ...items: unknown[]) => {
        state.infoMessages.push({ message, items });
        return opts?.showInformationMessage?.(message, items as string[]) ?? undefined;
      },
      createWebviewPanel: (viewType: string, title: string, viewColumn: unknown, options: unknown) => {
        state.tabRequests.push({ viewType, title, viewColumn, options });
        const error = state.getTabCreationError();
        if (error !== undefined) {
          state.setTabCreationError(undefined);
          throw error;
        }
        const { api, stub } = createSurface("editor", state);
        stub.title = title;
        stub.options = options;
        state.tabs.push(stub);
        return api;
      },
      tabGroups: {
        all: [{ tabs: state.editorTabs }],
        close: async (closing: unknown[]) => { state.closedTabs.push(...closing); return true; },
      },
      registerWebviewPanelSerializer: (
        _viewType: string,
        s: PanelSerializer,
      ) => {
        state.setSerializer(s);
        return { dispose: () => undefined };
      },
      showQuickPick: async (items: unknown[]) => {
        state.quickPicks.push(items);
        return typeof opts?.pickResult === "function" ? opts.pickResult() : opts?.pickResult;
      },
    },
    ViewColumn: { Active: -1, Beside: -2 },
    TabInputWebview: StubTabInputWebview,
    commands: {
      registerCommand: () => ({ dispose: () => undefined }),
      executeCommand: async (command: string, ...args: unknown[]) => {
        state.commandCalls.push({ command, args });
        if (command === "setContext") state.contextKeys.push({ key: String(args[0]), value: args[1] });
        return undefined;
      },
    },
  });
}
