// 8F2: the failed-work surface, its frame routing and the reconnect
// bookkeeping out of main.ts. The moved bodies are the pre-split text; only
// module-scope reads became `ctx.*`. No module-scope mutable state.

import type { RecoveredWork } from "./stopFeature.js";
import type { LocalHostMessage } from "../../client/commandBridge.js";
import { framesOf, type ShellFrames } from "../../client/frameHandler.js";
import type { HostMessage } from "../../wire/protocol.js";
import {
  DISCARDED_SENTENCE,
  ORIGIN_GONE,
  recoveredSentence,
  refusedSentence,
  RETRIED_SENTENCE,
} from "../../presentation/failedWorkCopy.js";
import {
  createFailedWorkView,
  failedWorkViewOutcomeOf,
  type DiscardTarget,
  type FailedWorkRow as FailedWorkRowView,
  type FailedWorkView,
  type RecoverTarget,
  type RetryTarget,
} from "../failedWorkView.js";
import { createFailedWorkTracker } from "../../client/failedWorkTracker.js";
import { mintActionId } from "../../client/resumeToken.js";
import { cardById } from "../../client/overviewLookup.js";
import { isObjectLike } from "../../util/guards.js";
import type {
  ViewPort,
  HostPort,
  ConnectionPort,
} from "../featurePorts.js";
/** Reassigned shell state is read through functions so the call site sees the
 * live value. `stoppedChatId` and `renderRecovered` belong to the stop feature;
 * the retained-work section is passed in for the focus fallback. */
type FailedWorkFeatureCtx = ViewPort & HostPort
  & Pick<ConnectionPort, "connectionIsLive" | "lastOverviewSnapshot"> & {
  recoveredText(): HTMLElement | null;
  stoppedChatId(): string | undefined;
  presentedComposer(): HTMLTextAreaElement | null;
  /** False when the connection could not carry the activation. */
  requestRootActivation(chatId: string): boolean;
  deliverLocal(message: LocalHostMessage): void;
  renderRecovered(work: RecoveredWork): void;
};

type FailedWorkFrame = Extract<HostMessage, { t: "failed-work" | "failed-work-outcome" }>;

export type FailedWorkFeature = {
  mount(): void;
  handleMessage(message: FailedWorkFrame): void;
  readonly frames: ShellFrames;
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
    ctx.escapeStack.open("inline-decision", escapeInlineDecision);
    return () => {
      const index = inlineDecisions.lastIndexOf(handler);
      if (index >= 0) inlineDecisions.splice(index, 1);
      if (inlineDecisions.length === 0) ctx.escapeStack.close("inline-decision");
    };
  }

  /** The chat whose rows the section currently shows; the reconnect lookup key. */
  let failedRowsChat: string | undefined;
  /** The rows last rendered for `failedRowsChat`. */
  let failedRows: readonly FailedWorkRowView[] = [];
  /** Requests without an answer; shared with the terminal client. */
  const requests = createFailedWorkTracker(message => ctx.postToHost(message));
  /** Branch 2: activations in flight before their re-resolved recoveries. */
  type PendingFailedPresentation = RecoverTarget & {
    recoveryId: string;
    timer?: ReturnType<typeof setTimeout>;
  };
  let pendingFailedPresentations: PendingFailedPresentation[] = [];
  /** Bound on activations that are never answered. */
  const FAILED_PRESENTATION_TIMEOUT_MS = 10_000;
  let failedWorkView: FailedWorkView;
  function takePendingFailedPresentations(): PendingFailedPresentation[] {
    const pending = pendingFailedPresentations;
    pendingFailedPresentations = [];
    for (const entry of pending) {
      if (entry.timer !== undefined) clearTimeout(entry.timer);
    }
    return pending;
  }
  function expireFailedPresentation(entry: PendingFailedPresentation): void {
    const index = pendingFailedPresentations.indexOf(entry);
    if (index === -1) return;
    pendingFailedPresentations.splice(index, 1);
    requests.forget(entry.recoveryId);
    failedWorkView.applyOutcome({ kind: "refused", itemId: entry.itemId, recoveryId: entry.recoveryId, reason: "origin-gone" });
    originGoneSentence();
  }

  function failedWorkFocusFallback(): HTMLElement | null {
    return ctx.presentedComposer()
      ?? ctx.recoveredText()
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
    failedWorkView.announce(ORIGIN_GONE);
  }

  function onFailedRecover(target: RecoverTarget): void {
    requests.begin(target, "recover");
    const route = failedWorkTarget(target.chatId);
    if (route === "gone") {
      requests.forget(target.recoveryId);
      failedWorkView.applyOutcome({ kind: "refused", itemId: target.itemId, recoveryId: target.recoveryId, reason: "origin-gone" });
      originGoneSentence();
      return;
    }
    if (route === "live") {
      // §7.4 branch 2: one zero-ACP activation, then one re-resolve on the
      // confirmed presentation. The row stays busy meanwhile.
      if (!ctx.requestRootActivation(target.chatId)) {
        requests.forget(target.recoveryId);
        failedWorkView.recoveryNotConfirmed(target.itemId);
        return;
      }
      // A refused or lost activation produces no frame to correlate, so each
      // pending activation has its own timeout.
      const entry: PendingFailedPresentation = { ...target };
      entry.timer = setTimeout(() => expireFailedPresentation(entry), FAILED_PRESENTATION_TIMEOUT_MS);
      pendingFailedPresentations.push(entry);
      return;
    }
    requests.send(target, "recover");
  }

  function onFailedDiscard(target: DiscardTarget): void {
    requests.begin(target, "discard");
    requests.send(target, "discard");
  }

  /** V9 (D6c): resend an uncertain v2 row with its stored key. The host owns
   * the send and the row's release; this only reports the intent. */
  function onFailedRetry(target: RetryTarget): void {
    requests.begin(target, "retry");
    requests.send(target, "retry");
  }

  /** §7.4 branch 2: re-resolve every pending activation once on a host-confirmed presentation. */
  function resolveFailedPresentation(chatId: string | undefined): void {
    if (pendingFailedPresentations.length === 0) return;
    const pending = takePendingFailedPresentations();
    let originGone = false;
    for (const target of pending) {
      if (chatId === target.chatId) {
        requests.send(target, "recover");
        continue;
      }
      // A refused or different presentation means the origin is gone.
      requests.forget(target.recoveryId);
      failedWorkView.applyOutcome({ kind: "refused", itemId: target.itemId, recoveryId: target.recoveryId, reason: "origin-gone" });
      originGone = true;
    }
    if (originGone) originGoneSentence();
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

  /** The `failed-work-outcome` frame. Its checks inspect `kind` (and the pending
   * lookup entry), with `refused` as the fall-through, so it stays ordered code. */
  function handleFailedWorkOutcome(message: Extract<HostMessage, { t: "failed-work-outcome" }>): void {
    const request = requests.settle(message);
    if (request === undefined) return;
    const { itemId, intent, wasLookup } = request;
    const chatId = typeof message.chatId === "string" ? message.chatId : ctx.session.currentChatId ?? "";
    const present = failedRows.some(row => row.itemId === itemId);
    const outcome = failedWorkViewOutcomeOf(message, itemId);
    if (outcome.kind === "recovered") {
      const destination = outcome.destination ?? "draft";
      const resolution = outcome.resolution ?? "direct";
      const text = typeof message.text === "string" ? message.text : "";
      if (destination === "draft") {
        // The host already wrote this tab's draft; mirror it, never re-send.
        ctx.deliverLocal({ t: "draft-recovered", chatId, text, source: "recovery" });
      } else {
        ctx.renderRecovered({ recordId: message.recordId ?? "", text });
        ctx.recoveredText()?.focus();
      }
      if (present) {
        failedWorkView.applyOutcome(outcome);
      } else {
        // The resumed tail already dropped the committed row; announce once.
        failedWorkView.announce(recoveredSentence(destination, resolution));
      }
      return;
    }
    if (outcome.kind === "discarded") {
      if (present) failedWorkView.applyOutcome(outcome);
      else failedWorkView.announce(DISCARDED_SENTENCE);
      return;
    }
    if (outcome.kind === "retried") {
      if (present) failedWorkView.applyOutcome(outcome);
      else failedWorkView.announce(RETRIED_SENTENCE);
      return;
    }
    if (outcome.kind === "pending") {
      if (present) failedWorkView.applyOutcome(outcome);
      return;
    }
    if (outcome.kind === "conflict") {
      failedWorkView.applyOutcome(outcome);
      return;
    }
    if (outcome.kind === "failed") {
      if (intent === "retry") failedWorkView.retryFailed(itemId, outcome.reason);
      else failedWorkView.applyOutcome(outcome);
      return;
    }
    if (outcome.kind === "unknown") {
      if (wasLookup && present) failedWorkView.recoveryNotConfirmed(itemId);
      else failedWorkView.applyOutcome(outcome);
      return;
    }
    // refused: the composition root names the operation and the sentence.
    if (intent === "retry") {
      failedWorkView.retryFailed(itemId, outcome.reason);
      return;
    }
    failedWorkView.applyOutcome(outcome);
    failedWorkView.announce(refusedSentence(intent, outcome.reason));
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
      // A row is not removed optimistically. A host removal that
      // races its own outcome keeps the row until that answer arrives.
      const rows = requests.withUnanswered(chatId, Array.isArray(message.rows) ? message.rows : [], failedRows);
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
      failedRows = rows;
      // A snapshot tail rehydrates silently; the in-flight lookups run after it.
      if (message.live !== true) requests.snapshotArrived(chatId);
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
    // Activations awaiting their presentation died with the socket;
    // nothing was sent to the host, so release every row instead of leaving it busy.
    if (pendingFailedPresentations.length > 0) {
      const lost = takePendingFailedPresentations();
      for (const target of lost) {
        requests.forget(target.recoveryId);
        failedWorkView.recoveryNotConfirmed(target.itemId);
      }
    }
    // Remember every recovery still in flight; the resumed
    // tail is rehydrated first and then each one is looked up exactly once.
    const chatId = failedRowsChat;
    requests.socketClosed(chatId === undefined ? [] : failedWorkView.pendingRecoveries().map(pending => ({ chatId, ...pending })));
  }

  function escapeInlineDecision(): void {
    inlineDecisions[inlineDecisions.length - 1]?.();
    // A commit in flight is not cancellable, and another row's decision may
    // still be open; either way the surface stays open.
    if (inlineDecisions.length > 0) ctx.escapeStack.open("inline-decision", escapeInlineDecision);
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

  const frames: ShellFrames = framesOf(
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
