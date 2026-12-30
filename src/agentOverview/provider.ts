// The third native view — a WebviewViewProvider
// adapter owning the overview document's nonce'd CSP shell and gating EVERY
// inbound message through validateOverviewIntent before any coordinator
// call. Host→overview traffic is snapshot-only
// ({ t: "overview", snapshot }); readiness and visibility restore each
// replay a FRESH host snapshot — belt 2: the persisted
// WebviewViewResolveContext.state is never trusted to have preserved a live
// document (retainContextWhenHidden: false), so replay beats belief. The
// provider holds no conversation ownership: disposing it closes nothing.

import { SHARED_TERMS } from "../presentation/commandCopy.js";
import { describeUiCommand, logRefusedCommand } from "../wire/intentTrace.js";
import * as vscode from "vscode";
import { createHtmlShell } from "../host/webviewHtml.js";
import { validateOverviewIntent } from "./overviewIntentValidator.js";
import { assertUnhandled } from "../protocol/intentSurface.js";
import type { OverviewSnapshot } from "./contract.js";
import { OVERVIEW_STYLES } from "../webview/overviewStyles.js";
import type { Log } from "../util/log.js";

export const OVERVIEW_VIEW_ID = "schaltpult.overview.view";

export type OverviewProviderDeps = {
  extensionUri: vscode.Uri;
  /** Coordinator snapshot stream — delivers the current snapshot
   * immediately and on every equality-deduped publication. */
  subscribe(callback: (snapshot: OverviewSnapshot) => void): () => void;
  /** Fresh snapshot on demand (readiness/visibility replay). */
  snapshot(): OverviewSnapshot;
  /** Open-chat membership for the §11.4 validator gate. */
  openChatIds(): readonly string[];
  /** Chats the shared recovery authority currently offers
   * a confirmed Restart for — the validator's narrow bridge fact. */
  restartOfferedChatIds(): readonly string[];
  /** Announced-child membership per open root — the
   * child-intent gate fact (from the read seam). */
  childIdsByChat?(): Record<string, readonly string[]>;
  /** Validated child-targeted intents (dispatched host-side). */
  childIntents?: {
    select(chatId: string, childId: string): void;
    toggleExpand(chatId: string, childId: string): void;
    /** Idle-group disclosure toggle. */
    toggleIdleGroup?(chatId: string, childId: string): void;
    cancel(chatId: string, childId: string): void;
  };
  /** §7.1 activation: coordinator activation + Chat reveal (extension.ts
   * injects panel.activateChat + the Chat view focus command — never a
   * second selection authority). */
  activate(chatId: string): void;
  /** §14.4 belt 2: mirror the renderer's local-UI state into a keybinding
   * context key (extension.ts) so the global Escape binding yields while
   * overview-local UI is open. */
  setLocalUiOpen?(open: boolean): void;
  /** The relocated card/view-title actions, already
   * host-validated and revalidated inside the panel/coordinator. */
  actions: {
    start(fromChatId?: string): void;
    find(): void;
    nextInput(): void;
    rename(chatId: string, title: string): void;
    pin(chatId: string, pinned: boolean): void;
    markUnread(chatId: string): void;
    markAllRead(): void;
    cancelTurn(chatId: string): void;
    /** Arm the shared host-owned Restart confirmation for the named
     * chat (the SAME conversationRecovery lease — never a second
     * process service) and reveal its real confirmation surface. */
    restartRequest(chatId: string): void;
    closeRequest(chatId: string): void;
    closeConfirm(chatId: string): void;
    closeCancel(chatId: string): void;
  };
  /** Did this chat close a moment ago? Its late commands are expected. */
  closedRecently?(chatId: string): boolean;
  log: Log;
};

type OverviewProviderHandle = {
  provider: vscode.WebviewViewProvider;
  dispose(): void;
};

export function createOverviewProvider(
  deps: OverviewProviderDeps,
): OverviewProviderHandle {
  const htmlShell = createHtmlShell(vscode);
  let view: vscode.WebviewView | undefined;
  let visible = false;

  function post(snapshot: OverviewSnapshot): void {
    // Hidden or absent view: post nothing — resolve/visibility-restore each
    // replay a fresh snapshot (never a stale cached one).
    if (view === undefined || !visible) return;
    // §8.2: keep a compact attention count on the
    // collapsed view's description where the API supports it — same counts
    // as the body, textually understandable.
    const needs = snapshot.counts.needsInput ?? 0;
    const withDescription = view as { description?: string };
    if ("description" in withDescription) {
      withDescription.description = needs > 0 ? SHARED_TERMS.counts.needsInput({ count: needs }) : "";
    }
    void view.webview.postMessage({ t: "overview", snapshot });
  }

  const unsubscribe = deps.subscribe(post);

  const provider: vscode.WebviewViewProvider = {
    resolveWebviewView(webviewView, resolveContext, token) {
      if (token?.isCancellationRequested) return;
      visible = webviewView.visible !== false; // resolution normally implies visible; never force it
      // Belt 2: the overview persists no host scalar; the renderer's
      // own persisted state is not authority — a malformed shape is dropped
      // loudly and a fresh snapshot is replayed regardless.
      const belt = resolveContext?.state;
      if (belt !== undefined && typeof belt !== "object") {
        deps.log.warn("overview: discarded malformed persisted view state");
      }
      const isNew = view !== webviewView;
      view = webviewView;
      webviewView.webview.options = {
        enableScripts: true,
        localResourceRoots: [deps.extensionUri],
      };
      webviewView.webview.html = htmlShell({
        webview: webviewView.webview,
        extensionUri: deps.extensionUri,
        scriptSegments: ["dist", "src", "webview", "agentOverview.js"],
        title: SHARED_TERMS.panels.chats,
        styles: OVERVIEW_STYLES,
      });
      if (isNew) {
        webviewView.webview.onDidReceiveMessage((raw: unknown) => {
          if (view !== webviewView) return; // a replaced document owns nothing
          const verdict = validateOverviewIntent(raw, {
            openChatIds: deps.openChatIds(),
            restartOfferedChatIds: deps.restartOfferedChatIds(),
            childIdsByChat: deps.childIdsByChat?.() ?? {},
          });
          if (!verdict.accepted) {
            logRefusedCommand(deps.log, "overview: dropped inbound message", raw, verdict.reason, deps.closedRecently ?? (() => false));
            return;
          }
          const intent = verdict.intent;
          const trace = describeUiCommand(intent);
          if (trace !== undefined) deps.log.debug(trace);
          switch (intent.command) {
            case "overview/ready":
              // Fresh snapshot ONLY — no unread acknowledgement, no
              // agent RPC, no Chat DOM rebuild.
              post(deps.snapshot());
              return;
            case "overview/activate":
              deps.activate(intent.chatId);
              return;
            case "overview/local-ui":
              deps.setLocalUiOpen?.(intent.open);
              return;
            case "overview/find":
              deps.actions.find();
              return;
            case "overview/start":
              deps.actions.start(intent.chatId);
              return;
            case "overview/next-input":
              deps.actions.nextInput();
              return;
            case "overview/rename":
              deps.actions.rename(intent.chatId, intent.title);
              return;
            case "overview/pin":
              deps.actions.pin(intent.chatId, intent.pinned);
              return;
            case "overview/mark-unread":
              deps.actions.markUnread(intent.chatId);
              return;
            case "overview/mark-all-read":
              deps.actions.markAllRead();
              return;
            case "overview/cancel-turn":
              deps.actions.cancelTurn(intent.chatId);
              return;
            case "overview/restart-request":
              deps.actions.restartRequest(intent.chatId);
              return;
            case "overview/close-request":
              deps.actions.closeRequest(intent.chatId);
              return;
            case "overview/close-confirm":
              deps.actions.closeConfirm(intent.chatId);
              return;
            case "overview/close-cancel":
              deps.actions.closeCancel(intent.chatId);
              return;
            case "overview/select-child":
              deps.childIntents?.select(intent.chatId, intent.childId);
              return;
            case "overview/toggle-expand":
              deps.childIntents?.toggleExpand(intent.chatId, intent.childId);
              return;
            case "overview/toggle-idle-group":
              deps.childIntents?.toggleIdleGroup?.(intent.chatId, intent.childId);
              return;
            case "overview/child-cancel":
              deps.childIntents?.cancel(intent.chatId, intent.childId);
              return;
            default:
              assertUnhandled(intent);
          }
        });
        webviewView.onDidDispose(() => {
          if (view !== webviewView) return; // late disposal of a replaced document
          view = undefined; // §11.1: no conversation ownership is affected
          visible = false;
          deps.setLocalUiOpen?.(false); // never leave the global Escape gate stuck
        });
        webviewView.onDidChangeVisibility(() => {
          if (view !== webviewView) return;
          visible = webviewView.visible;
          if (!webviewView.visible) deps.setLocalUiOpen?.(false);
          if (webviewView.visible) post(deps.snapshot());
        });
      }
      // Re-entry never shows a blank document — replay the current state.
      post(deps.snapshot());
    },
  };

  return {
    provider,
    dispose: unsubscribe,
  };
}
