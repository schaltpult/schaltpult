// 8F6: submission receipts, the rejected-work slot and the resume-ended
// surface out of main.ts. The frame table and the two compositions (delivery
// state in receiptDelivery.ts, rejected slot + restore flow in receiptSlot.ts)
// live here; the moved bodies are the pre-split text. Only module-scope reads
// became `ctx.*`. No module-scope mutable state.

import type { ClientCommand } from "../wire/clientCommands.js";
import type { OverviewSnapshot } from "../agentOverview/contract.js";
import {
  localDeliveryKey as localDeliveryKeyOf,
  raiseDeliveryFailed,
  raiseDeliveryNotAccepted,
  type StatusSink,
} from "../messages/deliveryMessages.js";
import type { Emitter } from "../util/emitter.js";
import type { ChatDisplay } from "./ackGate.js";
import { framesOf, type ShellFrames } from "./frameHandler.js";
import type { HostMessage } from "../wire/protocol.js";
import type { LocalHostMessage } from "./commandBridge.js";
import type { ShellNavigation } from "./navigation.js";
import type { KeyValueStore, MessageSurface } from "./ports.js";
import type { ConnectionState } from "./reconnect.js";
import { forgetPendingAction, pendingActions } from "./resumeToken.js";
import { isObjectLike } from "../util/guards.js";
import type { ViewSessionState } from "./viewSessionState.js";
import { createReceiptDelivery, isReceiptOutcome, type ReceiptOutcome } from "./receiptDelivery.js";
import { createReceiptSlot, type RejectedEntry } from "./receiptSlot.js";

/** One slot row. The action id is behavior, the title and ordinal are copy. */
export type RejectedRow = { chatId: string; actionId: string; title: string; sequence: number; count: number };

export type ReceiptViews = {
  /** 0 hides the notice with no placeholder and no reserved space. */
  renderDelivery(count: number): void;
  /** The whole slot, in acceptance order; ordinals and count are per chat. */
  renderRejected(rows: readonly RejectedRow[]): void;
  /** Back to a plain row after a refusal or a cancelled presentation. */
  clearRestoring?(): void;
};

/** The presented chat's composer. */
type ReceiptComposer = {
  /** The composer text of `chatId`; undefined while another chat (or none)
   * is presented. */
  text(chatId: string): string | undefined;
  /** Focus it with the caret behind the text. */
  focusEnd(): void;
};

/** Reassigned shell state is read through functions so the call site sees the
 * live value. `receiptViews` is created by `mount()`; `bridge` is the shell's
 * one renderer emitter. */
export type ReceiptsFeatureCtx = {
  /** The window's one message bar. */
  readonly messages: Pick<MessageSurface, "entries" | "clear">;
  /** Built once by `mount()`. */
  createViews(onRestore: (chatId: string, actionId: string) => void): ReceiptViews;
  readonly composer: ReceiptComposer;
  /** Name the ended conversation in place of its chat. The result runs once
   * the chat is gone and restores focus the removal took away. */
  showEnded(title: string): () => void;
  readonly session: Pick<ViewSessionState, "selection" | "currentChatId">;
  readonly navigation: Pick<ShellNavigation, "subscribe">;
  lastOverviewSnapshot(): OverviewSnapshot | undefined;
  setDisplay(state: ChatDisplay): void;
  /** Name the ended conversation in the selection (DOM hosts only). */
  setSelectionTitle?(title: string): void;
  postToHost(message: ClientCommand): void;
  deliverLocal(message: LocalHostMessage): void;
  /** False when the connection could not carry the activation. */
  requestRootActivation(chatId: string): boolean;
  disposeChatView(): void;
  forgetRevision(chatId: string): void;
  bridge: Emitter<[unknown]>;
  sessionStorage: KeyValueStore;
  /** The browser's own keyed messages (connection-free facts, 4C). */
  readonly localStatus: StatusSink;
};

type ReceiptsFrame = Extract<HostMessage, { t: "attachment-refused" | "receipts" | "receipt-absent" | "submission-refused" | "receipt-restored" | "receipt-restore-refused" | "receipt" }>;

export type ReceiptsFeature = {
  mount(): void;
  handleMessage(message: ReceiptsFrame): void;
  readonly frames: ShellFrames;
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
  /** Cancel a waiting present-first Restore: the row goes back to a plain row. */
  cancelRestore(): void;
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
  resumeEndedTitle(): string | undefined;
  clearResumeEnded(): void;
};

export function createReceiptsFeature(ctx: ReceiptsFeatureCtx): ReceiptsFeature {
  let receiptViews: ReceiptViews;

  const delivery = createReceiptDelivery({
    messages: ctx.messages,
    localStatus: ctx.localStatus,
    session: ctx.session,
    sessionStorage: ctx.sessionStorage,
    postToHost: ctx.postToHost,
    deliverLocal: ctx.deliverLocal,
    views: () => receiptViews,
    composerText: (chatId) => ctx.composer.text(chatId) ?? "",
  });
  const slot = createReceiptSlot({
    session: ctx.session,
    navigation: ctx.navigation,
    lastOverviewSnapshot: () => ctx.lastOverviewSnapshot(),
    showEnded: (title) => ctx.showEnded(title),
    disposeChatView: () => ctx.disposeChatView(),
    forgetRevision: (chatId) => ctx.forgetRevision(chatId),
    ...(ctx.setSelectionTitle === undefined ? {} : { setSelectionTitle: (title: string) => ctx.setSelectionTitle?.(title) }),
    setDisplay: (state) => ctx.setDisplay(state),
    sessionStorage: ctx.sessionStorage,
    bridge: ctx.bridge,
    composer: ctx.composer,
    requestRootActivation: (chatId) => ctx.requestRootActivation(chatId),
    postToHost: (message) => ctx.postToHost(message),
    localStatus: ctx.localStatus,
    views: () => receiptViews,
    endReceiptOwner: (chatId) => delivery.endReceiptOwner(chatId),
  });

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

  /** The `receipt` frame: one settled send attempt, by outcome. Its checks inspect
   * the outcome and `failedWork`, so it stays ordered code, not a table entry. */
  function handleReceiptOutcome(message: Extract<HostMessage, { t: "receipt" }>): void {
    const chatId = message.chatId;
    const actionId = message.actionId;
    const outcome = message.outcome;
    if (typeof chatId !== "string" || typeof actionId !== "string") return;
    if (!isReceiptOutcome(outcome)) return;
    if (message.failedWork === true) {
      // The chat-owned row is the single record. No
      // §9.2 sentence, no restore, no rejected row, no uncertain notice — and
      // `Sending…` clears in this same task. The host already settled the record
      // (no ack is posted for a failed-work settle).
      forgetPendingAction(ctx.sessionStorage, actionId);
      if (outcome === "uncertain") delivery.settleComposerUncertain(chatId, actionId);
      else delivery.settleComposerPending(chatId, actionId);
      return;
    }
    if (outcome === "sent") {
      delivery.settleSent(chatId, actionId);
      return;
    }
    if (outcome === "accepted") {
      delivery.settleComposerReceipt(chatId, actionId, "accepted");
      return;
    }
    if (outcome === "failed") {
      // The lookup settled a loss the shell already reported: keep the draft.
      if (delivery.settleComposerReceipt(chatId, actionId, "failed")) return;
      // A definite failure is only ever described in its origin chat; the
      // rejected row is the durable record for every other root.
      const reason = typeof message.reason === "string" && message.reason.length > 0 ? message.reason : undefined;
      const restored = message.restored === true;
      if (chatId === ctx.session.currentChatId) {
        const key = localDeliveryKeyOf(chatId);
        delivery.clearLocalReceipt(chatId);
        raiseDeliveryFailed(ctx.localStatus, key, chatId, reason, restored);
      }
      // A restored failure was acknowledged by the host, so no lookup may ever
      // resurrect it; a kept row stays live and the resume push will list it.
      if (restored) forgetPendingAction(ctx.sessionStorage, actionId);
      else slot.rememberRejected(chatId, actionId);
      return;
    }
    // `uncertain` is terminal for the runtime and only ever reported.
    // The host tombstones it once delivered, so the id must not be looked
    // up again after a reload (it would resurrect an unacknowledgeable notice).
    forgetPendingAction(ctx.sessionStorage, actionId);
    // A possibly-executed text must never stay
    // resendable in a pending composer, whichever path delivered this receipt.
    delivery.settleComposerUncertain(chatId, actionId);
    delivery.addUncertain(chatId, actionId);
    delivery.renderDeliveryNotice();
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
      if (delivery.isInstalled()) applyReceiptsPush(message);
      else delivery.queueReceipts(message);
      return;
    },
    "receipt-absent": (message) => {
      // No record means no claim — the id was never accepted (or belongs to
      // another tab context), so it is dropped without a status sentence.
      const actionId = message.actionId;
      if (typeof actionId === "string") {
        // The resume lookup found no record for this tab's
        // pending send — the draft stays and the refusal sentence is written once.
        const pendingChatId = delivery.pendingChatOf(actionId);
        if (pendingChatId !== undefined) {
          delivery.takePending(pendingChatId, actionId);
          ctx.deliverLocal({ t: "submission-state", chatId: pendingChatId, state: "refused" });
          if (pendingChatId === ctx.session.currentChatId) {
            const key = localDeliveryKeyOf(pendingChatId);
            delivery.clearLocalReceipt(pendingChatId);
            raiseDeliveryNotAccepted(ctx.localStatus, key, pendingChatId);
          }
        }
        forgetPendingAction(ctx.sessionStorage, actionId);
      }
      return;
    },
    "submission-refused": (message) => {
      // A host refusal reaches the acting connection
      // only. Nothing was queued and the captured text stays in the composer.
      const chatId = message.chatId;
      const actionId = message.actionId;
      if (typeof chatId === "string" && typeof actionId === "string" && delivery.takePending(chatId, actionId) !== undefined) {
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
        slot.applyRestored(chatId, actionId, text);
      }
      return;
    },
    "receipt-restore-refused": () => {
      // Nothing changed — the row, the composer and focus stay. The sentence
      // is the host's message (4C).
      slot.cancelRestore();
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
    const next = new Map<string, { chatId: string; outcome: ReceiptOutcome }>();
    delivery.clearUncertain();
    for (const raw of receipts) {
      if (!isObjectLike(raw)) continue;
      const entry = raw;
      const outcome = entry.outcome;
      if (typeof entry.chatId !== "string" || typeof entry.actionId !== "string") continue;
      if (!isReceiptOutcome(outcome)) continue;
      delivery.settleComposerReceipt(entry.chatId, entry.actionId, outcome);
      if (outcome === "sent") {
        // A recovered `sent` is acknowledged silently — no line, no claim.
        // It still settles this tab's unconfirmed round trip.
        forgetPendingAction(ctx.sessionStorage, entry.actionId);
        if (ctx.session.selection.kind === "present") {
          ctx.postToHost({ command: "receipt/ack", chatId: entry.chatId, actionId: entry.actionId });
        }
        continue;
      }
      next.set(entry.actionId, { chatId: entry.chatId, outcome });
      if (outcome !== "uncertain") continue;
      forgetPendingAction(ctx.sessionStorage, entry.actionId);
      delivery.addUncertain(entry.chatId, entry.actionId);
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
    slot.replaceRejected(rejectedNext);
    // The delivery notice re-projects; `Sending…` is the host's message (4C).
    delivery.renderDeliveryNotice();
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
    receiptViews = ctx.createViews((chatId, actionId) => slot.restoreRejected(chatId, actionId));
  }

  function drainQueued(): void {
    const queued = delivery.takeQueuedReceipts();
    if (queued !== undefined) applyReceiptsPush(queued);
  }

  const frames: ShellFrames = framesOf(
    "early",
    handleReceiptMessage,
    ["attachment-refused", "receipts", "receipt-absent", "submission-refused", "receipt-restored", "receipt-restore-refused", "receipt"],
  );

  return {
    mount,
    handleMessage: handleReceiptMessage,
    frames,
    noteInstall: () => delivery.noteInstall(),
    beginEpisode: (chatId, wasLive) => delivery.beginEpisode(chatId, wasLive),
    drainQueued,
    endOwner: (chatId) => delivery.endReceiptOwner(chatId),
    settleUnconfirmed: (actionId) => delivery.settleUnconfirmedSend(actionId),
    showResumeEnded: (chatId, title) => slot.showResumeEnded(chatId, title),
    continueRestore: (chatId, actionId) => slot.continueRestore(chatId, actionId),
    cancelRestore: () => slot.cancelRestore(),
    pendingRestore: () => slot.pendingRestore(),
    noteSend: (chatId, actionId, text) => delivery.noteSend(chatId, actionId, text),
    onSocketClosed: () => delivery.onSocketClosed(),
    resetForConnection: () => delivery.resetForConnection(),
    onConnectionState: (state) => slot.onConnectionState(state),
    renderRejected: () => slot.renderRejectedWork(),
    resumeEndedTitle: () => slot.resumeEndedTitle(),
    clearResumeEnded: () => slot.clearResumeEnded(),
  };
}
