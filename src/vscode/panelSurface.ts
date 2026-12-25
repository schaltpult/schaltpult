// The one chat surface's lifecycle: attach/detach, the CSP'd HTML shells, the
// webview view provider, the editor tab location wiring and reset-all's state
// clear. The SurfaceState record is owned by createPanel and shared by
// reference; the navigation flow is read through ctx.flow so it never goes
// stale.

import * as vscode from "vscode";
import { randomBytes } from "node:crypto";
import { CHAT_FOCUS_COMMAND } from "../wire/chatFocus.js";
import {
  RESET_CLEAR_STATE_FRAME,
  RESET_STATE_CLEARED_COMMAND,
  type ResetClearStateFrame,
  type WebviewStateClearResult,
} from "../wire/resetState.js";
import { parsePartialFormValues } from "../application/partialForms.js";
import { COMPOSER_MAX_PX, COMPOSER_MIN_PX } from "../wire/intentRules/limits.js";
import { cspMeta } from "../webview/csp.js";
import { PANEL_STYLES } from "../webview/styles.js";
import { adaptPanel, adaptView, type ChatSurface } from "./chatSurface.js";
import { chatBadgeFor } from "./chatBadge.js";
import {
  CHAT_PANEL_VIEW_TYPE,
  CHAT_LOCATION_STATE_KEY,
  createChatLocation,
} from "./chatLocation.js";
import { fieldsOf, isPlainObject } from "../util/guards.js";
import { ALLOWED_COMMANDS } from "../wire/intentValidator.js";
import { projectChatInteractions } from "../presentation/chatSemantics.js";
import { revealTargetOf, type PanelFlowState } from "../wire/panelState.js";
import type { HostMessage } from "../wire/protocol.js";
import type { PanelUiState } from "./panelTypes.js";
import type { createViewStateTracker } from "../wire/viewStateTracker.js";
import type { MessageCenter } from "../messages/messageCenter.js";
import type { AttentionController } from "../host/attentionController.js";
import type { ChatViewContext } from "../application/viewContext.js";
import type { PanelDeps } from "./panelTypes.js";

export type PanelSurfaceCtx = {
  readonly context: vscode.ExtensionContext;
  readonly deps: PanelDeps;
  readonly surface: SurfaceState;
  readonly uiState: PanelUiState;
  readonly viewState: ReturnType<typeof createViewStateTracker>;
  readonly messageCenter: MessageCenter;
  readonly viewContext: ChatViewContext;
  readonly attention: AttentionController;
  readonly panelViewId: string;
  /** The live flow record (createPanel reassigns it on every transition). */
  readonly flow: PanelFlowState;
  setFocusKey(on: boolean): void;
  setPopupKey(on: boolean): void;
  updateLoadOverlayKey(): void;
  post(frame: HostMessage): void;
  ui(): { view: string; chatId: string };
  focusedChatId(): string;
  focusChat(chatId: string): void;
  presentChild(chatId: string, childId: string): void;
  isDisplayedChild(chatId: string, childId: string): boolean;
  handleIntent(raw: Record<string, unknown>): Promise<void>;
};

/** The one chat surface and its lifecycle state. Shared by reference so readers
 * and writers always see the live values. */
export type SurfaceState = {
  /** THE chat surface — the sidebar view or the editor tab, never both. */
  view: ChatSurface | undefined;
  /** The attached surface's own listeners; dropped when it is retired. */
  surfaceListeners: vscode.Disposable[];
  /** A sidebar view retired by a move to the tab: if VS Code shows it again with no
   * tab around, it takes the chat back (its document is still alive). */
  dormantView: { surface: ChatSurface; listener: vscode.Disposable } | undefined;
  /** ResolveWebviewView implies a VISIBLE view; explicit
   * onDidChangeVisibility events update the hint afterwards. */
  viewVisibleHint: boolean;
  /** Reset-all: the outstanding webview-state clear awaiting its acknowledgement
   * on `surface`. */
  pendingStateClear: { nonce: string; done(): void; cancel(): void } | undefined;
};

const CHAT_TAB_TITLE = "Schaltpult Chat";

export function createPanelSurface(ctx: PanelSurfaceCtx) {
  const {
    context, deps, surface, uiState, viewState, messageCenter, viewContext, attention, panelViewId,
    setFocusKey, setPopupKey, updateLoadOverlayKey, post, ui, focusedChatId, focusChat, presentChild,
    isDisplayedChild, handleIntent,
  } = ctx;

  /** Reload replay (R4/R5): the chat view gets the full focusChat tail,
   * other views the tracked view stack (view + any overlay). No client
   * payload is read. */
  function replayCurrentView(): void {
    replayView();
    // The host-owned messages are not part of any view: the whole set follows it,
    // so a reload, a re-resolve or a return to the view shows exactly what is true.
    post({ t: "messages", list: messageCenter.snapshot({}) });
  }

  function replayView(): void {
    const focusedId = focusedChatId();
    if (
      ui().view === "show-chat" &&
      focusedId !== "" &&
      deps.registry.get(focusedId)
    ) {
      focusChat(focusedId);
      return;
    }
    // A reload during child display replays the child view + snapshot
    // through presentChild (zero RPCs).
    if (ui().view === "show-child" && ctx.flow.flow.t === "show-child") {
      presentChild(ctx.flow.flow.chatId, ctx.flow.flow.childId);
      return;
    }
    for (const message of viewState.replayStack()) post(message);
  }

  // --- HTML shell with CSP + nonce. ---

  function htmlShell(
    webview: vscode.Webview,
    extensionUri: vscode.Uri,
  ): string {
    const nonce = randomBytes(16).toString("hex");
    const scriptUri = webview.asWebviewUri(
      vscode.Uri.joinPath(extensionUri, "dist", "webview.js"),
    );
    return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy" content="${cspMeta(nonce)}">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>Schaltpult Chat</title>
<style nonce="${nonce}">${PANEL_STYLES}</style>
</head>
<body>
<div id="app"></div>
<script nonce="${nonce}" src="${scriptUri}"></script>
</body>
</html>`;
  }

  /** The sidebar view shown while the chat lives in a tab (a late or racing resolve):
   * one surface only, so it carries no chat. */
  function placeholderShell(): string {
    return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
</head>
<body><p style="padding:8px;font-family:var(--vscode-font-family);color:var(--vscode-descriptionForeground)">The chat is open in an editor tab.</p></body>
</html>`;
  }

  /** Drop the attached surface's listeners and settle what only it could answer. */
  function retireSurfaceListeners(): void {
    for (const listener of surface.surfaceListeners.splice(0)) listener.dispose();
    setFocusKey(false); // the next document reports its own focus
    surface.pendingStateClear?.cancel(); // its document is gone: no acknowledgement can arrive
  }

  function clearDormantView(): void {
    surface.dormantView?.listener.dispose();
    surface.dormantView = undefined;
  }

  /** The surface is gone (disposed): nothing to post to until another attaches. */
  function detachSurface(target: ChatSurface): void {
    if (surface.view !== target) return; // a retired surface's late dispose is inert
    retireSurfaceListeners();
    surface.view = undefined;
    // The document is gone; a later attach is a return-to-view.
    surface.viewVisibleHint = false;
    setPopupKey(false); // The webview (and its popups) is gone
    deps.setLoadOverlay?.(false); // No overlay without a webview
    attention?.evaluate();
  }

  /** Make `next` THE chat surface: HTML shell, per-surface listeners, replay. The one
   * path for the sidebar view's resolve, a new tab and a restored tab. */
  function attachSurface(next: ChatSurface, state: unknown): void {
    // Read the hint BEFORE forcing it. The first resolve is
    // silent (viewVisibleHint starts true); a re-resolve after a hide or a
    // document teardown is the real return-to-view path and arms the reveal.
    const wasVisible = surface.viewVisibleHint;
    const previous = surface.view;
    // A move changes the surface KIND; a re-resolve of the sidebar view is the same surface.
    const moved = previous !== undefined && previous.kind !== next.kind;
    // Resolving the sidebar view implies a visible view; a restored tab may sit in a background group.
    surface.viewVisibleHint = next.kind === "sidebar" || next.visible !== false;
    // A new document lands on the latest message, like any return-to-view.
    if (!wasVisible || moved) uiState.revealPending = true;
    // Belt 2: adopt a prior webview instance's persisted height when
    // no intent ever set the scalar (host scalar wins once set).
    const belt = fieldsOf(state).composerHeight;
    if (!uiState.composerHeightSet && typeof belt === "number" && Number.isFinite(belt)) {
      uiState.composerHeight = Math.min(COMPOSER_MAX_PX, Math.max(COMPOSER_MIN_PX, belt));
      uiState.composerHeightSet = true;
    }
    clearDormantView();
    retireSurfaceListeners();
    if (moved && previous !== undefined) {
      deps.log.debug(`panel: chat surface ${previous.kind} -> ${next.kind}`);
      previous.setBadge?.(undefined);
      // The old document (and its popups) died with the move; the overlay is
      // recomputed because the replay re-raises it in the new document.
      setPopupKey(false);
      updateLoadOverlayKey();
      if (previous.kind === "sidebar") {
        surface.dormantView = {
          surface: previous,
          listener: previous.onDidChangeVisibility(() => {
            if (previous.visible && !chatLocation.hasTab()) attachSurface(previous, undefined);
          }),
        };
      }
    }
    surface.view = next;
    next.setBadge?.(chatBadgeFor(messageCenter));
    next.webview.options = {
      enableScripts: true,
      localResourceRoots: [context.extensionUri],
    };
    next.webview.html = htmlShell(next.webview, context.extensionUri);
    const isCurrent = (): boolean => surface.view === next;
    surface.surfaceListeners.push(
      next.webview.onDidReceiveMessage((raw: unknown) => {
        if (!isCurrent()) return; // a retired surface's late message is inert
        if (!isPlainObject(raw) || typeof raw.command !== "string") return;
        if (raw.command === RESET_STATE_CLEARED_COMMAND) {
          if (surface.pendingStateClear !== undefined && raw.nonce === surface.pendingStateClear.nonce) surface.pendingStateClear.done();
          return;
        }
        if (raw.command === CHAT_FOCUS_COMMAND) {
          setFocusKey(raw.focused === true);
          return;
        }
        if (raw.command === "chat/partial-form") {
          const selection = viewContext.selection();
          const visible = ui();
          if (selection.kind !== "chat" || raw.chatId !== selection.chatId || raw.childId !== selection.childId || typeof raw.interactionId !== "string") return;
          if (visible.chatId !== selection.chatId || (selection.childId === undefined ? visible.view !== "show-chat" : visible.view !== "show-child" || !isDisplayedChild(selection.chatId, selection.childId))) return;
          if (Object.keys(raw).some((key) => !["command", "chatId", "childId", "interactionId", "values"].includes(key))) return;
          const card = projectChatInteractions(selection.chatId, deps.registry.get(selection.chatId)?.chat, selection.childId).interactions.find((i) => i.interactionId === raw.interactionId && i.kind === "elicitation" && i.mode === "form");
          if (!card) return;
          const parsed = parsePartialFormValues(raw.values);
          if (!parsed.ok) return;
          viewContext.setPartialForm({ kind: "present", chatId: selection.chatId, childId: selection.childId, interactionId: raw.interactionId, values: parsed.values });
          return;
        }
        if (!ALLOWED_COMMANDS.has(raw.command)) {
          deps.log.warn(
            `panel: dropped unknown webview message: ${String(raw.command)}`,
          );
          return;
        }
        void handleIntent(raw);
      }),
      next.onDidDispose(() => detachSurface(next)),
      next.onDidChangeVisibility(() => {
        if (!isCurrent()) return;
        const wasVisible = surface.viewVisibleHint;
        surface.viewVisibleHint = next.visible;
        if (!next.visible) setFocusKey(false); // a torn-down document sends no blur
        if (next.visible) {
          // Ops posted while hidden were dropped — re-showing must
          // replay a fresh snapshot, not leave a stale timeline.
          replayCurrentView();
          if (!wasVisible) {
            if (next.kind === "editor") {
              // An editor tab has no retainContextWhenHidden: its document is
              // destroyed on hide and reloads on show, so the reveal must wait
              // for the new document's `webview/ready` after its replay.
              uiState.revealPending = true;
            } else if (!uiState.revealPending) {
              // A RETAINED sidebar document takes the reveal after the replay.
              const target = revealTargetOf(ctx.flow.flow, true);
              if (target !== null) post({ t: "reveal", ...target });
            }
          }
        }
        attention?.evaluate(); // A hidden panel hides every chat
      }),
    );
    // Re-entry renders the current view (welcome default) — never blank.
    replayCurrentView();
    if (moved) attention?.evaluate();
  }

  // The tab's lifecycle and the remembered location live in chatLocation.ts.
  const chatLocation = createChatLocation({
    state: context.workspaceState,
    defaultLocation: deps.defaultChatLocation,
    setContext: (key, on) => vscode.commands.executeCommand("setContext", key, on),
    focusSidebar: () => vscode.commands.executeCommand(`${panelViewId}.focus`),
    sidebarVisible: () => surface.view?.kind === "sidebar" && surface.view.visible,
    createTab: ({ preserveFocus }) => {
      const stale = unrestoredTabs();
      const showOptions = preserveFocus
        ? { viewColumn: vscode.ViewColumn.Active, preserveFocus: true }
        : vscode.ViewColumn.Active;
      const tab = adoptTabChrome(vscode.window.createWebviewPanel(
        CHAT_PANEL_VIEW_TYPE,
        CHAT_TAB_TITLE,
        showOptions,
        { enableScripts: true, localResourceRoots: [context.extensionUri] },
      ));
      if (stale.length > 0) {
        vscode.window.tabGroups.close(stale, true).then(undefined, (error: unknown) =>
          deps.log.warn(`panel: could not close a stale chat tab: ${String(error)}`));
      }
      return tab;
    },
    attach: attachSurface,
    detach: detachSurface,
    log: deps.log,
  });
  context.subscriptions.push({ dispose: () => { clearDormantView(); chatLocation.dispose(); } });

  /** Chat tabs left by a window reload: VS Code restores a background tab only once it is
   * shown, so it has no panel yet. Called only while no tab is attached, so every chat tab
   * is such a leftover. (VS Code prefixes the view type in the tab input.) */
  function unrestoredTabs(): vscode.Tab[] {
    return vscode.window.tabGroups.all.flatMap((group) => group.tabs).filter((tab) =>
      tab.input instanceof vscode.TabInputWebview && tab.input.viewType.endsWith(CHAT_PANEL_VIEW_TYPE));
  }

  /** Title and icon of a tab (a restored panel has lost them). */
  function adoptTabChrome(panel: vscode.WebviewPanel): ChatSurface {
    panel.title = CHAT_TAB_TITLE;
    // A tab icon is an image, not a mask: `currentColor` would render black on dark themes.
    panel.iconPath = {
      light: vscode.Uri.joinPath(context.extensionUri, "media", "schaltpult-light.svg"),
      dark: vscode.Uri.joinPath(context.extensionUri, "media", "schaltpult-dark.svg"),
    };
    return adaptPanel(panel);
  }

  const provider: vscode.WebviewViewProvider = {
    resolveWebviewView(webviewView, resolveContext) {
      const sidebar = adaptView(webviewView);
      if (chatLocation.usesEditorDefault()) {
        // Resolving the Chat view hands the surface to a tab instead of the sidebar.
        // A remembered editor means VS Code did not restore the tab: the view then
        // appears by itself after the grace period, so the new tab takes no focus.
        void chatLocation.openInEditor({ focus: context.workspaceState.get(CHAT_LOCATION_STATE_KEY) === undefined });
      }
      if (chatLocation.hasTab()) {
        // One surface only: the chat lives in the tab, this view stays empty.
        webviewView.webview.options = { enableScripts: false };
        webviewView.webview.html = placeholderShell();
        return;
      }
      attachSurface(sidebar, resolveContext?.state);
    },
  };

  context.subscriptions.push(
    vscode.window.registerWebviewViewProvider(panelViewId, provider),
    vscode.window.registerWebviewPanelSerializer(CHAT_PANEL_VIEW_TYPE, {
      async deserializeWebviewPanel(restored, state) {
        chatLocation.adoptRestored(adoptTabChrome(restored), state);
      },
    }),
  );
  chatLocation.start();

  function clearWebviewState(timeoutMs: number): Promise<WebviewStateClearResult> {
    const target = surface.view;
    if (target === undefined || !surface.viewVisibleHint || target.visible === false) return Promise.resolve("unavailable");
    const nonce = randomBytes(8).toString("hex");
    return new Promise<WebviewStateClearResult>((resolve) => {
      const finish = (result: WebviewStateClearResult): void => {
        clearTimeout(timer);
        if (surface.pendingStateClear?.nonce === nonce) surface.pendingStateClear = undefined;
        resolve(result);
      };
      const timer = setTimeout(() => finish("timeout"), timeoutMs);
      surface.pendingStateClear = { nonce, done: () => finish("cleared"), cancel: () => finish("unavailable") };
      const frame: ResetClearStateFrame = { t: RESET_CLEAR_STATE_FRAME, nonce };
      Promise.resolve(target.webview.postMessage(frame)).then(
        (delivered) => { if (delivered === false) finish("unavailable"); },
        () => finish("unavailable"),
      );
    });
  }

  return { replayCurrentView, location: chatLocation, clearWebviewState };
}
