// 8F6: submission receipts, the rejected-work slot and the resume-ended
// surface out of main.ts. The moved bodies are the pre-split text; only
// module-scope reads became `ctx.*`. No module-scope mutable state.

import type { OverviewSnapshot } from "../../agentOverview/contract.js";
import { messageText } from "../../messages/catalog.js";
import {
  localDeliveryKey,
  localRestoreKey,
  localUnconfirmedKey,
  raiseDeliveryAccepted,
  raiseDeliveryFailed,
  raiseDeliveryNotAccepted,
  raiseDeliveryUnconfirmed,
  raiseRestoreStatus,
  type RestoreOutcome,
  type StatusSink,
} from "../../messages/deliveryMessages.js";
import type { Emitter } from "../../util/emitter.js";
import type { ChatDisplay } from "../ackGate.js";
import { framesOf, type ShellFrameHandler } from "../frameHandler.js";
import type { HostMessage } from "../../wire/protocol.js";
import { chatTitleOf } from "../overviewLookup.js";
import type { ConnectionState } from "../reconnect.js";
import { createReceiptViews, type RejectedRow, type ReceiptViews } from "../receiptViews.js";
import { forgetPendingAction, pendingActions } from "../resumeToken.js";
import { cardById, type ShellController } from "../shell.js";
import { isObjectLike } from "../../util/guards.js";
import type { ViewSessionState } from "../viewSessionState.js";
/** Reassigned shell state is read through functions so the call site sees the
 * live value. `receiptViews` is created by `mount()`; `bridge` is the shell's
 * one renderer emitter. */
export type ReceiptsFeatureCtx = {
  readonly shell: ShellController;
  
  readonly session: Pick<ViewSessionState, "selection" | "currentChatId">;lastOverviewSnapshot(): OverviewSnapshot | undefined;
  setDisplay(state: ChatDisplay): void;
  setSelectionTitle(title: string): void;
  postToHost(message: Record<string, unknown>): void;
  deliverLocal(message: Record<string, unknown>): void;
  requestRootActivation(chatId: string): void;
  disposeChatView(): void;
  forgetRevision(chatId: string): void;
  bridge: Emitter<[unknown]>;
  sessionStorage: Storage;
  /** The browser's own keyed messages (connection-free facts, 4C). */
  readonly localStatus: StatusSink;
};

type ReceiptsFrame = Extract<HostMessage, { t: "attachment-refused" | "receipts" | "receipt-absent" | "submission-refused" | "receipt-restored" | "receipt-restore-refused" | "receipt" }>;

export type ReceiptsFeature = {
  mount(): void;
  handleMessage(message: ReceiptsFrame): void;
  readonly frames: ReadonlyMap<string, ShellFrameHandler>;
  /** The base install: mark the connection installed. */
  noteInstall(): void;
  /** Start a new episode when the connection was not live or the root changed. */
  beginEpisode(chatId: string | undefined, wasLive: boolean): void;
  /** Apply the `receipts` push that arrived before the base installed. */
  drainQueued(): void;
  endOwner(chatId: string | undefined): void;
  settleUnconfirmed(actionId: string): void;
  showResumeEnded(chatId: string, title: string): void;
  continueRestore(chatId: string, actionId: string): void;
  pendingRestore(): { chatId: string; actionId: string } | undefined;
  /** The renderer's pending send is correlated by the minted action id. */
  noteSend(chatId: string | undefined, actionId: string, text: string | undefined): void;
  /** A lost round trip: report it once; a resumed lookup settles it. */
  onSocketClosed(): void;
  /** A fresh socket installs its own base before any receipt sentence. */
  resetForConnection(): void;
  /** A Restore cannot finish while the connection is not live. */
  onConnectionState(state: ConnectionState): void;
  /** Re-project the slot's labels (a live rename in the roots snapshot). */
  renderRejected(): void;
  presentedComposer(): HTMLTextAreaElement | null;
  resumeEndedTitle(): string | undefined;
  clearResumeEnded(): void;
};

export function createReceiptsFeature(ctx: ReceiptsFeatureCtx): ReceiptsFeature {
  let receiptViews: ReceiptViews;

  // --- Submission receipts ------------------
  // The page keeps action ids and outcomes only. Text stays in the host's
  // acceptance store and the tab's own composer.

  type ReceiptOutcome = "accepted" | "sent" | "failed" | "uncertain";
  type ReceiptRecord = { chatId: string; outcome: ReceiptOutcome };

  /** What this page knows per action id — identity and outcome, never text. */
  const receiptActions = new Map<string, ReceiptRecord>();
  /** Unacknowledged uncertain action ids per chat: the §9.3 notice count. */
  const uncertainActions = new Map<string, Set<string>>();
  /** The root the current episode started with. */
  let episodeChatId: string | undefined;
  /** A push may arrive before this connection installed a base. */
  let connectionInstalled = false;
  let queuedReceipts: Extract<HostMessage, { t: "receipts" }> | undefined;

  // --- The pending composer submission -----
  // Correlated by the action id this tab minted in postToHost — never by a count
  // of pending submissions. Memory only: text must never reach browser storage.
  let composerPending: { chatId: string; actionId: string; text: string } | undefined;
  /** True once the loss of the connection has been reported for that id. */
  let composerPendingUnsettled = false;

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
    receiptViews.renderDelivery(deliveryCount());
  }

  /** The receipt sentences replace one another: a settled outcome withdraws
   * the lost-round-trip sentence too (they shared the old one status line). */
  function clearLocalReceipt(chatId: string): void {
    ctx.localStatus.clear(localDeliveryKey(chatId));
    ctx.localStatus.clear(localUnconfirmedKey(chatId));
  }

  /** A restore outcome only this tab can decide (its composer, its card list). */
  function announceLocalRestore(code: RestoreOutcome): void {
    const chatId = ctx.session.currentChatId;
    const key = localRestoreKey(chatId);
    ctx.localStatus.clear(key);
    raiseRestoreStatus(ctx.localStatus, key, chatId, code);
  }

  function endReceiptOwner(chatId: string | undefined): void {
    if (chatId === undefined) return;
    uncertainActions.delete(chatId);
    for (const [actionId, record] of receiptActions) {
      if (record.chatId === chatId) receiptActions.delete(actionId);
    }
    clearLocalReceipt(chatId);
    renderDeliveryNotice();
  }

  // --- The tab-private rejected-work slot -----------
  // Rows are a projection of the receipts push plus live kept failures. Only the
  // conversation title, an ordinal and a count cross into the DOM; the text and
  // the action id never do.

  type RejectedEntry = { chatId: string; actionId: string };
  /** Acceptance order across chats; the slot derives per-chat ordinals from it. */
  let rejectedEntries: RejectedEntry[] = [];
  /** §10.4 step 1: a present-first Restore waiting for its host-confirmed root. */
  let pendingRestore: { chatId: string; actionId: string } | undefined;

  function presentedComposer(): HTMLTextAreaElement | null {
    return ctx.shell.regions.chatMount.querySelector<HTMLTextAreaElement>("[data-role='composer-input']");
  }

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
    return rejectedTitles.get(chatId) ?? "this conversation";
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
    receiptViews.renderRejected(rejectedSlotRows());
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

  /** §10.4 step 2: one `receipt/restore` and nothing else. The renderer places
   * the text; a non-empty composer is never overwritten. */
  function continueRestore(chatId: string, actionId: string): void {
    pendingRestore = undefined;
    if (chatId !== ctx.session.currentChatId) {
      receiptViews.clearRestoring();
      return;
    }
    const input = presentedComposer();
    if (input !== null && input.value.length > 0) {
      receiptViews.clearRestoring();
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
      receiptViews.clearRestoring();
      announceLocalRestore("restore.origin-gone");
      return;
    }
    pendingRestore = { chatId, actionId };
    ctx.requestRootActivation(chatId);
  }

  /** §10.4 step 2: the host put the text back; it enters this tab's composer
   * with the caret at the end, the row leaves, and focus follows the gesture. */
  function applyRestored(chatId: string, actionId: string, text: string): void {
    pendingRestore = undefined;
    forgetRejected(actionId);
    forgetPendingAction(ctx.sessionStorage, actionId);
    receiptActions.delete(actionId);
    if (chatId === ctx.session.currentChatId) {
      // The shared renderer fills an EMPTY composer only; a draft typed while
      // the frame was in flight is never overwritten.
      ctx.bridge.emit({ t: "prompt-error", chatId, reason: "restored", draft: text });
      const input = presentedComposer();
      if (input !== null) {
        input.focus();
        input.setSelectionRange(input.value.length, input.value.length);
      }
    }
    receiptViews.clearRestoring();
  }

  /** The selected root ended while this tab was away.
   * The title is the host's; the surface is named once and never replaced by a
   * successor. */
  let resumeEndedTitle: string | undefined;

  function showResumeEnded(chatId: string, title: string): void {
    const focusedInMount = document.activeElement !== null && ctx.shell.regions.chatMount.contains(document.activeElement);
    resumeEndedTitle = title;
    rejectedTitles.set(chatId, title);
    ctx.shell.regions.resumeEnded.textContent = messageText("tab.ended-with-title", { title });
    ctx.shell.regions.resumeEnded.hidden = false;
    // The dead root's mount is disposed; retained work stays on #stopped-work.
    ctx.disposeChatView();
    const presented = ctx.session.currentChatId;
    if (presented !== undefined) ctx.forgetRevision(presented);
    // No root is presented: the title stays, the stop control does not.
    ctx.setSelectionTitle(title);
    ctx.setDisplay("stopped");
    endReceiptOwner(chatId);
    if (focusedInMount) document.getElementById("new-conversation")?.focus();
    // A present-first Restore can never be confirmed for an ended origin.
    if (pendingRestore?.chatId === chatId) {
      pendingRestore = undefined;
      receiptViews.clearRestoring();
      announceLocalRestore("restore.origin-ended");
    }
  }

  /** The presented composer's current text — the only fact a resumed
   * acceptance may compare against the captured submission. */
  function composerText(): string {
    const input = ctx.shell.regions.chatMount.querySelector<HTMLTextAreaElement>("[data-role='composer-input']");
    return input?.value ?? "";
  }

  /** The outcome is settled and the host tombstones the record on the ack.
   * A `sent` outcome also confirms an unconfirmed round trip —
   * the accepted text clears (or a newer draft simply stops claiming a verdict). */
  function settleUnconfirmedSend(actionId: string): void {
    const pending = composerPending;
    if (pending === undefined || pending.actionId !== actionId) return;
    composerPending = undefined;
    composerPendingUnsettled = false;
    const unchanged = composerText() === pending.text;
    ctx.deliverLocal({ t: "submission-state", chatId: pending.chatId, state: unchanged ? "accepted" : "refused" });
    // The host confirmed a round trip this tab had reported as lost. Only
    // this tab knows the composer still holds the exact text (4C).
    if (unchanged && pending.chatId === ctx.session.currentChatId) {
      const key = localDeliveryKey(pending.chatId);
      clearLocalReceipt(pending.chatId);
      raiseDeliveryAccepted(ctx.localStatus, key, pending.chatId);
    }
  }

  function settleSent(chatId: string, actionId: string): void {
    settleUnconfirmedSend(actionId);
    receiptActions.delete(actionId);
    forgetPendingAction(ctx.sessionStorage, actionId);
    if (ctx.session.selection.kind === "present") ctx.postToHost({ command: "receipt/ack", chatId, actionId });
  }

  /** The bounded id list a refusal echoes, or [] when absent. */
  function refusalIds(message: { ids?: unknown }): string[] {
    const ids = message.ids;
    if (!Array.isArray(ids)) return [];
    return ids.filter((id): id is string => typeof id === "string" && id.length > 0 && id.length <= 128);
  }

  /** The local chip-marking reason code for a refusal. Only the
   * closed codes the renderer knows leave the shell. */
  function refusalMarkReason(reason: unknown): "restart" | "snapshot" {
    return reason === "attachment-old-runtime" || reason === "old-runtime" ? "restart" : "snapshot";
  }


  /** Settle the pending composer: accepted only when its text is unchanged. */
  function settleComposerPending(actionId: string): void {
    if (composerPending?.actionId !== actionId) return;
    const pending = composerPending;
    composerPending = undefined;
    composerPendingUnsettled = false;
    ctx.deliverLocal({
      t: "submission-state",
      chatId: pending.chatId,
      state: composerText() === pending.text ? "accepted" : "refused",
    });
  }

  /** The `receipt` frame: one settled send attempt, by outcome. Its checks inspect
   * the outcome and `failedWork`, so it stays ordered code, not a table entry. */
  function handleReceiptOutcome(message: Extract<HostMessage, { t: "receipt" }>): void {
    const chatId = message.chatId;
    const actionId = message.actionId;
    const outcome = message.outcome;
    if (typeof chatId !== "string" || typeof actionId !== "string") return;
    if (outcome !== "accepted" && outcome !== "sent" && outcome !== "failed" && outcome !== "uncertain") return;
    if (message.failedWork === true) {
      // The chat-owned row is the single record. No
      // §9.2 sentence, no restore, no rejected row, no uncertain notice — and
      // `Sending…` clears in this same task. The host already settled the record
      // (no ack is posted for a failed-work settle).
      receiptActions.delete(actionId);
      forgetPendingAction(ctx.sessionStorage, actionId);
      settleComposerPending(actionId);
      return;
    }
    if (outcome === "sent") {
      settleSent(chatId, actionId);
      return;
    }
    receiptActions.set(actionId, { chatId, outcome });
    if (outcome === "accepted") {
      // Correlate by the minted action id only.
      if (composerPending?.actionId === actionId) {
        const pending = composerPending;
        composerPending = undefined;
        if (!composerPendingUnsettled) {
          ctx.deliverLocal({ t: "submission-state", chatId, state: "accepted" });
        } else if (composerText() === pending.text) {
          // A resumed acceptance clears only an unchanged composer.
          ctx.deliverLocal({ t: "submission-state", chatId, state: "accepted" });
          if (chatId === ctx.session.currentChatId) {
            const key = localDeliveryKey(chatId);
            clearLocalReceipt(chatId);
            raiseDeliveryAccepted(ctx.localStatus, key, chatId);
          }
        }
        composerPendingUnsettled = false;
      }
      return;
    }
    if (outcome === "failed") {
      if (composerPending?.actionId === actionId) {
        // The lookup settled a loss the shell already reported: keep the draft.
        const pendingChatId = composerPending.chatId;
        composerPending = undefined;
        composerPendingUnsettled = false;
        ctx.deliverLocal({ t: "submission-state", chatId: pendingChatId, state: "refused" });
        if (pendingChatId === ctx.session.currentChatId) {
          const key = localDeliveryKey(pendingChatId);
          clearLocalReceipt(pendingChatId);
          raiseDeliveryNotAccepted(ctx.localStatus, key, pendingChatId);
        }
        return;
      }
      // A definite failure is only ever described in its origin chat; the
      // rejected row is the durable record for every other root.
      const reason = typeof message.reason === "string" && message.reason.length > 0 ? message.reason : undefined;
      const restored = message.restored === true;
      if (chatId === ctx.session.currentChatId) {
        const key = localDeliveryKey(chatId);
        clearLocalReceipt(chatId);
        raiseDeliveryFailed(ctx.localStatus, key, chatId, reason, restored);
      }
      // A restored failure was acknowledged by the host, so no lookup may ever
      // resurrect it; a kept row stays live and the resume push will list it.
      if (restored) forgetPendingAction(ctx.sessionStorage, actionId);
      else rememberRejected(chatId, actionId);
      return;
    }
    // `uncertain` is terminal for the runtime and only ever reported.
    // The host tombstones it once delivered, so the id must not be looked
    // up again after a reload (it would resurrect an unacknowledgeable notice).
    forgetPendingAction(ctx.sessionStorage, actionId);
    // A possibly-executed text must never stay
    // resendable in a pending composer, whichever path delivered this receipt.
    settleComposerPending(actionId);
    const uncertain = uncertainActions.get(chatId) ?? new Set<string>();
    uncertain.add(actionId);
    uncertainActions.set(chatId, uncertain);
    renderDeliveryNotice();
    return;
  }

  /** Receipt frames by `t`; each frame type has exactly one handler. */
  const receiptFrameHandlers: { [T in ReceiptsFrame["t"]]: (message: Extract<ReceiptsFrame, { t: T }>) => void } = {
    "attachment-refused": (message) => {
      // Shell-owned, like receipts; the renderer never decides
      // authority. The sentence is a host field message (4F); only the named
      // chips' state is this tab's to change.
      const chatId = message.chatId;
      if (typeof chatId === "string" && chatId === ctx.session.currentChatId) {
        const ids = refusalIds(message);
        if (ids.length > 0) {
          ctx.deliverLocal({ t: "attachments-unavailable", chatId, ids, reason: refusalMarkReason(message.reason) });
        }
      }
      return;
    },
    "receipts": (message) => {
      // Recovery writes nothing until the base installed and the connection
      // status was cleared; the push waits here for that task.
      if (connectionInstalled) applyReceiptsPush(message);
      else queuedReceipts = message;
      return;
    },
    "receipt-absent": (message) => {
      // No record means no claim — the id was never accepted (or belongs to
      // another tab context), so it is dropped without a status sentence.
      const actionId = message.actionId;
      if (typeof actionId === "string") {
        // The resume lookup found no record for this tab's
        // pending send — the draft stays and the refusal sentence is written once.
        if (composerPending?.actionId === actionId) {
          const pendingChatId = composerPending.chatId;
          composerPending = undefined;
          composerPendingUnsettled = false;
          ctx.deliverLocal({ t: "submission-state", chatId: pendingChatId, state: "refused" });
          if (pendingChatId === ctx.session.currentChatId) {
            const key = localDeliveryKey(pendingChatId);
            clearLocalReceipt(pendingChatId);
            raiseDeliveryNotAccepted(ctx.localStatus, key, pendingChatId);
          }
        }
        receiptActions.delete(actionId);
        forgetPendingAction(ctx.sessionStorage, actionId);
      }
      return;
    },
    "submission-refused": (message) => {
      // A host refusal reaches the acting connection
      // only. Nothing was queued and the captured text stays in the composer.
      const chatId = message.chatId;
      const actionId = message.actionId;
      if (typeof chatId === "string" && typeof actionId === "string" && composerPending?.actionId === actionId) {
        composerPending = undefined;
        composerPendingUnsettled = false;
        forgetPendingAction(ctx.sessionStorage, actionId);
        ctx.deliverLocal({ t: "submission-state", chatId, state: "refused" });
        if (chatId === ctx.session.currentChatId) {
          // The refusal sentence is a host field message in both classes (4C, 4F).
          // The refused handle is visible in the strip; the host
          // names it, so the renderer marks it instead of dropping it.
          const ids = refusalIds(message);
          if (ids.length > 0) {
            ctx.deliverLocal({ t: "attachments-unavailable", chatId, ids, reason: refusalMarkReason(message.reason) });
          }
        }
      }
      return;
    },
    "receipt-restored": (message) => {
      // The host restored the text into this connection only.
      const chatId = message.chatId;
      const actionId = message.actionId;
      const text = message.text;
      if (typeof chatId === "string" && typeof actionId === "string" && typeof text === "string") {
        applyRestored(chatId, actionId, text);
      }
      return;
    },
    "receipt-restore-refused": () => {
      // Nothing changed — the row, the composer and focus stay. The sentence
      // is the host's message (4C).
      pendingRestore = undefined;
      receiptViews.clearRestoring();
      return;
    },
    "receipt": handleReceiptOutcome,
  };

  /** Receipt frames are shell-owned; they never reach the chat renderer. */
  function handleReceiptMessage(message: ReceiptsFrame): void {
    (receiptFrameHandlers as Record<string, (message: ReceiptsFrame) => void>)[message.t](message);
  }

  /** The resume push is this tab context's authoritative
   * receipt set, so the notice survives a reload and never accumulates twice.
   * The same push is the rejected slot's authority. */
  function applyReceiptsPush(message: Extract<HostMessage, { t: "receipts" }>): void {
    const receipts = Array.isArray(message.receipts) ? message.receipts : [];
    const next = new Map<string, ReceiptRecord>();
    uncertainActions.clear();
    for (const raw of receipts) {
      if (!isObjectLike(raw)) continue;
      const entry = raw;
      const outcome = entry.outcome;
      if (typeof entry.chatId !== "string" || typeof entry.actionId !== "string") continue;
      if (outcome !== "accepted" && outcome !== "sent" && outcome !== "failed" && outcome !== "uncertain") continue;
      if (outcome === "sent") {
        // A recovered `sent` is acknowledged silently — no line, no claim.
        // It still settles this tab's unconfirmed round trip.
        settleUnconfirmedSend(entry.actionId);
        forgetPendingAction(ctx.sessionStorage, entry.actionId);
        if (ctx.session.selection.kind === "present") {
          ctx.postToHost({ command: "receipt/ack", chatId: entry.chatId, actionId: entry.actionId });
        }
        continue;
      }
      next.set(entry.actionId, { chatId: entry.chatId, outcome });
      if (outcome !== "uncertain") continue;
      forgetPendingAction(ctx.sessionStorage, entry.actionId);
      const uncertain = uncertainActions.get(entry.chatId) ?? new Set<string>();
      uncertain.add(entry.actionId);
      uncertainActions.set(entry.chatId, uncertain);
    }
    // The push lists this tab context's rejected rows in
    // acceptance order; an acknowledged (restored) row is simply absent.
    const rejected = Array.isArray(message.rejected) ? message.rejected : [];
    const rejectedNext: RejectedEntry[] = [];
    for (const raw of rejected) {
      if (!isObjectLike(raw)) continue;
      const entry = raw;
      if (typeof entry.chatId !== "string" || typeof entry.actionId !== "string") continue;
      if (rejectedNext.some(candidate => candidate.actionId === entry.actionId)) continue;
      rejectedNext.push({ chatId: entry.chatId, actionId: entry.actionId });
    }
    rejectedEntries = rejectedNext;
    renderRejectedWork();
    // Acknowledged and unknown actions leave the page's knowledge entirely.
    receiptActions.clear();
    for (const [actionId, record] of next) receiptActions.set(actionId, record);
    // The delivery notice re-projects; `Sending…` is the host's message (4C).
    renderDeliveryNotice();
    // A stored id the push did not list is looked up silently; the answer
    // is handled as a live receipt (or removes the id when it is absent).
    const selection = ctx.session.selection;
    if (selection.kind !== "present") return;
    for (const pending of pendingActions(ctx.sessionStorage, selection.projectId)) {
      if (next.has(pending.actionId)) continue;
      ctx.postToHost({ command: "receipt/read", chatId: pending.chatId, actionId: pending.actionId });
    }
  }

  function mount(): void {
    /** The one delivery-uncertain surface. Presence and a count only. */
    receiptViews = createReceiptViews({
      deliveryNotice: ctx.shell.regions.deliveryNotice,
      deliveryText: ctx.shell.regions.deliveryText,
      rejectedWork: ctx.shell.regions.rejectedWork,
      rejectedList: ctx.shell.regions.rejectedWorkList,
      rejectedOverflow: ctx.shell.regions.rejectedWorkOverflow,
      onRestore: (chatId, actionId) => restoreRejected(chatId, actionId),
    });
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

  function drainQueued(): void {
    if (queuedReceipts !== undefined) {
      const queued = queuedReceipts;
      queuedReceipts = undefined;
      applyReceiptsPush(queued);
    }
  }

  /** Correlate the renderer's pending send by
   * the action id this tab minted in postToHost. Memory only — the captured text
   * never reaches storage. A new send starts a fresh receipt episode. */
  function noteSend(chatId: string | undefined, actionId: string, text: string | undefined): void {
    if (chatId !== undefined && text !== undefined) {
      composerPending = { chatId, actionId, text };
      composerPendingUnsettled = false;
    }
  }

  /** A round trip lost with the connection is reported
   * once; the resumed receipt lookup settles it without replay. */
  function onSocketClosed(): void {
    // The host's own `Sending…` is no longer confirmable once the socket is
    // gone; the resumed push or lookup settles it (4C).
    const presented = ctx.session.currentChatId;
    for (const message of ctx.shell.messages.entries()) {
      if (message.code !== "delivery.sending") continue;
      if (presented !== undefined && !(message.scope.kind === "chat" && message.scope.chatId === presented)) continue;
      ctx.shell.messages.clear(message.key);
    }
    if (composerPending !== undefined && !composerPendingUnsettled) {
      composerPendingUnsettled = true;
      const pendingChatId = composerPending.chatId;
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

  /** A Restore cannot finish while the connection is not live; the
   * row goes back to a plain row and stays in the slot. */
  function onConnectionState(state: ConnectionState): void {
    if (state !== "live" && pendingRestore !== undefined) {
      pendingRestore = undefined;
      receiptViews.clearRestoring();
    }
  }

  const frames: ReadonlyMap<string, ShellFrameHandler> = framesOf(
    "early",
    handleReceiptMessage,
    ["attachment-refused", "receipts", "receipt-absent", "submission-refused", "receipt-restored", "receipt-restore-refused", "receipt"],
  );

  return {
    mount,
    handleMessage: handleReceiptMessage,
    frames,
    noteInstall,
    beginEpisode,
    drainQueued,
    endOwner: endReceiptOwner,
    settleUnconfirmed: settleUnconfirmedSend,
    showResumeEnded,
    continueRestore,
    pendingRestore: () => pendingRestore,
    noteSend,
    onSocketClosed,
    resetForConnection,
    onConnectionState,
    renderRejected: renderRejectedWork,
    presentedComposer,
    resumeEndedTitle: () => resumeEndedTitle,
    clearResumeEnded: () => { resumeEndedTitle = undefined; },
  };
}
