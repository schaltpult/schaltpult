// Shared fake WebviewView + cancellation token for provider suites. The
// structural casts the real `vscode` types would otherwise require live here.
import type { CancellationToken, WebviewView, WebviewViewProvider } from "vscode";

export type FakeWebviewView = ReturnType<typeof fakeWebviewView>;

export function fakeWebviewView(viewType: string) {
  const posts: Record<string, unknown>[] = [];
  const logs: string[] = [];
  let receive: (raw: unknown) => void = () => {};
  const disposeListeners: Array<() => void> = [];
  const visibilityListeners: Array<() => void> = [];
  const webview = {
    options: {} as Record<string, unknown>,
    html: "",
    cspSource: "",
    asWebviewUri: (u: unknown) => ({
      toString: () => `vscode-webview://${String((u as { toString(): string }).toString())}`,
    }),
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
    viewType,
    show: () => undefined,
    description: "",
    visible: true,
    onDidDispose: (cb: () => void) => {
      disposeListeners.push(cb);
      return { dispose: () => undefined };
    },
    onDidChangeVisibility: (cb: () => void) => {
      visibilityListeners.push(cb);
      return { dispose: () => undefined };
    },
  };
  return {
    view,
    posts,
    logs,
    receive: (raw: unknown) => receive(raw),
    html: () => webview.html,
    setVisible: (visible: boolean) => {
      view.visible = visible;
      for (const cb of visibilityListeners) cb();
    },
    disposeView: () => {
      for (const cb of disposeListeners) cb();
    },
  };
}

export function cancellationToken(cancelled = false): CancellationToken {
  return {
    isCancellationRequested: cancelled,
    onCancellationRequested: () => ({ dispose: () => undefined }),
  };
}

export function resolveView(
  provider: Pick<WebviewViewProvider, "resolveWebviewView">,
  fake: FakeWebviewView,
  state: unknown = {},
): void {
  provider.resolveWebviewView(fake.view as unknown as WebviewView, { state } as never, cancellationToken());
}
