// Receipt delivery state: the tab's pending composer sends, the uncertain
// notice per chat, the delivery/unconfirmed sentences and the base-install
// bookkeeping for the receipts push.

import {
  localDeliveryKey,
  localUnconfirmedKey,
  raiseDeliveryAccepted,
  raiseDeliveryNotAccepted,
  raiseDeliveryUnconfirmed,
  type StatusSink,
} from "../messages/deliveryMessages.js";
import type { ClientCommand } from "../wire/clientCommands.js";
import type { HostMessage } from "../wire/protocol.js";
import type { LocalHostMessage } from "./commandBridge.js";
import type { KeyValueStore, MessageSurface } from "./ports.js";
import type { ReceiptViews } from "./receipts.js";
import { forgetPendingAction } from "./resumeToken.js";
import type { ViewSessionState } from "./viewSessionState.js";

export type ReceiptOutcome = "accepted" | "sent" | "failed" | "uncertain";

/** The one validation of a receipt outcome (frames and resume pushes). */
export function isReceiptOutcome(value: unknown): value is ReceiptOutcome {
  return value === "accepted" || value === "sent" || value === "failed" || value === "uncertain";
}

export type ReceiptDeliveryCtx = {
  /** The window's one message bar. */
  readonly messages: Pick<MessageSurface, "entries" | "clear">;
  readonly localStatus: StatusSink;
  readonly session: Pick<ViewSessionState, "selection" | "currentChatId">;
  readonly sessionStorage: KeyValueStore;
  postToHost(message: ClientCommand): void;
  deliverLocal(message: LocalHostMessage): void;
  /** The views created by mount(). */
  views(): ReceiptViews;
  /** The composer text of the send's own chat. */
  composerText(chatId: string): string;
};

export type ReceiptDelivery = {
  takePending(chatId: string, actionId: string): { chatId: string; actionId: string; text: string; lost: boolean } | undefined;
  pendingChatOf(actionId: string): string | undefined;
  beginEpisode(chatId: string | undefined, wasLive: boolean): void;
  beginReceiptEpisode(): void;
  deliveryCount(): number;
  renderDeliveryNotice(): void;
  clearLocalReceipt(chatId: string): void;
  addUncertain(chatId: string, actionId: string): void;
  clearUncertain(): void;
  endReceiptOwner(chatId: string | undefined): void;
  settleComposerPending(chatId: string, actionId: string): boolean;
  settleComposerUncertain(chatId: string, actionId: string): boolean;
  settleComposerReceipt(chatId: string, actionId: string, outcome: ReceiptOutcome): boolean;
  settleUnconfirmedSend(actionId: string): void;
  settleSent(chatId: string, actionId: string): void;
  noteSend(chatId: string | undefined, actionId: string, text: string | undefined): void;
  onSocketClosed(): void;
  noteInstall(): void;
  resetForConnection(): void;
  isInstalled(): boolean;
  queueReceipts(message: Extract<HostMessage, { t: "receipts" }>): void;
  takeQueuedReceipts(): Extract<HostMessage, { t: "receipts" }> | undefined;
};

export function createReceiptDelivery(ctx: ReceiptDeliveryCtx): ReceiptDelivery {
  /** Unacknowledged uncertain action ids per chat: the §9.3 notice count. */
  const uncertainActions = new Map<string, Set<string>>();
  /** The root the current episode started with. */
  let episodeChatId: string | undefined;
  /** A push may arrive before this connection installed a base. */
  let connectionInstalled = false;
  let queued: Extract<HostMessage, { t: "receipts" }> | undefined;

  /** The pending composer submissions, one per chat — correlated by the action id
   * this tab minted in postToHost, never by a count of pending submissions.
   * Memory only: text must never reach browser storage. `lost`: the loss of the
   * connection has been reported for that id. */
  const composerPending = new Map<string, { chatId: string; actionId: string; text: string; lost: boolean }>();

  /** Forget the send and return it; undefined when it is not the pending one. */
  function takePending(chatId: string, actionId: string) {
    const pending = composerPending.get(chatId);
    if (pending?.actionId !== actionId) return undefined;
    composerPending.delete(chatId);
    return pending;
  }
  const pendingChatOf = (actionId: string): string | undefined =>
    [...composerPending.values()].find(pending => pending.actionId === actionId)?.chatId;

  /** A base install re-projects the delivery notice; the `Sending…` entry is
   * the host's (it settles it with the receipt). */
  function beginReceiptEpisode(): void {
    renderDeliveryNotice();
  }

  /** Only the presented root owns a notice. */
  function deliveryCount(): number {
    const chatId = ctx.session.currentChatId;
    return chatId === undefined ? 0 : uncertainActions.get(chatId)?.size ?? 0;
  }

  /** Zero hides the notice: no placeholder and no reserved space. */
  function renderDeliveryNotice(): void {
    ctx.views().renderDelivery(deliveryCount());
  }

  /** The receipt sentences replace one another: a settled outcome withdraws
   * the lost-round-trip sentence too (they shared the old one status line). */
  function clearLocalReceipt(chatId: string): void {
    ctx.localStatus.clear(localDeliveryKey(chatId));
    ctx.localStatus.clear(localUnconfirmedKey(chatId));
  }

  function addUncertain(chatId: string, actionId: string): void {
    const uncertain = uncertainActions.get(chatId) ?? new Set<string>();
    uncertain.add(actionId);
    uncertainActions.set(chatId, uncertain);
  }

  function clearUncertain(): void {
    uncertainActions.clear();
  }

  function endReceiptOwner(chatId: string | undefined): void {
    if (chatId === undefined) return;
    uncertainActions.delete(chatId);
    clearLocalReceipt(chatId);
    renderDeliveryNotice();
  }

  /** Settle the pending composer without a reservation: accepted only when
   * its text is still the submitted one. */
  function settleComposerPending(chatId: string, actionId: string): boolean {
    const pending = takePending(chatId, actionId);
    if (pending === undefined) return false;
    ctx.deliverLocal({
      t: "submission-state",
      chatId: pending.chatId,
      state: ctx.composerText(pending.chatId) === pending.text ? "accepted" : "refused",
    });
    return true;
  }

  /** The host's uncertain outcome withdraws the stale lost-round-trip sentence. */
  function settleComposerUncertain(chatId: string, actionId: string): boolean {
    if (!settleComposerPending(chatId, actionId)) return false;
    if (chatId === ctx.session.currentChatId) clearLocalReceipt(chatId);
    return true;
  }

  /** The one settlement of this tab's pending send for a receipt outcome — a
   * live `receipt` frame and a resumed `receipts` push both come here. */
  function settleComposerReceipt(chatId: string, actionId: string, outcome: ReceiptOutcome): boolean {
    if (outcome === "uncertain") return settleComposerUncertain(chatId, actionId);
    const pending = takePending(chatId, actionId);
    if (pending === undefined) return false;
    if (outcome === "failed") {
      ctx.deliverLocal({ t: "submission-state", chatId, state: "refused" });
      if (chatId === ctx.session.currentChatId) {
        const key = localDeliveryKey(chatId);
        clearLocalReceipt(chatId);
        raiseDeliveryNotAccepted(ctx.localStatus, key, chatId);
      }
      return true;
    }
    const unchanged = ctx.composerText(chatId) === pending.text;
    ctx.deliverLocal({ t: "submission-state", chatId, state: unchanged ? "accepted" : "refused" });
    // The host confirmed a round trip this tab had reported as lost. Only
    // this tab knows the composer still holds the exact text (4C).
    if (unchanged && chatId === ctx.session.currentChatId && (outcome === "sent" || pending.lost)) {
      const key = localDeliveryKey(chatId);
      clearLocalReceipt(chatId);
      raiseDeliveryAccepted(ctx.localStatus, key, chatId);
    }
    return true;
  }

  /** The outcome is settled and the host tombstones the record on the ack. */
  function settleUnconfirmedSend(actionId: string): void {
    const chatId = pendingChatOf(actionId);
    if (chatId !== undefined) settleComposerReceipt(chatId, actionId, "sent");
  }

  function settleSent(chatId: string, actionId: string): void {
    settleComposerReceipt(chatId, actionId, "sent");
    forgetPendingAction(ctx.sessionStorage, actionId);
    if (ctx.session.selection.kind === "present") ctx.postToHost({ command: "receipt/ack", chatId, actionId });
  }

  /** A push may arrive before this connection installed a base. */
  function noteInstall(): void {
    connectionInstalled = true;
  }

  /** The base install starts a new presentation episode when the
   * connection was not live or the presented root changed. */
  function beginEpisode(chatId: string | undefined, wasLive: boolean): void {
    if (!wasLive || chatId !== episodeChatId) {
      episodeChatId = chatId;
      beginReceiptEpisode();
    }
  }

  /** Correlate the renderer's pending send by
   * the action id this tab minted in postToHost. Memory only — the captured text
   * never reaches storage. A new send starts a fresh receipt episode. */
  function noteSend(chatId: string | undefined, actionId: string, text: string | undefined): void {
    if (chatId !== undefined && text !== undefined) {
      composerPending.set(chatId, { chatId, actionId, text, lost: false });
    }
  }

  /** A round trip lost with the connection is reported
   * once; the resumed receipt lookup settles it without replay. */
  function onSocketClosed(): void {
    // The host's own `Sending…` is no longer confirmable once the socket is
    // gone; the resumed push or lookup settles it (4C).
    const presented = ctx.session.currentChatId;
    for (const message of ctx.messages.entries()) {
      if (message.code !== "delivery.sending") continue;
      if (presented !== undefined && !(message.scope.kind === "chat" && message.scope.chatId === presented)) continue;
      ctx.messages.clear(message.key);
    }
    for (const pending of composerPending.values()) {
      if (pending.lost) continue;
      pending.lost = true;
      const pendingChatId = pending.chatId;
      ctx.deliverLocal({ t: "submission-state", chatId: pendingChatId, state: "unconfirmed" });
      // Only this tab knows the socket died mid-round-trip (4C).
      if (pendingChatId === ctx.session.currentChatId) {
        const key = localUnconfirmedKey(pendingChatId);
        ctx.localStatus.clear(key);
        raiseDeliveryUnconfirmed(ctx.localStatus, key, pendingChatId);
      }
    }
  }

  /** A fresh connection installs its own base before any receipt
   * sentence may be written. */
  function resetForConnection(): void {
    connectionInstalled = false;
  }

  return {
    takePending,
    pendingChatOf,
    beginEpisode,
    beginReceiptEpisode,
    deliveryCount,
    renderDeliveryNotice,
    clearLocalReceipt,
    addUncertain,
    clearUncertain,
    endReceiptOwner,
    settleComposerPending,
    settleComposerUncertain,
    settleComposerReceipt,
    settleUnconfirmedSend,
    settleSent,
    noteSend,
    onSocketClosed,
    noteInstall,
    resetForConnection,
    // The push frame handler in receipts.ts (the composition root) waits for
    // the base install before applying a queued push.
    isInstalled: () => connectionInstalled,
    queueReceipts: (message) => { queued = message; },
    takeQueuedReceipts: () => {
      const pending = queued;
      queued = undefined;
      return pending;
    },
  };
}
