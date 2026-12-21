// The one chat surface, whichever VS Code API hosts it: the sidebar WebviewView or
// the editor-tab WebviewPanel. The panel controller only sees this adapter, so a
// move between the two is "attach another surface", not a second code path.

import type * as vscode from "vscode";

export type ChatSurfaceKind = "sidebar" | "editor";

/** The view badge value (`WebviewView.badge`): error + warning message count. */
export type ChatBadge = { value: number; tooltip: string };

/** What the controller needs from a webview host. Listener registrations return a
 * disposable so a retired surface can drop them. */
export type ChatSurface = {
  readonly kind: ChatSurfaceKind;
  readonly webview: vscode.Webview;
  readonly visible: boolean;
  /** Bring the surface on screen. `preserveFocus` keeps keyboard focus where it is.
   * The tab keeps its column (no column is passed). */
  reveal(preserveFocus?: boolean): void;
  /** Close the surface (only meaningful for the tab; a sidebar view cannot be disposed). */
  dispose(): void;
  onDidDispose(listener: () => void): vscode.Disposable;
  onDidChangeVisibility(listener: () => void): vscode.Disposable;
  /** Sidebar views carry a badge; editor tabs have no such API. */
  setBadge?(badge: ChatBadge | undefined): void;
};

export function adaptView(view: vscode.WebviewView): ChatSurface {
  return {
    kind: "sidebar",
    webview: view.webview,
    get visible() { return view.visible; },
    reveal: (preserveFocus) => view.show(preserveFocus),
    dispose: () => undefined,
    onDidDispose: (listener) => view.onDidDispose(listener),
    onDidChangeVisibility: (listener) => view.onDidChangeVisibility(listener),
    setBadge: (badge) => { view.badge = badge; },
  };
}

export function adaptPanel(panel: vscode.WebviewPanel): ChatSurface {
  return {
    kind: "editor",
    webview: panel.webview,
    get visible() { return panel.visible; },
    reveal: (preserveFocus) => panel.reveal(undefined, preserveFocus),
    dispose: () => panel.dispose(),
    onDidDispose: (listener) => panel.onDidDispose(listener),
    // A panel reports visibility, column and focus changes through one event; only a
    // visibility flip may reach the controller (a replay on every focus change would
    // reset the transcript).
    onDidChangeVisibility: (listener) => {
      let last = panel.visible;
      return panel.onDidChangeViewState(() => {
        if (panel.visible === last) return;
        last = panel.visible;
        listener();
      });
    },
  };
}
