// The panel's close family out of createPanel: closeChat (idle-and-draft-free
// closes at once, otherwise the inline Stop/Keep card decides),
// confirmStopAndClose and doClose (the real teardown and the hand-off to a
// survivor or welcome). The moved bodies are the
// pre-extraction text; closure access is destructured from `ctx` at the top of
// the factory. The close family owns no closure `let`: the panel-initiated
// close set is shared by reference with onChatState and the agent-management
// block, the navigation epoch is read live from `ctx.flow`.

import type { PanelDeps } from "./panelTypes.js";
import type { ChatRegistryEntry, ChatOpRouter } from "../chat/chatRegistry.js";
import type { StopCapture, createStopGuard } from "../application/stopGuard.js";
import type { HostMessage } from "../wire/protocol.js";
import type { OverviewCoordinator } from "../agentOverview/coordinator.js";
import type { StatusSink } from "../messages/deliveryMessages.js";
import type { ChatDisplayStore, PanelFlowState } from "../wire/panelState.js";
import type { PanelViewName } from "../wire/intentValidator.js";
import type { RecoveryState } from "./panelTypes.js";
import { closeWarningText } from "../presentation/backgroundText.js";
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
  readonly opRouter: ChatOpRouter;
  readonly statusSink: StatusSink;
  readonly STATUS_ID: "panel";
  readonly panelInitiatedClose: Set<string>;
  /** The live flow record (createPanel reassigns it on every transition). */
  readonly flow: PanelFlowState;
  stopCaptureOf(chatId: string, entry: ChatRegistryEntry): StopCapture;
  ui(): { view: PanelViewName; chatId: string };
  focusedChatId(): string;
  post(frame: HostMessage): void;
  displayTitle(chatId: string, agentName: string): string;
  clearAttachmentMessages(chatId: string, kind?: "file" | "image"): void;
  logError(command: string, what: string, text: string): number;
  refreshWelcome(): void;
  focusChat(chatId: string): void;
  showWelcome(): void;
};

type RetiredChat = { title: string; cleared: number; clearedNext: number; failed: boolean };

export function createPanelClose(ctx: PanelCloseCtx) {
  const {
    deps, stopGuard, coordinator, recoveryState, display, opRouter, statusSink, STATUS_ID,
    panelInitiatedClose, stopCaptureOf, ui, focusedChatId, post, displayTitle,
    clearAttachmentMessages, logError, refreshWelcome, focusChat, showWelcome,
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
    if (verdict !== "confirm") { stopGuard.cancel(chatId); return; }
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

  /** Ends one chat for good: its presentation facts, its queue and its agent
   * work. Every way to close a chat in this panel comes through here. A failed
   * teardown is shown at the chat and returned, never thrown. */
  async function retireChat(chatId: string): Promise<RetiredChat> {
    const entry = deps.registry.get(chatId);
    const title = displayTitle(chatId, entry?.agentName ?? "");
    coordinator.settleCloseConfirmation(chatId);
    if (recoveryState.pendingNewSessionChatId === chatId) recoveryState.pendingNewSessionChatId = undefined;
    // A queued message is user text: teardown clears it with a visible notice,
    // before the chat goes away.
    const dropped = entry === undefined ? { cleared: 0, clearedNext: 0 } : clearQueueForTeardown(entry.chat);
    coordinator.retire(chatId);
    display.setAttachments(chatId, []); // Drafts die with the chat
    clearAttachmentMessages(chatId); // and so do their refusal messages
    opRouter.forget(chatId);
    // The registry removes the entry and clears focus before its teardown
    // await, so this chat's own closed event cannot reset the key.
    if (chatId === focusedChatId()) deps.setTurnInProgress(false);
    panelInitiatedClose.add(chatId); // the caller owns the transition after the close
    try {
      await deps.chatService.closeConversation(chatId); // registry close, exactly once
      return { title, ...dropped, failed: false };
    } catch (error) {
      // Never label a possibly still-tracked process as successfully stopped.
      deps.log.error(`panel: stop-and-close teardown failed for ${chatId}: ${errorSummary(error)}`);
      raiseStopCloseFailed(statusSink, chatId, title, {
        diagnosticRef: logError("stop-and-close", "teardown failed", errorSummary(error)),
      });
      return { title, ...dropped, failed: true };
    } finally {
      panelInitiatedClose.delete(chatId);
    }
  }

  /** Closes every chat of a removed agent. One that does not stop does not keep the others open. */
  async function retireChats(chatIds: readonly string[]): Promise<{ failed: string[] }> {
    const failed: string[] = [];
    let cleared = 0;
    let clearedNext = 0;
    for (const chatId of chatIds) {
      stopGuard.beginClosing(chatId);
      try {
        const retired = await retireChat(chatId);
        if (retired.failed) failed.push(chatId);
        cleared += retired.cleared;
        clearedNext += retired.clearedNext;
      } finally {
        stopGuard.settle(chatId);
      }
    }
    if (cleared > 0 || clearedNext > 0) {
      const key = stopStatusKey(STATUS_ID);
      statusSink.clear(key);
      raiseStopStopped(statusSink, key, cleared, false, undefined, clearedNext);
    }
    return { failed };
  }

  async function doClose(chatId: string): Promise<void> {
    const genAtClose = coordinator.navigationGeneration(); // §7.4 race guard
    const survivor = coordinator.neighborAfter(chatId); // captured pre-close
    const wasFocused = chatId === focusedChatId();
    const e0 = ctx.flow.epoch;
    const closed = await retireChat(chatId);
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
      if (closed.failed) return;
      const key = stopStatusKey(STATUS_ID);
      statusSink.clear(key);
      if (closed.cleared > 0 || closed.clearedNext > 0) {
        raiseStopStopped(statusSink, key, closed.cleared, false, undefined, closed.clearedNext);
      } else if (successorTitle !== undefined) raiseStopSuccessor(statusSink, key, closed.title, successorTitle);
      else raiseStopSuccessorLauncher(statusSink, key, closed.title);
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

  return { closeChat, confirmStopAndClose, cancelCloseDecision, retireChats };
}
