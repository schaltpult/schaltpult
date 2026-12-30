// The tab-private rejected-work slot and the restore/resume-ended flow: the
// rows a definite failure leaves, the present-first Restore handshake, the
// selection-title/ended surface and the tab's own restore status sentences.

import { localRestoreKey, raiseRestoreStatus, type RestoreOutcome } from "../messages/deliveryMessages.js";
import { SHARED_TERMS } from "../presentation/commandCopy.js";
import { cardById, chatTitleOf } from "./overviewLookup.js";
import type { ConnectionState } from "./reconnect.js";
import type { ReceiptsFeatureCtx, ReceiptViews, RejectedRow } from "./receipts.js";
import { forgetPendingAction } from "./resumeToken.js";

/** One slot row. The action id is behavior, the title and ordinal are copy. */
export type RejectedEntry = { chatId: string; actionId: string };

export type ReceiptSlotCtx = Pick<
  ReceiptsFeatureCtx,
  | "session"
  | "navigation"
  | "lastOverviewSnapshot"
  | "showEnded"
  | "disposeChatView"
  | "forgetRevision"
  | "setSelectionTitle"
  | "setDisplay"
  | "sessionStorage"
  | "bridge"
  | "composer"
  | "requestRootActivation"
  | "postToHost"
  | "localStatus"
> & {
  /** The views created by mount(). */
  views(): ReceiptViews;
  /** Release the delivery notice store of one ended owner. */
  endReceiptOwner(chatId: string | undefined): void;
};

export type ReceiptSlot = {
  rejectedTitleOf(chatId: string): string;
  rejectedSlotRows(): RejectedRow[];
  renderRejectedWork(): void;
  rememberRejected(chatId: string, actionId: string): void;
  forgetRejected(actionId: string): void;
  replaceRejected(entries: RejectedEntry[]): void;
  cancelRestore(): void;
  continueRestore(chatId: string, actionId: string): void;
  restoreRejected(chatId: string, actionId: string): void;
  applyRestored(chatId: string, actionId: string, text: string): void;
  showResumeEnded(chatId: string, title: string): void;
  pendingRestore(): { chatId: string; actionId: string } | undefined;
  resumeEndedTitle(): string | undefined;
  clearResumeEnded(): void;
  onConnectionState(state: ConnectionState): void;
};

export function createReceiptSlot(ctx: ReceiptSlotCtx): ReceiptSlot {
  /** Acceptance order across chats; the slot derives per-chat ordinals from it. */
  let rejectedEntries: RejectedEntry[] = [];
  /** §10.4 step 1: a present-first Restore waiting for its host-confirmed root. */
  let pendingRestore: { chatId: string; actionId: string } | undefined;
  /** The selected root ended while this tab was away. */
  let resumeEndedTitle: string | undefined;

  /** A row keeps the title it last resolved, so a root that leaves the
   * snapshot (stopped, ended) never degrades to an unnamed row. A live rename
   * still wins because the current snapshot is consulted first. */
  const rejectedTitles = new Map<string, string>();

  function rejectedTitleOf(chatId: string): string {
    const title = chatTitleOf(ctx.lastOverviewSnapshot(), chatId);
    if (title !== undefined) {
      rejectedTitles.set(chatId, title);
      return title;
    }
    return rejectedTitles.get(chatId) ?? SHARED_TERMS.fallbackChatTitle;
  }

  /** The ordinal is this chat's position in acceptance order; it
   * recomputes when a row leaves and the list never reorders. */
  function rejectedSlotRows(): RejectedRow[] {
    const counts = new Map<string, number>();
    for (const entry of rejectedEntries) counts.set(entry.chatId, (counts.get(entry.chatId) ?? 0) + 1);
    const seen = new Map<string, number>();
    return rejectedEntries.map(entry => {
      const sequence = (seen.get(entry.chatId) ?? 0) + 1;
      seen.set(entry.chatId, sequence);
      return {
        chatId: entry.chatId,
        actionId: entry.actionId,
        title: rejectedTitleOf(entry.chatId),
        sequence,
        count: counts.get(entry.chatId) ?? 1,
      };
    });
  }

  function renderRejectedWork(): void {
    ctx.views().renderRejected(rejectedSlotRows());
  }

  /** A kept definite failure is one new row; a repeated push frame is not. */
  function rememberRejected(chatId: string, actionId: string): void {
    if (rejectedEntries.some(entry => entry.actionId === actionId)) return;
    rejectedEntries = [...rejectedEntries, { chatId, actionId }];
    renderRejectedWork();
  }

  function forgetRejected(actionId: string): void {
    const next = rejectedEntries.filter(entry => entry.actionId !== actionId);
    if (next.length === rejectedEntries.length) return;
    rejectedEntries = next;
    renderRejectedWork();
  }

  function replaceRejected(entries: RejectedEntry[]): void {
    rejectedEntries = entries;
    renderRejectedWork();
  }

  /** A restore outcome only this tab can decide (its composer, its card list). */
  function announceLocalRestore(code: RestoreOutcome): void {
    const chatId = ctx.session.currentChatId;
    const key = localRestoreKey(chatId);
    ctx.localStatus.clear(key);
    raiseRestoreStatus(ctx.localStatus, key, chatId, code);
  }

  /** The waiting Restore is over: no later presentation may fire it. */
  function cancelRestore(): void {
    pendingRestore = undefined;
    ctx.views().clearRestoring?.();
  }

  /** Only the wait for the requested root is cancelled; its presentation keeps
   * the restore. A released activation or another root gives it up. */
  ctx.navigation.subscribe(change => {
    if (pendingRestore === undefined) return;
    if (change.kind === "released" || change.request.chatId !== pendingRestore.chatId) cancelRestore();
  });

  /** §10.4 step 2: one `receipt/restore` and nothing else. The renderer places
   * the text; a non-empty composer is never overwritten. */
  function continueRestore(chatId: string, actionId: string): void {
    pendingRestore = undefined;
    if (chatId !== ctx.session.currentChatId) {
      ctx.views().clearRestoring?.();
      return;
    }
    if ((ctx.composer.text(chatId) ?? "").length > 0) {
      ctx.views().clearRestoring?.();
      announceLocalRestore("restore.refused-draft");
      return;
    }
    ctx.postToHost({ command: "receipt/restore", chatId, actionId });
  }

  /** Restore never sends a prompt. The origin must be presented first;
   * a root that left the snapshot only explains itself (zero frames). */
  function restoreRejected(chatId: string, actionId: string): void {
    if (chatId === ctx.session.currentChatId) {
      continueRestore(chatId, actionId);
      return;
    }
    const snapshot = ctx.lastOverviewSnapshot();
    const card = snapshot === undefined ? undefined : cardById(snapshot.cards, chatId);
    if (card === undefined) {
      ctx.views().clearRestoring?.();
      announceLocalRestore("restore.origin-gone");
      return;
    }
    pendingRestore = { chatId, actionId };
    if (!ctx.requestRootActivation(chatId)) {
      pendingRestore = undefined;
      ctx.views().clearRestoring?.();
    }
  }

  /** §10.4 step 2: the host put the text back; it enters this tab's composer
   * with the caret at the end, the row leaves, and focus follows the gesture. */
  function applyRestored(chatId: string, actionId: string, text: string): void {
    pendingRestore = undefined;
    forgetRejected(actionId);
    forgetPendingAction(ctx.sessionStorage, actionId);
    if (chatId === ctx.session.currentChatId) {
      // The shared renderer fills an EMPTY composer only; a draft typed while
      // the frame was in flight is never overwritten.
      ctx.bridge.emit({ t: "prompt-error", chatId, reason: "restored", draft: text });
      ctx.composer.focusEnd();
    }
    ctx.views().clearRestoring?.();
  }

  /** The selected root ended while this tab was away.
   * The title is the host's; the surface is named once and never replaced by a
   * successor. */
  function showResumeEnded(chatId: string, title: string): void {
    resumeEndedTitle = title;
    rejectedTitles.set(chatId, title);
    const restoreFocus = ctx.showEnded(title);
    // The dead root's mount is disposed; retained work stays on #stopped-work.
    ctx.disposeChatView();
    const presented = ctx.session.currentChatId;
    if (presented !== undefined) ctx.forgetRevision(presented);
    // No root is presented: the title stays, the stop control does not.
    ctx.setSelectionTitle?.(title);
    ctx.setDisplay("stopped");
    ctx.endReceiptOwner(chatId);
    restoreFocus();
    // A present-first Restore can never be confirmed for an ended origin.
    if (pendingRestore?.chatId === chatId) {
      pendingRestore = undefined;
      ctx.views().clearRestoring?.();
      announceLocalRestore("restore.origin-ended");
    }
  }

  /** A Restore cannot finish while the connection is not live; the
   * row goes back to a plain row and stays in the slot. */
  function onConnectionState(state: ConnectionState): void {
    if (state !== "live" && pendingRestore !== undefined) cancelRestore();
  }

  return {
    rejectedTitleOf,
    rejectedSlotRows,
    renderRejectedWork,
    rememberRejected,
    forgetRejected,
    replaceRejected,
    cancelRestore,
    continueRestore,
    restoreRejected,
    applyRestored,
    showResumeEnded,
    pendingRestore: () => pendingRestore,
    resumeEndedTitle: () => resumeEndedTitle,
    clearResumeEnded: () => { resumeEndedTitle = undefined; },
    onConnectionState,
  };
}
