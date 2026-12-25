// The queue delivery controller out of createPromptDelivery. Owns the
// chat-lifetime FIFO, the in-flight delivery state cell and the drain/settle
// branch table; promptDelivery supplies the late-bound prompt thunk.

import { RequestError } from "@agentclientprotocol/sdk/unstable";
import { AttachmentSendError, type AttachmentNotice } from "../attachments/blockBuilder.js";
import type { AttachmentDraft } from "../attachments/attachmentDraft.js";
import { PromptTooLargeError } from "../attachments/promptBudget.js";
import { MAY_HAVE_RUN_REASON, NOT_SENT_CANCELLED_REASON } from "../domain/failedWorkReasons.js";
import type { ChatAggregateDeps, GenerationOwner, PromptSendOptions } from "./chatTypes.js";
import {
  beginDelivery,
  clearCancelFor,
  clearDeliveryCancel,
  clearDeferredRestore,
  clearHandoff,
  deferredRestoreOf,
  deliveryCancelOf,
  deliveryRowOf,
  markCancelledRestored,
  markDeliverySent,
  promptSent as deliveryPromptSent,
  resetDeliveryRestore,
  restoredFlagOf,
  type DeliveryCancelHandle,
} from "./chatDeliveryState.js";
import { createDeliveryCell } from "./deliveryCell.js";
import type { LifecycleState } from "../connection/lifecycle.js";
import type { ProtocolVersion } from "../domain/agentProtocol.js";
import {
  createPromptQueue,
  type QueuedPromptItem,
  type QueuedPromptProjection,
  type QueuedPromptSettlement,
  type QueuedPromptSettled,
  type UnsentRow,
} from "./promptQueue.js";
import { establishmentError, mayCreateSession, type SessionBinding } from "../connection/sessionBinding.js";
import { chatDebug, chatNow, redactDetail } from "./chatDebug.js";
import { classifyPromptFailure } from "../util/errors.js";
import { errorMessage } from "../util/errorMessage.js";
import type { RecordSpec } from "./agentMessages.js";
import type { TurnState } from "../domain/turn.js";

/** Every non-delivery fact the queue controller reads. */
export type QueueDeliveryCtx = {
  readonly deps: ChatAggregateDeps;
  owns(owner: GenerationOwner): boolean;
  /** `session/rewind` is under way: nothing may be sent until it ends. */
  rewinding(): boolean;
  isDisposed(): boolean;
  current(): GenerationOwner | undefined;
  lifecycle(): LifecycleState;
  turn(): TurnState;
  binding(): SessionBinding;
  /** True until a prompt is actually sent in a session this chat created. */
  firstPromptPending(): boolean;
  protocolVersionOf(owner: GenerationOwner): ProtocolVersion | undefined;
  nextQueueId(): string;
  emitRecord(record: RecordSpec): void;
  promptFailureSpec(error: unknown, localDetail: string, protocol: ProtocolVersion | undefined): RecordSpec;
};

export type QueueDeliveryOptions = {
  /** Late-bound call into promptDelivery's `prompt()`. */
  prompt: (
    text: string,
    attachments?: readonly AttachmentDraft[],
    options?: PromptSendOptions,
  ) => Promise<AttachmentNotice[] | undefined>;
};

export type QueueClosedNotice =
  | { readonly key: "queue.cleared-closed" }
  | { readonly key: "queue.cleared-next"; readonly count: number };

export type QueueDelivery = {
  enqueuePrompt(
    text: string,
    attachments?: readonly AttachmentDraft[],
    actionId?: string,
    idempotencyKey?: string,
  ): QueuedPromptProjection;
  enqueueNextPrompt(
    text: string,
    attachments?: readonly AttachmentDraft[],
    options?: {
      actionId?: string;
      idempotencyKey?: string;
      onSettled?: QueuedPromptSettled;
      settleAfterAcceptance?: true;
    },
  ): QueuedPromptProjection;
  removeQueued(id: string): boolean;
  clearQueued(includeNext?: boolean): void;
  queuedPromptText(id: string): { found: true; text: string } | { found: false };
  queueProjectionNow(): QueuedPromptProjection;
  waitingCount(): number;
  queuePaused(): boolean;
  schedulePrompt(
    text: string,
    attachments: readonly AttachmentDraft[] | undefined,
    sendAt: number,
    actionId?: string,
    idempotencyKey?: string,
  ): QueuedPromptProjection;
  updateScheduled(id: string, change: { text?: string; sendAt?: number }): boolean;
  sendScheduled(id: string): boolean;
  restoreUnsent(rows: readonly (UnsentRow & { actionId?: string; idempotencyKey?: string })[]): void;
  unsentRows(): UnsentRow[];
  /** A message on its way that the agent was not given yet. */
  noteUnsent(message: UnsentMessage): void;
  settleUnsent(message: UnsentMessage): void;
  discardForClose(options: {
    announce(notice: QueueClosedNotice): void;
    cancel: boolean;
  }): void;
  notifyQueuedChange(): void;
  settleDroppedQueued(dropped: readonly QueuedPromptItem[]): void;
  pauseQueueOnStop(owner: GenerationOwner): void;
  resumeQueue(): boolean;
  scheduleQueueDrain(owner: GenerationOwner): void;
  settleInFlightDelivery(): Promise<void>;
  notePromptSent(owner: GenerationOwner): void;
  heldPromptCancelOf(owner: GenerationOwner | undefined): boolean;
  waitingLength(): number;
  beginDirectHandoff(item: QueuedPromptItem, cancelHandle?: DeliveryCancelHandle): void;
  markDirectSent(item: QueuedPromptItem): void;
  clearDirectHandoff(item: QueuedPromptItem): void;
};

type UnsentMessage = Pick<QueuedPromptItem, "text" | "attachments" | "missingAttachments" | "sendAt">;

/** A scheduled message this much past its time is held instead of sent: the
 * computer slept, or the chat was not ready. */
export const SCHEDULE_LATE_MS = 15 * 60_000;
/** The longest wait between two looks at the clock. A timer does not run while
 * the computer sleeps, and the clock can be changed. */
const SCHEDULE_CHECK_MS = 30_000;

/** The user cancelled this delivery before the agent inserted it. */
export class PromptCancelledError extends Error {
  constructor() {
    super("the message was cancelled before the agent received it");
    this.name = "PromptCancelledError";
  }
}

export function createQueueDelivery(ctx: QueueDeliveryCtx, options: QueueDeliveryOptions): QueueDelivery {
  const { prompt } = options;
  // The delivery cell is owned here; its only change callback is the queue
  // projection push.
  const deliveryCell = createDeliveryCell(notifyQueuedChange);
  // Chat-lifetime FIFO prompt queue — closure scope beside
  // the aggregate's session options, deliberately NOT owner scope, so it
  // survives the owner swap aggregate reconnect() performs (Pattern 2).
  const queue = createPromptQueue(() => ctx.nextQueueId());

  // The attempt currently settling, so teardown can let its failure
  // land before close() resolves and the stop surfaces read failed work.
  // 8A: deliberately outside the union — this is the in-flight promise, not a
  // presentation phase; a v1 handoff row leaves at promptSent while the
  // attempt still settles, so the handle legitimately outlives the phase.
  let queuedDelivery: Promise<void> | undefined;
  /** v2 extension `dev.schaltpult/heldPromptCancel`, read from THIS connection. */
  const heldPromptCancelOf = (owner: GenerationOwner | undefined): boolean =>
    owner?.connection?.peer.protocolVersion === 2 && owner.capabilities?.heldPromptCancel === true;
  const deliveryProtocolOf = (owner: GenerationOwner): "v1" | "v2" =>
    ctx.protocolVersionOf(owner) === 2 ? "v2" : "v1";
  /** A delivering row is cancellable only while the delivery has its own
   *  cancel handle; Stop clears it before the in-flight -32800 arrives. */
  const canCancelDelivering = (owner: GenerationOwner | undefined): boolean =>
    heldPromptCancelOf(owner) && deliveryCancelOf(deliveryCell.get()) !== undefined;

  /** The one wire-safe projection of the current delivery + queue. */
  function queueProjectionNow(): QueuedPromptProjection {
    const row = deliveryRowOf(deliveryCell.get());
    return queue.projection(row?.item, row?.state ?? "delivering", canCancelDelivering(ctx.current()));
  }
  function notifyQueuedChange(): void {
    ctx.deps.onQueuedChange?.(queueProjectionNow());
    ctx.deps.onUnsentChange?.();
  }

  /** Messages that left the queue but not this host yet. */
  const inHand = new Set<UnsentMessage>();
  function noteUnsent(message: UnsentMessage): void {
    inHand.add(message);
    ctx.deps.onUnsentChange?.();
  }
  function settleUnsent(message: UnsentMessage): void {
    if (inHand.delete(message)) ctx.deps.onUnsentChange?.();
  }
  function unsentRows(): UnsentRow[] {
    return [...inHand, ...queue.nextItems(), ...queue.items(), ...queue.scheduledItems()].map((item) => {
      const missing = (item.missingAttachments ?? 0) + item.attachments.length;
      return {
        text: item.text,
        ...(missing > 0 ? { missing } : {}),
        ...(item.sendAt !== undefined ? { sendAt: item.sendAt } : {}),
      };
    });
  }

  // --- Scheduled rows --------------------------------------------------------

  let cancelWake: (() => void) | undefined;
  function wakeAfter(ms: number, run: () => void): () => void {
    if (ctx.deps.wakeAfter !== undefined) return ctx.deps.wakeAfter(ms, run);
    const timer = setTimeout(run, ms);
    timer.unref?.();
    return () => clearTimeout(timer);
  }
  /** Look at the clock: send what is due, hold what is too late, sleep until the next. */
  function checkSchedule(): void {
    cancelWake?.();
    cancelWake = undefined;
    if (ctx.isDisposed()) return;
    const now = chatNow(ctx.deps);
    const owner = ctx.current();
    const sendable = owner?.connection !== undefined && ctx.lifecycle().phase === "ready"
      && establishmentError(ctx.binding()) === undefined;
    for (const item of queue.scheduledItems()) {
      if (item.held !== undefined || item.sendAt! > now) continue;
      if (now - item.sendAt! > SCHEDULE_LATE_MS) {
        queue.holdLate(item.id);
        notifyQueuedChange();
      } else if (sendable) {
        const due = queue.takeScheduled(item.id)!;
        deliveryCell.set(resetDeliveryRestore(deliveryCell.get()));
        queue.append(due);
        notifyQueuedChange();
        scheduleQueueDrain(owner);
      }
    }
    armSchedule();
  }
  function armSchedule(): void {
    cancelWake?.();
    cancelWake = undefined;
    if (ctx.isDisposed()) return;
    const next = queue.scheduledItems().find((item) => item.held === undefined);
    if (next === undefined) return;
    const left = next.sendAt! - chatNow(ctx.deps);
    // An overdue row waits for a ready chat; look again soon.
    cancelWake = wakeAfter(left <= 0 ? 1_000 : Math.min(left, SCHEDULE_CHECK_MS), checkSchedule);
  }
  function schedulePrompt(
    text: string,
    attachments: readonly AttachmentDraft[] | undefined,
    sendAt: number,
    actionId?: string,
    idempotencyKey?: string,
  ): QueuedPromptProjection {
    queue.schedule(text, attachments ?? [], sendAt, actionId, idempotencyKey);
    notifyQueuedChange();
    armSchedule();
    return queueProjectionNow();
  }
  function updateScheduled(id: string, change: { text?: string; sendAt?: number }): boolean {
    const item = queue.updateScheduled(id, change);
    if (item === undefined) return false;
    if (change.text !== undefined && item.actionId !== undefined) ctx.deps.onQueuedItemEdited?.(item.actionId, item.text);
    notifyQueuedChange();
    armSchedule();
    return true;
  }
  function sendScheduled(id: string): boolean {
    const item = queue.takeScheduled(id);
    if (item === undefined) return false;
    deliveryCell.set(resetDeliveryRestore(deliveryCell.get()));
    const owner = ctx.current();
    const v2 = owner !== undefined && ctx.protocolVersionOf(owner) === 2;
    if (owner !== undefined && mayDispatch(owner) && (v2 || ctx.turn().phase === "idle")) {
      dispatch(owner, item, v2 ? "next" : "queued", "scheduled prompt");
    } else {
      if (v2) queue.appendNext(item);
      else queue.append(item);
      notifyQueuedChange();
      if (owner !== undefined) scheduleQueueDrain(owner);
    }
    armSchedule();
    return true;
  }
  function restoreUnsent(rows: readonly (UnsentRow & { actionId?: string; idempotencyKey?: string })[]): void {
    if (rows.length === 0) return;
    queue.restore(rows);
    notifyQueuedChange();
  }
  /** prompt() guard-throws are HOLD conditions,
   * not delivery failures — kept beside the guard stack at the head of
   * prompt() so the strings cannot drift. Everything after the guards is a
   * fail-drop (the existing failure path drops that one item). */
  const HOLD_PROMPT_ERRORS = new Set([
    "chat is not ready",
    "chat disposed or not started",
    "a turn is already in progress",
    "a first send is already in progress",
  ]);
  /** / gap: an owner-carrying queued item left the FIFO without a
   * delivery (Remove, Clear, stop, teardown). Its acceptance record must leave
   * `accepted`, but the approved queue contract treats that as a drop — one
   * clear/remove notice, never a `Failed to send` row. Ownerless items have no
   * record. */
  function notifyItemSettled(
    item: QueuedPromptItem,
    outcome: QueuedPromptSettlement,
    detail?: { reason?: string; failureKind?: string },
  ): void {
    if (item.onSettled === undefined) return;
    try {
      item.onSettled(outcome, detail);
    } catch (error) {
      ctx.deps.log.error(`chatAggregate: queued item settlement callback failed: ${errorMessage(error)}`);
    }
  }
  function settleDroppedQueued(dropped: readonly QueuedPromptItem[]): void {
    for (const item of dropped) {
      if (item.actionId !== undefined) {
        try {
          ctx.deps.onQueuedItemDropped?.(item.actionId);
        } catch (error) {
          // The item already left the FIFO: a failed settlement leaves its acceptance record behind.
          ctx.deps.log.error(`chatAggregate: dropped queued item settlement failed: ${errorMessage(error)}`);
        }
      }
      notifyItemSettled(item, "dropped");
    }
  }
  /** User Stop keeps the queued rows on both protocols and pauses the FIFO
   * when any remain. The in-flight/held prompt still settles as today. */
  function pauseQueueOnStop(_owner: GenerationOwner): void {
    // Stop owns the in-flight prompt now: its -32800 is a failed-work row or
    // the ownerless restore/notice, not a user row cancel.
    const hadCancel = deliveryCancelOf(deliveryCell.get()) !== undefined;
    deliveryCell.set(clearDeliveryCancel(deliveryCell.get()));
    const paused = queue.pause();
    if (hadCancel || paused) notifyQueuedChange();
  }
  /** Clear the pause; if idle the head drains immediately, else at settlement. */
  function resumeQueue(): boolean {
    if (!queue.resume()) return false;
    notifyQueuedChange();
    const current = ctx.current();
    if (current !== undefined) scheduleQueueDrain(current);
    return true;
  }
  /** The one post-dequeue settlement branch table — the
   * seam later semantic plans extend (51-NORMATIVE §Disposition 2). */
  type QueuedDeliveryAttempt = {
    readonly owner: GenerationOwner;
    readonly item: QueuedPromptItem;
    readonly protocol: "v1" | "v2";
    readonly firstPrompt: boolean;
    readonly kind: "queued" | "next";
  };
  /** The withdrawn exit: the user withdrew the queued row before insertion. */
  function settleWithdrawn(
    owner: GenerationOwner,
    head: QueuedPromptItem,
    clearDelivering: () => void,
  ): void {
    // The user withdrew this queued row before insertion: it disappears
    // without a failed-work row, exactly like a queued removal.
    queue.noteRemoved();
    clearDelivering();
    settleDroppedQueued([head]);
    scheduleQueueDrain(owner);
  }

  /** The hold exit: a guard-throw re-inserts the item without a settlement. */
  function settleHold(
    head: QueuedPromptItem,
    attemptKind: "queued" | "next",
    clearDelivering: () => void,
  ): void {
    // A hold is not a settlement — no port call, no
    // notice, and the item loses its handoff marker on re-insert.
    clearDelivering();
    if (ctx.isDisposed()) {
      // A closed chat can never deliver this item — settle it
      // rather than re-queue it into a queue nothing drains.
      settleDroppedQueued([head]);
      return;
    }
    if (attemptKind === "next") queue.unshiftNext(head);
    else queue.unshift(head);
    notifyQueuedChange();
  }

  /** The owner-carrying exit: one failed/sent record under the acceptance id. */
  function settleOwnerCarrying(
    error: unknown,
    owner: GenerationOwner,
    head: QueuedPromptItem,
    actionId: string | undefined,
    v2: boolean,
    clearDelivering: () => void,
  ): void {
    // An owner-carrying attempt (or a retried next row) has exactly
    // one record — the failed-work row. No transcript notice row and no
    // native draft restore; the acceptance owner is the only consumer.
    clearDelivering();
    const classification = classifyPromptFailure(error);
    if (classification.outcome === "cancelled") {
      if (v2) {
        // V9 (D6b): `-32800` means the agent never inserted this
        // submission (Stop, close). It is a failed row, not a sent one.
        queue.noteSettled("failed");
        notifyQueuedChange();
        if (actionId !== undefined) {
          ctx.deps.onQueuedDeliverySettled?.({
            actionId,
            outcome: "failed",
            reason: NOT_SENT_CANCELLED_REASON,
          });
        }
        notifyItemSettled(head, "failed", { reason: NOT_SENT_CANCELLED_REASON });
      } else {
        if (actionId !== undefined) ctx.deps.onQueuedDeliverySettled?.({ actionId, outcome: "sent" });
        notifyItemSettled(head, "sent");
      }
    } else {
      queue.noteSettled(classification.outcome);
      notifyQueuedChange();
      // V9 (D6c): a v2 response that never arrived leaves insertion
      // unknown; an answer that was not -32800 keeps today's reason.
      const reason = v2 && classification.outcome === "uncertain" && !(error instanceof RequestError)
        ? MAY_HAVE_RUN_REASON
        : errorMessage(error);
      if (actionId !== undefined) {
        ctx.deps.onQueuedDeliverySettled?.({
          actionId,
          outcome: classification.outcome,
          reason,
          ...(classification.outcome === "failed" ? { failureKind: classification.failureKind } : {}),
        });
      }
      notifyItemSettled(head, classification.outcome, {
        reason,
        ...(classification.outcome === "failed" ? { failureKind: classification.failureKind } : {}),
      });
    }
    scheduleQueueDrain(owner);
  }

  /** The v2 restore exit: an ownerless v2 cancellation restores one draft. */
  function settleV2Restore(
    owner: GenerationOwner,
    head: QueuedPromptItem,
    clearDelivering: () => void,
  ): void {
    // V9 (D6b, VS Code): no failed-work owner — restore the first
    // cancelled held prompt's draft and notice the rest.
    // The sent row is this delivery's own handoff marker; without an
    // acceptance owner no later settlement will remove it.
    clearDelivering();
    if (ctx.owns(owner) && !restoredFlagOf(deliveryCell.get())) {
      deliveryCell.set(markCancelledRestored(deliveryCell.get()));
      ctx.deps.onQueuedDeliveryFailure?.({
        text: head.text,
        attachments: head.attachments,
        reason: NOT_SENT_CANCELLED_REASON,
      });
    }
    ctx.emitRecord({ code: "prompt.failed", params: { detail: NOT_SENT_CANCELLED_REASON } });
    notifyItemSettled(head, "failed", { reason: NOT_SENT_CANCELLED_REASON });
    scheduleQueueDrain(owner);
  }

  /** The too-large exit: hand back draft/chips, record and fail-drop. */
  function settleTooLarge(
    error: PromptTooLargeError,
    owner: GenerationOwner,
    head: QueuedPromptItem,
    clearDelivering: () => void,
  ): void {
    // The item was already dequeued and its draft/chips cleared
    // at accept — hand both back so the failure is recoverable, then
    // fail-drop (no unshift: an oversized frame cannot succeed on retry).
    clearDelivering();
    if (ctx.owns(owner)) {
      ctx.deps.onQueuedDeliveryFailure?.({
        text: head.text,
        attachments: head.attachments,
        reason: error.message,
      });
    }
    ctx.emitRecord({ code: "prompt.failed", params: { detail: error.message } });
    notifyItemSettled(head, "failed", { reason: error.message });
    scheduleQueueDrain(owner);
  }

  /** The fail-drop exit: every other failure records and advances the queue. */
  function settleFailDrop(
    error: unknown,
    owner: GenerationOwner,
    head: QueuedPromptItem,
    v2: boolean,
    clearDelivering: () => void,
  ): void {
    // Per-attachment failures keep their detail —
    // the queued item's chips were already cleared at queue accept,
    // so the notice is the only surface left (drop stays, CONTEXT).
    const failure: RecordSpec = error instanceof AttachmentSendError
      ? { code: "prompt.failed", params: { detail: `attachments could not be read: ${error.failures.map((fl) => `${fl.name} (${fl.reason})`).join(", ")}` } }
      : ctx.promptFailureSpec(error, redactDetail(ctx.deps.redact, errorMessage(error)), v2 ? 2 : 1);
    // Fail-drop: prompt()'s catch already withdrew the echo; the notice
    // mirrors chatService.submitPrompt's host row (queued deliveries
    // never touch the panel prompt-error draft-restore).
    clearDelivering();
    ctx.emitRecord(failure);
    notifyItemSettled(head, "failed", { reason: errorMessage(error) });
    scheduleQueueDrain(owner);
  }

  /** The failure branch of a queued delivery's prompt(): every path ends in a
   * drain except holds and cancels, exactly as the inline catch did. */
  function settleQueuedFailure(
    error: unknown,
    attempt: QueuedDeliveryAttempt,
    actionId: string | undefined,
    userCancelled: boolean,
    clearDelivering: () => void,
  ): void {
    const { owner, item: head, protocol, kind: attemptKind } = attempt;
    const v2 = protocol === "v2";
    if (
      attemptKind === "queued"
      && userCancelled
      && (error instanceof PromptCancelledError || classifyPromptFailure(error).outcome === "cancelled")
    ) {
      settleWithdrawn(owner, head, clearDelivering);
      return;
    }
    if (error instanceof Error && HOLD_PROMPT_ERRORS.has(error.message)) {
      settleHold(head, attemptKind, clearDelivering);
      return;
    }
    if (actionId !== undefined || head.onSettled !== undefined) {
      settleOwnerCarrying(error, owner, head, actionId, v2, clearDelivering);
      return;
    }
    if (v2 && classifyPromptFailure(error).outcome === "cancelled") {
      settleV2Restore(owner, head, clearDelivering);
      return;
    }
    if (error instanceof PromptTooLargeError) {
      settleTooLarge(error, owner, head, clearDelivering);
      return;
    }
    settleFailDrop(error, owner, head, v2, clearDelivering);
  }

  /** The success tail of a queued delivery: callbacks run outside the delivery try. */
  function settleQueuedDelivered(
    owner: GenerationOwner,
    head: QueuedPromptItem,
    actionId: string | undefined,
    firstPrompt: boolean,
    clearDelivering: () => void,
  ): void {
    const deferred = deferredRestoreOf(deliveryCell.get());
    if (deferred !== undefined) {
      deliveryCell.set(clearDeferredRestore(deliveryCell.get()));
      if (ctx.owns(owner)) {
        ctx.deps.onQueuedDeliveryFailure?.({
          text: deferred.text,
          attachments: deferred.attachments,
          reason: NOT_SENT_CANCELLED_REASON,
        });
      }
    }
    try {
      const sessionId = owner.sessionId; // may have just been created by this delivery
      if (ctx.owns(owner) && sessionId !== undefined) {
        ctx.deps.onQueuedDelivery?.({ text: head.text, firstPrompt, sessionId });
      }
      // Settle under the acceptance owner regardless of
      // ownership — a delivery that completed during teardown still settles.
      if (actionId !== undefined) {
        ctx.deps.onQueuedDeliverySettled?.({ actionId, outcome: "sent" });
      }
      notifyItemSettled(head, "sent");
    } catch (error) {
      // The prompt was delivered: post-success callbacks are deliberately best-effort.
      ctx.deps.log.warn(`chatAggregate: queued delivery callback failed: ${errorMessage(error)}`);
    }
    try {
      clearDelivering();
    } catch (error) {
      // The prompt was delivered; clearing the marker is best-effort and cannot reclassify it.
      ctx.deps.log.warn(`chatAggregate: queued delivery marker push failed: ${errorMessage(error)}`);
    }
  }

  function settleQueuedDelivery(attempt: QueuedDeliveryAttempt): Promise<void> {
    const { owner, item: head, protocol, firstPrompt } = attempt;
    const actionId = head.actionId;
    const v2 = protocol === "v2";
    // A held-prompt cancel is a silent drop: no failed-work row for this head.
    let userCancelled = false;
    const cancelController = heldPromptCancelOf(owner)
      ? new AbortController()
      : undefined;
    // V9 (D6a): on v2 every delivery keeps its queue row (ownerless VS Code
    // items included) until insertion — "sent, waiting for the agent".
    const cancelHandle: DeliveryCancelHandle | undefined = cancelController === undefined
      ? undefined
      : {
          id: head.id,
          cancel: () => {
            userCancelled = true;
            cancelController.abort();
          },
        };
    deliveryCell.transition((state) => beginDelivery(state, head, protocol, cancelHandle));
    const clearDelivering = (): void => {
      deliveryCell.transition((state) => clearHandoff(state, head));
    };
    return (async () => {
      // Only the RPC decides delivered-vs-failed. The host-side
      // callbacks that follow a success run outside this try, so a throwing
      // history/settle/listener can never reclassify an executed prompt as
      // "the agent did not run this message".
      let delivered = false;
      try {
        await prompt(head.text, head.attachments.length > 0 ? head.attachments : undefined, {
          origin: "queued" as const,
          onHandOver: () => settleUnsent(head),
          ...(head.idempotencyKey !== undefined ? { idempotencyKey: head.idempotencyKey } : {}),
          ...(head.settleAfterAcceptance === true ? { settleAfterAcceptance: true } : {}),
          ...(cancelController !== undefined ? { signal: cancelController.signal } : {}),
          onSent: () => {
            if (v2) deliveryCell.transition((state) => markDeliverySent(state, head));
            const sessionId = owner.sessionId; // may have just been created by this delivery
            if (sessionId !== undefined) {
              ctx.deps.onQueuedSent?.({ text: head.text, firstPrompt, sessionId });
            }
          },
        });
        delivered = true;
      } catch (error) {
        // Before the branches: a held row goes back into the queue.
        settleUnsent(head);
        settleQueuedFailure(error, attempt, actionId, userCancelled, clearDelivering);
        return;
      }
      if (delivered) {
        settleQueuedDelivered(owner, head, actionId, firstPrompt, clearDelivering);
      }
      // The next item attempts immediately on fail-drop (idle, no
      // operation) or waits for this delivery's own settle otherwise.
      scheduleQueueDrain(owner);
    })().finally(() => {
      deliveryCell.set(clearCancelFor(deliveryCell.get(), head.id));
    });
  }
  /** Deferred dequeue — armed from prompt()'s
   * outer finally (EVERY settle path incl. the cancelled return) and from
   * ready-state transitions; runs after prompt() fully returned so it can
   * never re-enter while the operation slot is held. */
  function scheduleQueueDrain(owner: GenerationOwner): void {
    queueMicrotask(() => {
      if (queue.waitingLength() === 0 || queue.paused() || !mayDispatch(owner)) return;
      // Send-now next rows drain first, as soon as the operation slot is
      // free — not gated on turn idle (they exist only on v2).
      const next = queue.shiftNext();
      if (next !== undefined) {
        dispatch(owner, next, "next", "next prompt");
        return;
      }
      // Queue work drains only after the running turn settles, on every
      // protocol. prompt()'s v2 mid-turn allowance serves direct sends.
      if (ctx.turn().phase !== "idle") return;
      const head = queue.shift();
      if (head === undefined) return;
      dispatch(owner, head, "queued", "prompt");
    });
  }
  /** May a queued prompt go out on this connection at this moment? */
  function mayDispatch(owner: GenerationOwner): boolean {
    if (!ctx.owns(owner) || ctx.isDisposed()) return false;
    if (!owner.connection) return false; // no live connection yet — HOLD
    if (ctx.rewinding()) return false; // HOLD: the history is being cut
    if (owner.operation !== undefined) return false; // a send owns the slot (incl. creatingSession)
    if (ctx.lifecycle().phase !== "ready") return false; // HOLD — not a fail-drop
    // Hold on EVERY non-deliverable binding state,
    // gated BEFORE prompt() is ever called (auth-required, failed-open,
    // restoration-required, opening-existing — even when a sessionId is
    // retained, e.g. a failed restore after auth). establishmentError is
    // undefined exactly for provisional/established; string matching below
    // stays only as a backstop for raced in-flight guards.
    if (establishmentError(ctx.binding()) !== undefined) return false;
    return owner.sessionId !== undefined || mayCreateSession(ctx.binding());
  }
  function dispatch(owner: GenerationOwner, item: QueuedPromptItem, kind: "queued" | "next", label: string): void {
    chatDebug(ctx.deps, owner.identity, `${label} dequeued for delivery (remaining=${queue.waitingLength()})`);
    inHand.add(item); // still unsent; the change below reports it
    notifyQueuedChange();
    const attempt = settleQueuedDelivery({
      owner,
      item,
      protocol: deliveryProtocolOf(owner),
      firstPrompt: ctx.firstPromptPending(),
      kind,
    });
    queuedDelivery = attempt;
    const release = (): void => { if (queuedDelivery === attempt) queuedDelivery = undefined; };
    void attempt.then(release, release);
  }
  /** The delivering item's failure settles asynchronously after
   * its prompt rejects during retirement. Wait for it (bounded, so a stuck
   * attempt can never wedge close) so the failed row exists before the stop
   * decision is read. */
  async function settleInFlightDelivery(): Promise<void> {
    const delivery = queuedDelivery;
    if (delivery === undefined) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const bound = new Promise<void>((done) => {
      timer = setTimeout(done, 2_000);
      timer.unref?.();
    });
    try {
      await Promise.race([delivery.catch(() => undefined), bound]);
    } finally {
      if (timer !== undefined) clearTimeout(timer);
    }
  }

  /** The promptSent turn event clears the v1 handoff row
   * (v2 keeps it through insertion); it is the one transition applyTurn owns. */
  function notePromptSent(owner: GenerationOwner): void {
    deliveryCell.transition((state) => deliveryPromptSent(state, ctx.protocolVersionOf(owner)));
  }

  function enqueuePrompt(
    text: string,
    attachments?: readonly AttachmentDraft[],
    actionId?: string,
    idempotencyKey?: string,
  ): QueuedPromptProjection {
    // A fresh submission starts a new held-batch: its first cancelled row
    // may restore the draft again (D6b).
    deliveryCell.set(resetDeliveryRestore(deliveryCell.get()));
    queue.enqueue(text, attachments ?? [], actionId, idempotencyKey);
    notifyQueuedChange();
    const current = ctx.current();
    if (current !== undefined) chatDebug(ctx.deps, current.identity, `prompt queued (depth=${queue.length()}, chat=${ctx.lifecycle().phase}, turn=${ctx.turn().phase})`);
    if (current !== undefined) scheduleQueueDrain(current);
    return queueProjectionNow();
  }

  function enqueueNextPrompt(
    text: string,
    attachments?: readonly AttachmentDraft[],
    options?: {
      actionId?: string;
      idempotencyKey?: string;
      onSettled?: QueuedPromptSettled;
      settleAfterAcceptance?: true;
    },
  ): QueuedPromptProjection {
    deliveryCell.set(resetDeliveryRestore(deliveryCell.get()));
    queue.enqueueNext(
      text,
      attachments ?? [],
      options?.actionId,
      options?.idempotencyKey,
      options?.onSettled,
      options?.settleAfterAcceptance,
    );
    notifyQueuedChange();
    const current = ctx.current();
    if (current !== undefined) {
      chatDebug(ctx.deps, current.identity, `send-now queued for next (next=${queue.nextItems().length}, turn=${ctx.turn().phase})`);
      scheduleQueueDrain(current);
    }
    return queueProjectionNow();
  }

  function removeQueued(id: string): boolean {
    const cancel = deliveryCancelOf(deliveryCell.get());
    if (cancel?.id === id && heldPromptCancelOf(ctx.current())) {
      cancel.cancel();
      return true;
    }
    const entry = queue.removeEntry(id);
    if (entry !== undefined) {
      notifyQueuedChange();
      if (entry.kind === "scheduled") armSchedule();
      settleDroppedQueued([entry.item]);
      return true;
    }
    return false;
  }

  function queuedPromptText(id: string): { found: true; text: string } | { found: false } {
    const row = deliveryRowOf(deliveryCell.get());
    if (row?.item.id === id) return { found: true, text: row.item.text };
    const item = queue.find(id);
    return item !== undefined ? { found: true, text: item.text } : { found: false };
  }

  function clearQueued(includeNext = false): void {
    if (includeNext) {
      const queued = queue.items();
      const next = queue.nextItems();
      if (queued.length === 0 && next.length === 0) return;
      queue.discardAll();
      notifyQueuedChange();
      settleDroppedQueued([...queued, ...next]);
      return;
    }
    if (queue.length() === 0) return;
    const dropped = queue.items();
    queue.clear();
    notifyQueuedChange();
    settleDroppedQueued(dropped);
  }

  function beginDirectHandoff(item: QueuedPromptItem, cancelHandle?: DeliveryCancelHandle): void {
    deliveryCell.transition((state) => beginDelivery(state, item, "v2", cancelHandle));
  }

  function markDirectSent(item: QueuedPromptItem): void {
    deliveryCell.transition((state) => markDeliverySent(state, item));
  }

  function clearDirectHandoff(item: QueuedPromptItem): void {
    deliveryCell.transition((state) => clearHandoff(state, item));
  }

  function waitingCount(): number {
    return queue.waitingLength();
  }

  function discardForClose(options: {
    announce(notice: QueueClosedNotice): void;
    cancel: boolean;
  }): void {
    cancelWake?.();
    cancelWake = undefined;
    const scheduled = queue.discardScheduled();
    if (queue.waitingLength() === 0 && scheduled.length === 0) return;
    const queued = queue.items();
    const next = queue.nextItems();
    const dropped = [...queued, ...next, ...scheduled];
    if (!options.cancel) {
      if (queued.length + scheduled.length > 0) options.announce({ key: "queue.cleared-closed" });
      if (next.length > 0) options.announce({ key: "queue.cleared-next", count: next.length });
    }
    queue.discardAll();
    if (!options.cancel) notifyQueuedChange();
    settleDroppedQueued(dropped);
  }

  return {
    enqueuePrompt,
    enqueueNextPrompt,
    removeQueued,
    clearQueued,
    queuedPromptText,
    queueProjectionNow,
    waitingCount,
    queuePaused: () => queue.paused(),
    schedulePrompt,
    updateScheduled,
    sendScheduled,
    restoreUnsent,
    unsentRows,
    noteUnsent,
    settleUnsent,
    discardForClose,
    notifyQueuedChange,
    settleDroppedQueued,
    pauseQueueOnStop,
    resumeQueue,
    scheduleQueueDrain,
    settleInFlightDelivery,
    notePromptSent,
    heldPromptCancelOf,
    waitingLength: () => queue.waitingLength(),
    beginDirectHandoff,
    markDirectSent,
    clearDirectHandoff,
  };
}
