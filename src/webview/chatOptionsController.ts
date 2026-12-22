// The options panel and status bar controller out of mountChatView: the
// session-options surface, optimistic picks, favorite intents and field
// failures. Reads the live favorites/background lets through port getters.

import { buildPanelLite, buildStatusBar, updateStatusBarControls, updateStatusBarStats, type StatusBarState } from "./statusBar.js";
import { LEGACY_MODE_OPTION_ID } from "../domain/acpProjection.js";
import type { FieldRef } from "../messages/model.js";
import type { InteractionCapabilities } from "./interactionForms.js";
import type { createChatViewState } from "./chatViewState.js";
import type { MessageBarHandle } from "./messageView.js";
import type { ChatHeaderHandle } from "./chatHeader.js";

export type ChatOptionsControllerPort = {
  readonly viewState: ReturnType<typeof createChatViewState>;
  readonly capabilities: InteractionCapabilities;
  readonly messages: MessageBarHandle;
  readonly ownBar: boolean;
  emit(command: string, extra?: Record<string, unknown>): void;
  composerUpdate(): void;
  findIdOr(id: string): HTMLElement | undefined;
  /** Live closure lets, read through getters (never copied at construction). */
  getFavorites(): Record<string, readonly string[]>;
  header: ChatHeaderHandle;
};

export function createChatOptionsController(port: ChatOptionsControllerPort) {
  const {
    viewState, capabilities, messages, ownBar, emit, composerUpdate, findIdOr,
    getFavorites, header,
  } = port;

function statusBarState(): StatusBarState {
  return {
    sessionOptions: viewState.session.sessionOptions,
    usage: viewState.session.currentUsage,
    pendingPicks: viewState.session.pendingPicks,
    favorites: getFavorites(),
    sessionControls: capabilities.sessionOptions !== false,
    presentation: capabilities.presentation,
    // A ready session with no advertised options is a final
    // state, not a pending one — the refreshed bar renders nothing for it.
    sessionReady: viewState.session.sessionReady,
    backgroundText: header.backgroundText(),
  };
}

function renderStatusBarDom(): HTMLElement {
  return buildStatusBar(statusBarState(), statusBarCallbacks());
}

function statusBarCallbacks() {
  return {
    onSelect: (configId: string, value: string) => applyOptimisticPick(configId, value),
    onToggleFavorite: (configId: string, value: string, favorite: boolean) =>
      emitFavoriteIntent(configId, value, favorite),
    onOpenOptions: () => openOptionsPanel(),
    onOpenBackground: (opener: HTMLElement) => header.toggleBackgroundList(opener),
    markerFor: (field: FieldRef) => messages.markerFor(field),
  };
}

/** A new favorite intent from this chat re-emits the render before the host
 * answers; the host clears the prior failure on the same intent (4B). */
function emitFavoriteIntent(configId: string, value: string, favorite: boolean): void {
  refreshStatusBar();
  if (viewState.session.optionsPanelOpen) updateOptionsView();
  emit("chat/option-favorite", { chatId: viewState.session.currentChatId, configId, value, favorite });
}

/** Optimistic apply — host stays authoritative; option-error clears the picks
 * and rolls the view back (existing path). */
function applyOptimisticPick(configId: string, value: string): void {
  viewState.session.pendingPicks[configId] = value;
  emit("chat/option-select", { chatId: viewState.session.currentChatId, configId, value });
  refreshStatusBar();
  if (viewState.session.optionsPanelOpen) updateOptionsView();
}

/** Patch the bar in place: picker identity, focus and open lists survive
 * metadata pushes; structural changes rebuild. */
function refreshStatusBar(): void {
  const existing = findIdOr("status-bar");
  if (existing) updateStatusBarControls(existing, statusBarState(), statusBarCallbacks());
}

/** Usage-only refresh: update values/text in place so focus and in-progress
 * picker interaction survive mid-turn session-meta pushes. */
function refreshStatusBarStats(): void {
  const existing = findIdOr("status-bar");
  if (existing) updateStatusBarStats(existing, viewState.session.currentUsage);
}

/** Authoritative wins: a pending pick whose value the host now reports is
 * confirmed; other picks stay pending until their own push or an error. */
function reconcilePendingPicks(): void {
  for (const configId of Object.keys(viewState.session.pendingPicks)) {
    const allowed = allowedValuesFor(configId);
    // Stale pick: its option (or the picked value) vanished from the push.
    if (allowed === null || !allowed.values.includes(viewState.session.pendingPicks[configId])) {
      delete viewState.session.pendingPicks[configId];
      continue;
    }
    const current = allowed.current;
    if (current !== undefined && current === viewState.session.pendingPicks[configId]) delete viewState.session.pendingPicks[configId];
  }
}

/** The values a configId may take in the latest host push (null when the
 * option no longer exists). */
function allowedValuesFor(configId: string): { values: string[]; current?: string } | null {
  if (viewState.session.sessionOptions?.source === "configOptions") {
    const option = viewState.session.sessionOptions.options.find((o) => o.id === configId);
    return option === undefined ? null : { values: option.values.map((v) => v.value), current: option.currentValue };
  }
  if (viewState.session.sessionOptions?.source === "modes" && configId === LEGACY_MODE_OPTION_ID) {
    return { values: viewState.session.sessionOptions.available.map((m) => m.id), current: viewState.session.sessionOptions.currentId ?? undefined };
  }
  return null;
}

function openOptionsPanel(): void {
  if (capabilities.sessionOptions === false) return; // no session-controls surface
  if (buildPanelLite(viewState.session.sessionOptions).blocks.length === 0) return;
  viewState.session.optionsPanelOpen = true;
  emit("chat/popup-state", { chatId: viewState.session.currentChatId, open: true });
  composerUpdate(); // the composer's Escape ladder must see the open panel
  mountOptionsPanel();
}

/** Closing the panel retires its option and favorite failures. The VS Code host does it
 * on `chat/popup-state`; that command never reaches a server, so a mount inside the
 * web app asks the server to withdraw them. */
function retireFieldFailures(): void {
  if (ownBar) return;
  for (const message of messages.entries()) {
    if (message.owner !== "host") continue;
    if (message.code !== "option.rejected" && message.code !== "favorite.not-saved") continue;
    if (message.scope.kind !== "field" || message.scope.chatId !== viewState.session.currentChatId) continue;
    emit("message/dismiss", { key: message.key });
  }
}

function closeOptionsPanel(): void {
  if (!viewState.session.optionsPanelOpen) return;
  viewState.session.optionsPanelOpen = false;
  viewState.session.pendingPicks = {};
  emit("chat/popup-state", { chatId: viewState.session.currentChatId, open: false });
  retireFieldFailures();
  composerUpdate(); // the composer's Escape ladder must see the closed panel
  unmountOptionsPanel();
  refreshStatusBar(); // the bar's favorite carrier clears with the panel
  findIdOr("options-opener")?.focus(); // focus restoration to the opener chip
}

/** The panel overlays the timeline surface; the timeline keeps
 * receiving host pushes underneath (CSS-hidden, DOM intact). */
function mountOptionsPanel(): void {
  const timeline = findIdOr("timeline");
  const view = viewState.session.optionsView;
  if (view === null) return;
  if (timeline && timeline.style) timeline.style.display = view.isOpen ? "none" : "";
  if (view.isOpen || !timeline) return;
  const host = (timeline as { parentElement?: HTMLElement }).parentElement ?? findIdOr("app");
  host?.insertBefore(view.root, timeline);
  timeline.style.display = "none";
  view.open();
  updateOptionsView();
  // Focus the dialog container (never the Model input, whose
  // focus would pre-open the filter list) so Tab enters the panel and its
  // Escape handler is reachable from the opener path.
  view.root.focus();
  // A burst under display:none must not snap or cue a
  // detached reader — the control ignores updates until the panel closes.
  viewState.handles.jumpToLatest?.setSuppressed(true);
}

function unmountOptionsPanel(): void {
  const timeline = findIdOr("timeline");
  if (timeline && timeline.style) timeline.style.display = "";
  viewState.session.optionsView?.close();
  // Re-derive from live geometry once the timeline is laid out again.
  viewState.handles.jumpToLatest?.setSuppressed(false);
  viewState.handles.timelineView?.refreshViewport();
}

/** Place or withdraw the picker markers a message change affects (and the open panel's). */
function refreshFieldMarkers(): void {
  refreshStatusBar();
  if (viewState.session.optionsPanelOpen) updateOptionsView();
}

function updateOptionsView(): void {
  viewState.session.optionsView?.update({
    sessionOptions: viewState.session.sessionOptions, pendingPicks: viewState.session.pendingPicks, autoApprove: viewState.interactions.autoApprove, favorites: getFavorites(),
  });
}

  return {
    statusBarState,
    renderStatusBarDom,
    statusBarCallbacks,
    emitFavoriteIntent,
    applyOptimisticPick,
    refreshStatusBar,
    refreshStatusBarStats,
    reconcilePendingPicks,
    allowedValuesFor,
    openOptionsPanel,
    retireFieldFailures,
    closeOptionsPanel,
    mountOptionsPanel,
    unmountOptionsPanel,
    refreshFieldMarkers,
    updateOptionsView,
  };
}
