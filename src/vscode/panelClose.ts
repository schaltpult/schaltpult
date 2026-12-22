// The panel's close family out of createPanel: closeChat (idle-and-draft-free
// closes at once, otherwise the inline Stop/Keep card decides),
// confirmStopAndClose, doClose (the real teardown and the hand-off to a
// survivor or welcome) and dismissReplacement. The moved bodies are the
// pre-extraction text; closure access is destructured from `ctx` at the top of
// the factory. The close family owns no closure `let`: the panel-initiated
// close set is shared by reference with onChatState and the agent-management
// block, the navigation epoch is read live from `ctx.flow`.

import type { PanelDeps } from "./panelTypes.js";
import type { ChatAggregate } from "../chat/chatTypes.js";
import type { ChatRegistryEntry, ChatOpRouter } from "../chat/chatRegistry.js";
import type { StopCapture, createStopGuard } from "../application/stopGuard.js";
import type { SessionOptionsView, SlashCommandView } from "../domain/acpProjection.js";
import type { HostMessage } from "../wire/protocol.js";
import type { OverviewCoordinator } from "../agentOverview/coordinator.js";
import type { MessageCenter } from "../messages/messageCenter.js";
import type { StatusSink } from "../messages/deliveryMessages.js";
import type { ChatDisplayStore, FlowTransition, PanelFlowState } from "../wire/panelState.js";
import type { PanelViewName } from "../wire/intentValidator.js";
import type { createViewStateTracker } from "../wire/viewStateTracker.js";
import type { RecoveryState } from "./panelTypes.js";
import { closeWarningText } from "../presentation/backgroundText.js";
import { showChatFrame } from "../presentation/chatViewPresenter.js";
import { clearQueueForTeardown } from "../application/chatCommands.js";
import { errorSummary } from "../messages/boundary.js";
import {
  deliveryStatusKey,
  raiseStopCloseFailed,
  raiseStopStopped,
  raiseStopSuccessor,
  raiseStopSuccessorLauncher,
  stopStatusKey,
} from "../messages/deliveryMessages.js";

export type PanelCloseCtx = {
  readonly deps: PanelDeps;
  readonly stopGuard: ReturnType<typeof createStopGuard>;
  readonly coordinator: OverviewCoordinator;
  readonly recoveryState: RecoveryState;
  readonly display: ChatDisplayStore;
  readonly messageCenter: MessageCenter;
  readonly opRouter: ChatOpRouter;
  readonly statusSink: StatusSink;
  readonly STATUS_ID: "panel";
  readonly viewState: ReturnType<typeof createViewStateTracker>;
  readonly panelInitiatedClose: Set<string>;
  /** The live flow record (createPanel reassigns it on every transition). */
  readonly flow: PanelFlowState;
  /** The live composer height (createPanel's `let`). */
  readonly composerHeight: number;
  stopCaptureOf(chatId: string, entry: ChatRegistryEntry): StopCapture;
  ui(): { view: PanelViewName; chatId: string };
  focusedChatId(): string;
  applyFlow(transition: FlowTransition, expectEpoch?: number): boolean;
  post(frame: HostMessage): void;
  displayTitle(chatId: string, agentName: string): string;
  commandsOf(chatId: string | undefined, chat: ChatAggregate | undefined): SlashCommandView[] | null;
  optionsOf(chatId: string | undefined, chat: ChatAggregate | undefined): SessionOptionsView | null;
  favoritesOf(agentName: string): { modelFavorites?: Record<string, readonly string[]> };
  clearAttachmentMessages(chatId: string, kind?: "file" | "image"): void;
  logError(command: string, what: string, text: string): number;
  refreshWelcome(): void;
  focusChat(chatId: string): void;
  showWelcome(): void;
};

export function createPanelClose(ctx: PanelCloseCtx) {
  const {
    deps, stopGuard, coordinator, recoveryState, display, messageCenter, opRouter, statusSink, STATUS_ID,
    viewState, panelInitiatedClose, stopCaptureOf, ui, focusedChatId, applyFlow, post, displayTitle,
    commandsOf, optionsOf, favoritesOf, clearAttachmentMessages, logError, refreshWelcome, focusChat, showWelcome,
  } = ctx;

  function postCloseConfirm(capture: StopCapture): void {
    const text = closeWarningText(capture);
    post({ t: "close/confirm", chatId: capture.chatId, ...(text !== undefined ? { text } : {}) });
  }

  /** Close: immediate when idle, draft-free and without background work; otherwise the inline
   * chat-scoped Stop/Keep card decides. Never a global modal. */
  async function closeChat(chatId: string): Promise<void> {
    const entry = deps.registry.get(chatId);
    if (!entry) return;
    // One shared decision — identical repeats share it, changed
    // consequences renew it, and a no-work idle stop proceeds directly.
    const decision = stopGuard.request(stopCaptureOf(chatId, entry));
    if (decision.kind === "closing" || decision.kind === "stale") return;
    if (decision.kind === "safe") {
      stopGuard.beginClosing(chatId);
      try { await doClose(chatId); } finally { stopGuard.settle(chatId); }
      return;
    }
    // The coordinator remains the pending-confirmation façade.
    const verdict = coordinator.requestClose(chatId);
    if (verdict === "unknown" || verdict === "closing") { stopGuard.cancel(chatId); return; }
    if (verdict === "close-now") {
      stopGuard.beginClosing(chatId);
      try { await doClose(chatId); } finally { stopGuard.settle(chatId); }
      return;
    }
    if (ui().view === "welcome") refreshWelcome();
    else postCloseConfirm(decision.capture);
  }

  /** Close for real: registry close (cancel + teardown, exactly once), then
   * the focused chat hands focus to a survivor or returns to welcome. */
  /** §10.4 approval: consume the armed confirmation, mark Stopping, and run
   * the real teardown — the card action, the strip card, and the palette
   * stop all land here after the SAME requestClose guard. */
  async function confirmStopAndClose(chatId: string): Promise<void> {
    const entry = deps.registry.get(chatId);
    if (!entry) return;
    // Revalidate the LIVE consequences at confirmation; changed facts renew
    // the decision instead of applying a stale destructive action.
    const decision = stopGuard.confirm(stopCaptureOf(chatId, entry));
    if (decision.kind === "stale" || decision.kind === "closing") return;
    if (decision.kind === "renewed") {
      postCloseConfirm(decision.capture);
      return;
    }
    stopGuard.beginClosing(chatId);
    try {
      coordinator.beginStopping(chatId); // Stopping shown; repeats disabled
      await doClose(chatId); // settles the confirmation + retires
    } finally {
      stopGuard.settle(chatId);
    }
  }

  /** Overview/card "Keep": withdraw the pending stop decision only while it
   * still belongs to this chat, settle the confirmation and refresh the welcome
   * rows. Both Keep paths (the chat intent and the overview action) call this. */
  function cancelCloseDecision(chatId: string): void {
    if (coordinator.pendingCloseChatId() !== chatId) return;
    stopGuard.cancel(chatId);
    coordinator.settleCloseConfirmation(chatId);
    if (ui().view === "welcome") refreshWelcome();
  }

  async function doClose(chatId: string): Promise<void> {
    const genAtClose = coordinator.navigationGeneration(); // §7.4 race guard
    const survivor = coordinator.neighborAfter(chatId); // captured pre-close
    coordinator.settleCloseConfirmation(chatId);
    if (recoveryState.pendingNewSessionChatId === chatId) recoveryState.pendingNewSessionChatId = undefined;
    // A queued message is user text —
    // teardown clears it with a VISIBLE host notice (UI-SPEC §7 copy
    // verbatim), never a silent drop. Appended BEFORE the chat goes away so
    // the row is posted while the view still shows this chat.
    const closingChat = deps.registry.get(chatId)?.chat;
    const clearedAtClose = closingChat === undefined ? { cleared: 0, clearedNext: 0 } : clearQueueForTeardown(closingChat);
    const queuedAtClose = clearedAtClose.cleared;
    const nextAtClose = clearedAtClose.clearedNext;
    coordinator.retire(chatId);
    display.setAttachments(chatId, []); // Drafts die with the chat
    clearAttachmentMessages(chatId); // and so do their refusal messages
    messageCenter.clearScope({ kind: "chat", chatId }); // as does everything else the bar held for it
    opRouter.forget(chatId);
    const wasFocused = chatId === focusedChatId();
    if (wasFocused) {
      // Detach: registry.close (inside closeConversation below) removes
      // the entry and clears focus BEFORE its teardown await, so this chat's
      // own closed event cannot drive onChatState into showWelcome (which
      // bumps the epoch and would look like a newer flow to the guard below).
      deps.setTurnInProgress(false);
    }
    const e0 = ctx.flow.epoch;
    const titleAtClose = displayTitle(chatId, deps.registry.get(chatId)?.agentName ?? "");
    let teardownFailed = false;
    panelInitiatedClose.add(chatId); // doClose owns the post-close transition
    try {
      await deps.chatService.closeConversation(chatId); // registry close, exactly once
    } catch (error) {
      teardownFailed = true;
      // Report teardown failure honestly — never label a possibly
      // still-tracked process as successfully stopped.
      deps.log.error(`panel: stop-and-close teardown failed for ${chatId}: ${String(error)}`);
      raiseStopCloseFailed(statusSink, chatId, titleAtClose, {
        diagnosticRef: logError("stop-and-close", "teardown failed", errorSummary(error)),
      });
    } finally {
      panelInitiatedClose.delete(chatId);
    }
    // A chat/focus completing during the close await owns the view;
    // a stale continuation must not clobber the newer focus or post a stale
    // view/snapshot for the closed chat.
    if (ctx.flow.epoch !== e0) return; // stale continuation — drop
    if (!wasFocused) {
      if (ui().view === "welcome") refreshWelcome(); // rows drop the closed chat
      return;
    }
    // Next surviving card in creation order, else the
    // preceding survivor, else the Chat launcher state — unless a newer
    // user selection happened while the teardown was pending.
    const next = coordinator.selectAfterClose(chatId, genAtClose) ?? survivor;
    if (next !== undefined && ui().view !== "show-chat") {
      deps.registry.focus(next); // keep the focused flag on a survivor
    }
    // A closed chat keeps no delivery status; the stop outcome names the rest.
    statusSink.clear(deliveryStatusKey(STATUS_ID, chatId));
    // The stop outcome and successor sentence (4C), exactly where the web app's
    // server raises them. A failed teardown keeps its own warning instead.
    const announceClosed = (successorTitle: string | undefined): void => {
      if (teardownFailed) return;
      const key = stopStatusKey(STATUS_ID);
      statusSink.clear(key);
      if (queuedAtClose > 0 || nextAtClose > 0) {
        raiseStopStopped(statusSink, key, queuedAtClose, false, undefined, nextAtClose);
      } else if (successorTitle !== undefined) raiseStopSuccessor(statusSink, key, titleAtClose, successorTitle);
      else raiseStopSuccessorLauncher(statusSink, key, titleAtClose);
    };
    if (ui().view === "welcome") {
      refreshWelcome(); // rows re-render without the closed chat
      announceClosed(undefined);
      return;
    }
    const successor = next !== undefined && deps.registry.get(next) ? next : undefined;
    if (successor !== undefined) focusChat(successor);
    else showWelcome();
    announceClosed(successor === undefined ? undefined : displayTitle(successor, deps.registry.get(successor)?.agentName ?? ""));
  }

  function dismissReplacement(): void {
    // The cover records the covered chat; dismissal restores its view
    // with the full tail (zero RPC). A cover with no covered chat (opened
    // from welcome/consent with no focused chat) falls back to welcome.
    const applied = applyFlow({ t: "dismiss-cover" });
    const coveredId = applied ? ui().chatId : "";
    const owner = coveredId !== "" ? deps.registry.get(coveredId) : undefined;
    if (!owner) {
      showWelcome();
      return;
    }
    const anchor = display.anchorOf(coveredId);
    // The tracked view carries the full tail (draft/anchor/usage/
    // bannerTitle) so a reload replay from the dismissed state loses nothing.
    // Not posted live — the renderer already owns this view; replacement/dismiss
    // only toggles its overlay state.
    viewState.track(showChatFrame({
      chatId: coveredId,
      cwd: owner.cwd,
      draft: display.draftOf(coveredId) || null,
      anchorItemId: anchor?.anchorItemId ?? null,
      pinned: anchor?.pinned ?? false,
      usage: owner.chat.latestUsage() ?? null,
      bannerTitle: displayTitle(coveredId, owner.agentName),
      autoApprove: owner.chat.autoApprove() ?? false,
      availableCommands: commandsOf(coveredId, owner.chat),
      sessionOptions: optionsOf(coveredId, owner.chat),
      ...favoritesOf(owner.agentName),
      ...(display.isLoading(coveredId)
        ? { loadInProgress: true, loadLabel: display.loadLabelOf(coveredId) }
        : {}),
      composerHeight: ctx.composerHeight,
    }));
    const state = owner.chat.state();
    post({
      t: "replacement/dismiss",
      liveChatId: coveredId,
      phase: state.turn.phase,
      ready: state.lifecycle.phase === "ready",
    });
  }

  return { closeChat, confirmStopAndClose, cancelCloseDecision, doClose, dismissReplacement };
}
