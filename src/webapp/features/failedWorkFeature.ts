// 8F2: the failed-work surface, its frame routing and the reconnect
// bookkeeping out of main.ts. The moved bodies are the pre-split text; only
// module-scope reads became `ctx.*`. No module-scope mutable state.

import type { OverviewSnapshot } from "../../agentOverview/contract.js";
import type { EscapeStack } from "../escapeStack.js";
import { framesOf, type ShellFrameHandler } from "../frameHandler.js";
import type { HostMessage } from "../../wire/protocol.js";
import {
  APPENDED_DRAFT,
  DISCARDED_SENTENCE,
  couldntDiscard,
  couldntRecover,
  createFailedWorkView,
  RECOVERED_DRAFT,
  RECOVERED_RETAINED,
  REPLACED_DRAFT,
  RETRIED_SENTENCE,
  type DiscardTarget,
  type FailedWorkRow as FailedWorkRowView,
  type FailedWorkView,
  type RecoverTarget,
  type RetryTarget,
} from "../failedWorkView.js";
import { mintActionId } from "../resumeToken.js";
import { cardById, type ShellController } from "../shell.js";
import { isObjectLike } from "../../util/guards.js";
import type { ViewSessionState } from "../viewSessionState.js";
/** Reassigned shell state is read through functions so the call site sees the
 * live value. `stoppedChatId` and `renderRecovered` belong to the stop feature;
 * the retained-work section is passed in for the focus fallback. */
export type FailedWorkFeatureCtx = {
  readonly shell: ShellController;
  readonly escapeStack: EscapeStack;
  readonly stoppedWork: HTMLElement;
  
  readonly session: Pick<ViewSessionState, "currentChatId">;stoppedChatId(): string | undefined;
  lastOverviewSnapshot(): OverviewSnapshot | undefined;
  presentedComposer(): HTMLTextAreaElement | null;
  requestRootActivation(chatId: string): void;
  postToHost(message: Record<string, unknown>): void;
  deliverLocal(message: Record<string, unknown>): void;
  connectionIsLive(): boolean;
  renderRecovered(message: Record<string, unknown>): void;
};

type FailedWorkFrame = Extract<HostMessage, { t: "failed-work" | "failed-work-outcome" }>;

export type FailedWorkFeature = {
  mount(): void;
  handleMessage(message: FailedWorkFrame): void;
  readonly frames: ReadonlyMap<string, ShellFrameHandler>;
  /** The view's status-line announcer; the stop feature reaches it through
   * main's ctx forwarder. */
  announce(text: string): void;
  /** Re-apply the live-connection gate without touching rows or focus. */
  refreshGating(): void;
  /** Socket close: release the pending activation and remember every recovery
   * that was in flight for the resume tail. */
  onSocketClosed(): void;
  /** A host-confirmed presentation of a live root. */
  onChatPresented(chatId: string | undefined): void;
  /** The document Escape listener's `inline-decision` branch (main owns it). */
  escapeInlineDecision(): void;
};

export function createFailedWorkFeature(ctx: FailedWorkFeatureCtx): FailedWorkFeature {
  const shell = ctx.shell;

  // --- Shared failed work --------
  // The section is chat-owned; this composition root routes the host's frames
  // and owns the destination routing (composer, retained work, inline decision).
  // A stack, not a single slot — two rows can each hold a decision
  // open (a discard confirmation on one, a conflict on another). The most recent
  // registration receives Escape, and closing one decision never closes the
  // Escape surface while another is still open.
  const inlineDecisions: Array<() => boolean> = [];
  function registerInlineDecision(handler: () => boolean): () => void {
    inlineDecisions.push(handler);
    ctx.escapeStack.open("inline-decision");
    return () => {
      const index = inlineDecisions.lastIndexOf(handler);
      if (index >= 0) inlineDecisions.splice(index, 1);
      if (inlineDecisions.length === 0) ctx.escapeStack.close("inline-decision");
    };
  }

  /** The chat whose rows the section currently shows; the reconnect lookup key. */
  let failedRowsChat: string | undefined;
  /** Item ids last projected by the host for `failedRowsChat`. */
  let failedRowIds = new Set<string>();
  /** In-flight intents, so a refusal names the right operation. */
  const failedIntents = new Map<string, "recover" | "discard" | "retry">();
  /** Recoveries that were in flight when the socket dropped. */
  const pendingRecoveryLookups = new Map<string, { chatId: string; itemId: string; posted?: true }>();
  /** Recover/discard intents whose outcome has not arrived yet. The host's own
   * removal projection must not drop the row before that answer. */
  const inflightFailed = new Map<string, { chatId: string; itemId: string }>();
  /** The last projected row per item id, so an in-flight row can be retained. */
  let failedRowsById = new Map<string, FailedWorkRowView>();
  /** Branch 2: an activation is in flight before the re-resolved recovery. */
  let pendingFailedPresentation: (RecoverTarget & { recoveryId: string }) | undefined;
  /** Bound on an activation that is never answered. */
  const FAILED_PRESENTATION_TIMEOUT_MS = 10_000;
  let failedPresentationTimer: ReturnType<typeof setTimeout> | undefined;
  let failedWorkView: FailedWorkView;
  function clearFailedPresentationTimer(): void {
    if (failedPresentationTimer === undefined) return;
    clearTimeout(failedPresentationTimer);
    failedPresentationTimer = undefined;
  }

  function failedWorkFocusFallback(): HTMLElement | null {
    return ctx.presentedComposer()
      ?? ctx.stoppedWork.querySelector<HTMLElement>("[data-role='stopped-text']")
      ?? document.getElementById("new-conversation");
  }

  function failedWorkTarget(chatId: string): "presented" | "live" | "stopped" | "gone" {
    const currentChatId = ctx.session.currentChatId;
    if (chatId === currentChatId) return "presented";
    if (currentChatId === undefined && chatId === ctx.stoppedChatId()) return "stopped";
    const snapshot = ctx.lastOverviewSnapshot();
    const card = snapshot === undefined ? undefined : cardById(snapshot.cards, chatId);
    return card === undefined ? "gone" : "live";
  }

  function originGoneSentence(): void {
    failedWorkView.announce("That conversation is no longer open. The failed message is still listed.");
  }

  function onFailedRecover(target: RecoverTarget): void {
    failedIntents.set(target.recoveryId, "recover");
    inflightFailed.set(target.recoveryId, { chatId: target.chatId, itemId: target.itemId });
    const route = failedWorkTarget(target.chatId);
    if (route === "gone") {
      failedIntents.delete(target.recoveryId);
      inflightFailed.delete(target.recoveryId);
      failedWorkView.applyOutcome({ kind: "refused", itemId: target.itemId, recoveryId: target.recoveryId, reason: "origin-gone" });
      originGoneSentence();
      return;
    }
    if (route === "live") {
      // §7.4 branch 2: one zero-ACP activation, then one re-resolve on the
      // confirmed presentation. The row stays busy meanwhile.
      pendingFailedPresentation = { ...target };
      // A refused or lost activation produces no frame to correlate,
      // so the pending state is bounded by a timeout (and by connection loss).
      clearFailedPresentationTimer();
      const pendingRecoveryId = target.recoveryId;
      failedPresentationTimer = setTimeout(() => {
        failedPresentationTimer = undefined;
        if (pendingFailedPresentation?.recoveryId === pendingRecoveryId) resolveFailedPresentation(undefined);
      }, FAILED_PRESENTATION_TIMEOUT_MS);
      ctx.requestRootActivation(target.chatId);
      return;
    }
    ctx.postToHost({
      command: "failed/recover",
      chatId: target.chatId,
      itemId: target.itemId,
      recoveryId: target.recoveryId,
      ...(target.resolution !== undefined ? { resolution: target.resolution } : {}),
      ...(target.expectedRevision !== undefined ? { expectedRevision: target.expectedRevision } : {}),
    });
  }

  /** Both failed-row actions report the intent and mark the row in flight; only
   * the intent word and the command differ. */
  function onFailedAction(
    target: { chatId: string; itemId: string; recoveryId: string },
    intent: "discard" | "retry",
    command: "failed/discard" | "failed/retry",
  ): void {
    failedIntents.set(target.recoveryId, intent);
    inflightFailed.set(target.recoveryId, { chatId: target.chatId, itemId: target.itemId });
    ctx.postToHost({ command, chatId: target.chatId, itemId: target.itemId, recoveryId: target.recoveryId });
  }

  function onFailedDiscard(target: DiscardTarget): void {
    onFailedAction(target, "discard", "failed/discard");
  }

  /** V9 (D6c): resend an uncertain v2 row with its stored key. The host owns
   * the send and the row's release; this only reports the intent. */
  function onFailedRetry(target: RetryTarget): void {
    onFailedAction(target, "retry", "failed/retry");
  }

  /** §7.4 branch 2: re-resolve exactly once on a host-confirmed presentation. */
  function resolveFailedPresentation(chatId: string | undefined): void {
    const target = pendingFailedPresentation;
    if (target === undefined) return;
    pendingFailedPresentation = undefined;
    clearFailedPresentationTimer();
    if (chatId === target.chatId) {
      ctx.postToHost({
        command: "failed/recover",
        chatId: target.chatId,
        itemId: target.itemId,
        recoveryId: target.recoveryId,
        ...(target.resolution !== undefined ? { resolution: target.resolution } : {}),
        ...(target.expectedRevision !== undefined ? { expectedRevision: target.expectedRevision } : {}),
      });
      return;
    }
    // A refused or different presentation means the origin is gone.
    failedIntents.delete(target.recoveryId);
    inflightFailed.delete(target.recoveryId);
    failedWorkView.applyOutcome({ kind: "refused", itemId: target.itemId, recoveryId: target.recoveryId, reason: "origin-gone" });
    originGoneSentence();
  }

  function mount(): void {
    failedWorkView = createFailedWorkView({
      section: shell.regions.failedWork,
      list: shell.regions.failedWorkList,
      overflow: shell.regions.failedWorkOverflow,
      status: shell.regions.failedWorkStatus,
      mintId: mintActionId,
      isLive: () => ctx.connectionIsLive(),
      onRecover: onFailedRecover,
      onDiscard: onFailedDiscard,
      onRetry: onFailedRetry,
      registerEscape: registerInlineDecision,
      focusFallback: failedWorkFocusFallback,
    });
  }

  /** After a resume tail, ask the host once per
   * recovery that was in flight when the socket dropped. */
  function flushFailedRecoveryLookups(chatId: string): void {
    for (const [recoveryId, entry] of [...pendingRecoveryLookups]) {
      if (entry.chatId !== chatId || entry.posted === true) continue;
      // The entry stays until the answer arrives — an `unknown` answer
      // carries no itemId and the entry is what names the row to release.
      entry.posted = true;
      ctx.postToHost({ command: "failed/recovery-state", chatId: entry.chatId, recoveryId });
    }
  }

  function failedSuccessSentence(destination: "draft" | "retained", resolution: string): string {
    if (destination === "retained") return RECOVERED_RETAINED;
    if (resolution === "replace") return REPLACED_DRAFT;
    if (resolution === "append") return APPENDED_DRAFT;
    return RECOVERED_DRAFT;
  }

  /** The `failed-work-outcome` frame. Its checks inspect `kind` (and the pending
   * lookup entry), with `refused` as the fall-through, so it stays ordered code. */
  function handleFailedWorkOutcome(message: Extract<HostMessage, { t: "failed-work-outcome" }>): void {
    const kind = message.kind;
    const recoveryId = typeof message.recoveryId === "string" ? message.recoveryId : undefined;
    // An `unknown` lookup answer carries no itemId — the lookup entry
    // held it, so read it BEFORE the entry is deleted and the early return.
    const lookup = recoveryId === undefined ? undefined : pendingRecoveryLookups.get(recoveryId);
    const itemId = typeof message.itemId === "string" ? message.itemId : lookup?.itemId;
    const wasLookup = lookup !== undefined;
    const intent = recoveryId === undefined ? undefined : failedIntents.get(recoveryId);
    if (recoveryId !== undefined) {
      pendingRecoveryLookups.delete(recoveryId);
      failedIntents.delete(recoveryId);
      inflightFailed.delete(recoveryId);
    }
    if (itemId === undefined || recoveryId === undefined) return;
    const chatId = typeof message.chatId === "string" ? message.chatId : ctx.session.currentChatId ?? "";
    const present = failedRowIds.has(itemId);
    if (kind === "recovered") {
      const destination = message.destination === "retained" ? "retained" : "draft";
      const resolution = typeof message.resolution === "string" ? message.resolution : "direct";
      const text = typeof message.text === "string" ? message.text : "";
      if (destination === "draft") {
        // The host already wrote this tab's draft; mirror it, never re-send.
        ctx.deliverLocal({ t: "draft-recovered", chatId, text, source: "recovery" });
      } else {
        ctx.renderRecovered({ recordId: message.recordId, text });
        ctx.stoppedWork.querySelector<HTMLTextAreaElement>("[data-role='stopped-text']")?.focus();
      }
      if (present) {
        failedWorkView.applyOutcome({ kind: "recovered", itemId, destination, resolution: resolution as "direct" | "replace" | "append" });
      } else {
        // The resumed tail already dropped the committed row; announce once.
        failedWorkView.announce(failedSuccessSentence(destination, resolution));
      }
      return;
    }
    if (kind === "discarded") {
      if (present) failedWorkView.applyOutcome({ kind: "discarded", itemId });
      else failedWorkView.announce(DISCARDED_SENTENCE);
      return;
    }
    if (kind === "retried") {
      if (present) failedWorkView.applyOutcome({ kind: "retried", itemId });
      else failedWorkView.announce(RETRIED_SENTENCE);
      return;
    }
    if (kind === "pending") {
      if (present) failedWorkView.applyOutcome({ kind: "pending", itemId });
      return;
    }
    if (kind === "conflict") {
      failedWorkView.applyOutcome({
        kind: "conflict",
        itemId,
        destination: message.destination === "retained" ? "retained" : "draft",
        ...(typeof message.destinationRevision === "number" ? { destinationRevision: message.destinationRevision } : {}),
      });
      return;
    }
    if (kind === "failed") {
      const reason = typeof message.reason === "string" ? message.reason : "unknown";
      if (intent === "retry") failedWorkView.retryFailed(itemId, reason);
      else failedWorkView.applyOutcome({ kind: "failed", itemId, reason });
      return;
    }
    if (kind === "unknown") {
      if (wasLookup && present) failedWorkView.recoveryNotConfirmed(itemId);
      else failedWorkView.applyOutcome({ kind: "unknown", itemId });
      return;
    }
    // refused: the composition root names the operation and the sentence.
    const reason = typeof message.reason === "string" && message.reason.length > 0 ? message.reason : "unknown";
    if (intent === "retry") {
      failedWorkView.retryFailed(itemId, reason);
      return;
    }
    failedWorkView.applyOutcome({ kind: "refused", itemId, reason });
    if (intent === "discard") failedWorkView.announce(couldntDiscard(reason));
    else if (reason === "not-presented" || reason === "origin-gone") originGoneSentence();
    else failedWorkView.announce(couldntRecover(reason));
    return;
  }

  /** Shell-owned failed-work frames by `t`. */
  const failedWorkFrameHandlers: { [T in FailedWorkFrame["t"]]: (message: Extract<FailedWorkFrame, { t: T }>) => void } = {
    "failed-work": (message) => {
      const chatId = message.chatId;
      if (typeof chatId !== "string") return;
      const currentChatId = ctx.session.currentChatId;
      const stoppedSurface = currentChatId === undefined && chatId === ctx.stoppedChatId();
      if (chatId !== currentChatId && !stoppedSurface) return;
      const projected = Array.isArray(message.rows) ? [...message.rows] : [];
      // A row is not removed optimistically. A host removal that
      // races its own outcome keeps the row until that answer arrives.
      for (const entry of inflightFailed.values()) {
        if (entry.chatId !== chatId || projected.some(row => row.itemId === entry.itemId)) continue;
        const held = failedRowsById.get(entry.itemId);
        if (held !== undefined) projected.push(held);
      }
      projected.sort((a, b) => a.sequence - b.sequence);
      const rows = projected;
      const inserted = isObjectLike(message.inserted) ? message.inserted : undefined;
      const options = {
        // V9 (D6c): Retry is host-gated to a live, established v2 connection.
        retry: message.retry === true,
        ...(message.live === true
          && inserted?.via === "direct"
          && typeof inserted.itemId === "string"
          && (inserted.outcome === "failed" || inserted.outcome === "uncertain")
          ? { announceInsertedItemId: inserted.itemId, insertedOutcome: inserted.outcome as "failed" | "uncertain" }
          : {}),
      };
      failedWorkView.render(chatId, rows, options);
      failedRowsChat = chatId;
      failedRowIds = new Set(rows.map(row => row.itemId));
      failedRowsById = new Map(rows.map(row => [row.itemId, row]));
      // A snapshot tail rehydrates silently; the in-flight lookups run after it.
      if (message.live !== true) flushFailedRecoveryLookups(chatId);
      return;
    },
    "failed-work-outcome": handleFailedWorkOutcome,
  };

  /** Shell-owned failed-work frames.
   * They never reach the chat renderer. */
  function handleFailedWorkMessage(message: FailedWorkFrame): void {
    (failedWorkFrameHandlers as Record<string, (message: FailedWorkFrame) => void>)[message.t](message);
  }

  /** A close releases the pending activation and remembers
   * every recovery still in flight for the resumed tail. */
  function onSocketClosed(): void {
    // An activation awaiting its presentation died with the socket;
    // nothing was sent to the host, so release the row instead of leaving it busy.
    if (pendingFailedPresentation !== undefined) {
      const lost = pendingFailedPresentation;
      pendingFailedPresentation = undefined;
      clearFailedPresentationTimer();
      failedIntents.delete(lost.recoveryId);
      inflightFailed.delete(lost.recoveryId);
      failedWorkView.recoveryNotConfirmed(lost.itemId);
    }
    // Remember every recovery still in flight; the resumed
    // tail is rehydrated first and then each one is looked up exactly once.
    for (const [recoveryId, entry] of inflightFailed) {
      pendingRecoveryLookups.set(recoveryId, { chatId: entry.chatId, itemId: entry.itemId });
    }
    if (failedRowsChat !== undefined) {
      for (const pending of failedWorkView.pendingRecoveries()) {
        pendingRecoveryLookups.set(pending.recoveryId, { chatId: failedRowsChat, itemId: pending.itemId });
      }
    }
  }

  function escapeInlineDecision(): void {
    inlineDecisions[inlineDecisions.length - 1]?.();
    // A commit in flight is not cancellable, and another row's decision may
    // still be open; either way the surface stays open.
    if (inlineDecisions.length > 0) ctx.escapeStack.open("inline-decision");
  }

  function announce(text: string): void {
    failedWorkView.announce(text);
  }

  function refreshGating(): void {
    failedWorkView.refreshGating();
  }

  function onChatPresented(chatId: string | undefined): void {
    resolveFailedPresentation(chatId);
  }

  const frames: ReadonlyMap<string, ShellFrameHandler> = framesOf(
    "early",
    handleFailedWorkMessage,
    ["failed-work", "failed-work-outcome"],
  );

  return {
    mount,
    handleMessage: handleFailedWorkMessage,
    frames,
    announce,
    refreshGating,
    onSocketClosed,
    onChatPresented,
    escapeInlineDecision,
  };
}
