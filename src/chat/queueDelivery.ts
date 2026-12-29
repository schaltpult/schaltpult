// The queue delivery controller out of createPromptDelivery. Owns the
// chat-lifetime FIFO, the in-flight delivery state cell and the drain/settle
// branch table; promptDelivery supplies the late-bound prompt thunk.

import { AttachmentSendError } from "../attachments/blockBuilder.js";
import type { AttachmentDraft } from "../attachments/attachmentDraft.js";
import { PromptTooLargeError } from "../attachments/promptBudget.js";
import { createPromptSchedule } from "./promptSchedule.js";
import { closeQueuePlan, type QueueClosedNotice, type QueueCloseCounts } from "./queueClosePolicy.js";
import { NOT_SENT_CANCELLED_REASON } from "../domain/failedWorkReasons.js";
import { promptFailureReason } from "./promptFailureReason.js";
import type { ChatRuntime, GenerationOwner, PromptSendOptions } from "./chatTypes.js";
import {
  beginDelivery,
  clearCancelFor,
  clearDeliveryCancel,
  clearHandoff,
  deliveryCancelOf,
  deliveryRowOf,
  markCancelledRestored,
  markDeliverySent,
  promptSent as deliveryPromptSent,
  resetDeliveryRestore,
  type DeliveryCancelHandle,
} from "./chatDeliveryState.js";
import { createDeliveryCell } from "./deliveryCell.js";
import type { ProtocolVersion } from "../domain/agentProtocol.js";
import {
  createPromptQueue,
  type QueuedPromptItem,
  type QueuedPromptProjection,
  type RestoredRow,
  type UnsentRow,
} from "./promptQueue.js";
import type { Submission, SubmissionOwner } from "./submission.js";
import { canDrainQueue, SEND_GATE_RULES, sendBlockReason, type SendGateInput } from "./sendGate.js";
import { chatDebug, redactDetail } from "./chatDebug.js";
import type { AutoContinue } from "../wire/protocol.js";
import { classifyPromptFailure, type ReachedLimit } from "../util/errors.js";
import { errorMessage } from "../util/errorMessage.js";
import type { RecordSpec } from "./agentMessages.js";

/** Every non-delivery fact the queue controller reads. */
type QueueDeliveryCtx = Pick<
  ChatRuntime,
  | "chatId"
  | "deps"
  | "owns"
  | "isDisposed"
  | "current"
  | "lifecycle"
  | "turn"
  | "binding"
  | "protocolVersionOf"
> & {
  /** `session/rewind` is under way: nothing may be sent until it ends. */
  rewinding(): boolean;
  /** True until a prompt is actually sent in a session this chat created. */
  firstPromptPending(): boolean;
  nextQueueId(): string;
  emitRecord(record: RecordSpec): void;
  limitName(limit: ReachedLimit): string | undefined;
  promptFailureSpec(error: unknown, localDetail: string, protocol: ProtocolVersion | undefined): RecordSpec;
};

/** The single recursion edge from the queue back into promptDelivery's
 * `prompt()`: every queued delivery goes through this port. */
export type SendPromptPort = (
  text: string,
  attachments?: readonly AttachmentDraft[],
  options?: PromptSendOptions,
) => Promise<void>;

type QueueDeliveryOptions = {
  /** Late-bound call into promptDelivery's `prompt()`. */
  sendPrompt: SendPromptPort;
};

/** The aggregate- and lifecycle-facing queue surface. */
export type QueueDeliveryPublic = {
  enqueuePrompt(submission: Submission): QueuedPromptProjection;
  enqueueNextPrompt(submission: Submission): QueuedPromptProjection;
  removeQueued(id: string): boolean;
  clearQueued(includeNext?: boolean): void;
  queuedPromptText(id: string): { found: true; text: string } | { found: false };
  queueProjectionNow(): QueuedPromptProjection;
  /** Queued and next rows; scheduled ones block nothing. */
  waitingCount(): number;
  queuePaused(): boolean;
  schedulePrompt(submission: Submission, sendAt: number): QueuedPromptProjection;
  updateScheduled(id: string, change: { text?: string; sendAt?: number }): boolean;
  sendWaiting(id: string): boolean;
  /** The agent stopped at a usage limit: hold the queue and offer to go on
   * later with `message`. */
  noteUsageLimit(limit: ReachedLimit, message: Submission): void;
  setAutoContinue(mode: AutoContinue | undefined): void;
  /** The agent finished a turn, or the user wrote: the limits before no longer count. */
  noteTurnDone(): void;
  continueAfterLimit(sendAt?: number): boolean;
  dismissLimit(): boolean;
  restoreUnsent(rows: readonly RestoredRow[]): void;
  unsentRows(): UnsentRow[];
  discardForClose(options: {
    announce(notice: QueueClosedNotice): void;
    cancel: boolean;
  }): QueueCloseCounts;
  notifyQueuedChange(): void;
  settleDroppedQueued(dropped: readonly QueuedPromptItem[]): void;
  pauseQueueOnStop(owner: GenerationOwner): void;
  resumeQueue(): boolean;
  scheduleQueueDrain(owner: GenerationOwner): void;
  settleInFlightDelivery(): Promise<void>;
  notePromptSent(owner: GenerationOwner): void;
};

/** promptDelivery-only delivery cell, unsent tracking, direct handoff and held-prompt cancel. */
export type QueueDeliveryInternal = {
  /** A message on its way that the agent was not given yet. */
  noteUnsent(message: UnsentMessage): void;
  settleUnsent(message: UnsentMessage): void;
  heldPromptCancelOf(owner: GenerationOwner | undefined): boolean;
  beginDirectHandoff(item: QueuedPromptItem, cancelHandle?: DeliveryCancelHandle): void;
  markDirectSent(item: QueuedPromptItem): void;
  clearDirectHandoff(item: QueuedPromptItem): void;
};

export type QueueDelivery = QueueDeliveryPublic & QueueDeliveryInternal;

/** The subset chatLifecycle drives (teardown, queue projection and drain). */
export type QueueDeliveryLifecycle = Pick<
  QueueDeliveryPublic,
  "waitingCount" | "queuePaused" | "discardForClose" | "notifyQueuedChange" | "settleDroppedQueued" | "settleInFlightDelivery" | "scheduleQueueDrain"
>;

type UnsentMessage = Pick<QueuedPromptItem, "text" | "attachments" | "missingAttachments" | "sendAt">;

/** The user cancelled this delivery before the agent inserted it. */
export class PromptCancelledError extends Error {
  constructor() {
    super("the message was cancelled before the agent received it");
    this.name = "PromptCancelledError";
  }
}

/** The chat cannot take a prompt now. The message was not sent; a queued one
 * goes back to its place. */
export class PromptHeldError extends Error {}

export function createQueueDelivery(ctx: QueueDeliveryCtx, options: QueueDeliveryOptions): QueueDelivery {
  const { sendPrompt } = options;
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
    const limit = schedule.limit();
    const autoContinue = schedule.autoContinue();
    return {
      ...queue.projection(row?.item, row?.state ?? "delivering", canCancelDelivering(ctx.current())),
      ...(limit !== undefined ? { limit } : {}),
      ...(autoContinue !== undefined ? { autoContinue } : {}),
    };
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

  function sendGateInput(owner: GenerationOwner | undefined): SendGateInput {
    return {
      owner,
      owns: owner !== undefined && ctx.owns(owner),
      state: ctx.lifecycle().phase,
      binding: ctx.binding(),
      turn: ctx.turn().phase,
      operation: owner?.operation,
      rewinding: ctx.rewinding(),
      disposed: ctx.isDisposed(),
    };
  }

  const schedule = createPromptSchedule({
    chatId: ctx.chatId,
    deps: ctx.deps,
    queue,
    isDisposed: ctx.isDisposed,
    sendable: () => {
      const owner = ctx.current();
      return sendBlockReason(sendGateInput(owner), SEND_GATE_RULES.scheduled) === undefined;
    },
    limitName: (limit) => ctx.limitName(limit),
    changed: notifyQueuedChange,
    dueRow: (item) => {
      deliveryCell.set(resetDeliveryRestore(deliveryCell.get()));
      if (item.continuation === true) {
        queue.unshift(item);
        queue.resume();
      } else queue.append(item);
      notifyQueuedChange();
      const owner = ctx.current();
      if (owner !== undefined) scheduleQueueDrain(owner);
    },
  });
  function schedulePrompt(submission: Submission, sendAt: number): QueuedPromptProjection {
    schedule.add(submission, sendAt);
    return queueProjectionNow();
  }
  function sendWaiting(id: string): boolean {
    const owner = ctx.current();
    const v2 = owner !== undefined && ctx.protocolVersionOf(owner) === 2;
    // A queued row overtakes the others only where the agent takes messages
    // during a turn; elsewhere it would only be queued again, at the end.
    const item = queue.takeScheduled(id) ?? (v2 && ctx.lifecycle().phase === "ready" ? queue.takeQueued(id) : undefined);
    if (item === undefined) return false;
    if (item.continuation === true) queue.resume();
    deliveryCell.set(resetDeliveryRestore(deliveryCell.get()));
    if (owner !== undefined && mayDispatch(owner) && (v2 || ctx.turn().phase === "idle")) {
      dispatch(owner, item, v2 ? "next" : "queued", "send-now prompt");
    } else {
      if (v2) queue.appendNext(item);
      else queue.append(item);
      notifyQueuedChange();
      if (owner !== undefined) scheduleQueueDrain(owner);
    }
    schedule.arm();
    return true;
  }
  function restoreUnsent(rows: readonly RestoredRow[]): void {
    if (rows.length === 0) return;
    queue.restore(rows);
    notifyQueuedChange();
  }
  function settleItem(item: QueuedPromptItem, ...settlement: Parameters<SubmissionOwner["settled"]>): void {
    try {
      item.owner?.settled(...settlement);
    } catch (error) {
      ctx.deps.log.error(`chatAggregate: the settlement of a queued message failed: ${errorMessage(error)}`);
    }
  }
  /** Rows that left without a delivery: a withdrawal, never a failure. */
  function settleDroppedQueued(dropped: readonly QueuedPromptItem[]): void {
    for (const item of dropped) settleItem(item, "dropped");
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
  /** A failed message with an owner: exactly one record, the owner's. */
  function settleOwned(error: unknown, head: QueuedPromptItem, v2: boolean): void {
    const failure = classifyPromptFailure(error);
    if (failure.outcome === "cancelled") {
      // On v1 the cancelled turn had the message. On v2 `-32800` means that the
      // agent never inserted it: a failure.
      if (!v2) return settleItem(head, "sent");
      queue.noteSettled("failed");
      notifyQueuedChange();
      return settleItem(head, "failed", { reason: NOT_SENT_CANCELLED_REASON });
    }
    queue.noteSettled(failure.outcome);
    notifyQueuedChange();
    settleItem(head, failure.outcome, {
      // A v2 answer that never arrived leaves the insertion unknown.
      reason: promptFailureReason(error, { v2, redact: text => redactDetail(ctx.deps.redact, text) }),
      ...(failure.outcome === "failed" ? { failureKind: failure.failureKind } : {}),
    });
  }

  /** A failed message without an owner: the chat says it in a row. */
  function reportUnowned(error: unknown, owner: GenerationOwner, head: QueuedPromptItem, v2: boolean): void {
    // The composer gave the draft up when the message was queued.
    const handBack = (reason: string): void => {
      ctx.deps.onQueuedDeliveryFailure?.({ text: head.text, attachments: head.attachments, reason });
    };
    if (v2 && classifyPromptFailure(error).outcome === "cancelled") {
      // The first of the cancelled messages comes back as the draft; the
      // others only get their row.
      if (ctx.owns(owner) && !deliveryCell.get().restored) {
        deliveryCell.set(markCancelledRestored(deliveryCell.get()));
        handBack(NOT_SENT_CANCELLED_REASON);
      }
      ctx.emitRecord({ code: "prompt.failed", params: { detail: NOT_SENT_CANCELLED_REASON } });
    } else if (error instanceof PromptTooLargeError) {
      if (ctx.owns(owner)) handBack(error.message);
      ctx.emitRecord({ code: "prompt.failed", params: { detail: error.message } });
    } else if (error instanceof AttachmentSendError) {
      // The chips are gone since the message was queued: the row names each one.
      const failures = error.failures.map(({ name, reason }) => `${name} (${reason})`).join(", ");
      ctx.emitRecord({ code: "prompt.failed", params: { detail: `attachments could not be read: ${failures}` } });
    } else {
      ctx.emitRecord(ctx.promptFailureSpec(error, redactDetail(ctx.deps.redact, errorMessage(error)), v2 ? 2 : 1));
    }
  }

  /** A queued delivery that did not reach the agent, or failed there. */
  function settleQueuedFailure(
    error: unknown,
    { owner, item: head, protocol, kind }: QueuedDeliveryAttempt,
    userCancelled: boolean,
    clearDelivering: () => void,
  ): void {
    if (kind === "queued" && userCancelled
      && (error instanceof PromptCancelledError || classifyPromptFailure(error).outcome === "cancelled")) {
      // The user withdrew this row before insertion: the same as removing it.
      queue.noteRemoved();
      clearDelivering();
      settleDroppedQueued([head]);
    } else if (error instanceof PromptHeldError) {
      clearDelivering();
      // Nothing drains the queue of a closed chat any more.
      if (ctx.isDisposed()) return settleDroppedQueued([head]);
      if (kind === "next") queue.unshiftNext(head);
      else queue.unshift(head);
      notifyQueuedChange();
      return; // the drain that finds the chat ready sends it
    } else {
      clearDelivering();
      if (head.owner !== undefined) settleOwned(error, head, protocol === "v2");
      else reportUnowned(error, owner, head, protocol === "v2");
    }
    scheduleQueueDrain(owner);
  }

  /** The success tail of a queued delivery: callbacks run outside the delivery try. */
  function settleQueuedDelivered(
    owner: GenerationOwner,
    head: QueuedPromptItem,
    firstPrompt: boolean,
    clearDelivering: () => void,
  ): void {
    try {
      const sessionId = owner.sessionId; // may have just been created by this delivery
      if (ctx.owns(owner) && sessionId !== undefined) {
        ctx.deps.onQueuedDelivery?.({ text: head.text, firstPrompt, sessionId });
      }
    } catch (error) {
      // The prompt was delivered: post-success callbacks are deliberately best-effort.
      ctx.deps.log.warn(`chatAggregate: queued delivery callback failed: ${errorMessage(error)}`);
    }
    // Whoever owns the chat now: a delivery that ended during teardown still settles.
    settleItem(head, "sent");
    try {
      clearDelivering();
    } catch (error) {
      // The prompt was delivered; clearing the marker is best-effort and cannot reclassify it.
      ctx.deps.log.warn(`chatAggregate: queued delivery marker push failed: ${errorMessage(error)}`);
    }
  }

  function settleQueuedDelivery(attempt: QueuedDeliveryAttempt): Promise<void> {
    const { owner, item: head, protocol, firstPrompt } = attempt;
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
        await sendPrompt(head.text, head.attachments.length > 0 ? head.attachments : undefined, {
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
        settleQueuedFailure(error, attempt, userCancelled, clearDelivering);
        return;
      }
      if (delivered) {
        settleQueuedDelivered(owner, head, firstPrompt, clearDelivering);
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
      const gate = sendGateInput(owner);
      if (queue.waitingLength() === 0 || queue.paused() || sendBlockReason(gate, SEND_GATE_RULES.dispatch) !== undefined) return;
      // Send-now next rows drain first, as soon as the operation slot is
      // free — not gated on turn idle (they exist only on v2).
      const next = queue.shiftNext();
      if (next !== undefined) {
        dispatch(owner, next, "next", "next prompt");
        return;
      }
      // Queue work drains only after the running turn settles, on every
      // protocol. prompt()'s v2 mid-turn allowance serves direct sends.
      if (!canDrainQueue(gate)) return;
      const head = queue.shift();
      if (head === undefined) return;
      dispatch(owner, head, "queued", "prompt");
    });
  }
  /** May a queued prompt go out on this connection at this moment? */
  function mayDispatch(owner: GenerationOwner): boolean {
    // Hold on EVERY non-deliverable binding state, gated BEFORE prompt() is
    // ever called; turn idle is the drain's own check (next rows may go
    // mid-turn on v2).
    return sendBlockReason(sendGateInput(owner), SEND_GATE_RULES.dispatch) === undefined;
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
    schedule.dismissLimit(); // a new message overtakes the offer
    deliveryCell.transition((state) => deliveryPromptSent(state, ctx.protocolVersionOf(owner)));
  }

  function enqueuePrompt(submission: Submission): QueuedPromptProjection {
    // A fresh submission starts a new held-batch: its first cancelled row
    // may restore the draft again (D6b).
    deliveryCell.set(resetDeliveryRestore(deliveryCell.get()));
    queue.enqueue(submission);
    schedule.noteTurnDone();
    notifyQueuedChange();
    const current = ctx.current();
    if (current !== undefined) chatDebug(ctx.deps, current.identity, `prompt queued (depth=${queue.length()}, chat=${ctx.lifecycle().phase}, turn=${ctx.turn().phase})`);
    if (current !== undefined) scheduleQueueDrain(current);
    return queueProjectionNow();
  }

  function enqueueNextPrompt(submission: Submission): QueuedPromptProjection {
    deliveryCell.set(resetDeliveryRestore(deliveryCell.get()));
    queue.enqueueNext(submission);
    schedule.noteTurnDone();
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
      if (entry.kind === "scheduled") schedule.arm();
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
  }): QueueCloseCounts {
    schedule.stop();
    const scheduled = queue.discardScheduled();
    if (queue.waitingLength() === 0 && scheduled.length === 0) return { cleared: 0, clearedNext: 0 };
    const queued = queue.items();
    const next = queue.nextItems();
    const dropped = [...queued, ...next, ...scheduled];
    const plan = closeQueuePlan({ queued: queued.length, scheduled: scheduled.length, next: next.length });
    if (!options.cancel) {
      for (const notice of plan.notices) options.announce(notice);
    }
    queue.discardAll();
    if (!options.cancel) notifyQueuedChange();
    settleDroppedQueued(dropped);
    return { cleared: plan.cleared, clearedNext: plan.clearedNext };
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
    updateScheduled: schedule.updateScheduled,
    sendWaiting,
    noteUsageLimit: schedule.noteUsageLimit,
    continueAfterLimit: schedule.continueAfterLimit,
    dismissLimit: schedule.dismissLimit,
    setAutoContinue: schedule.setAutoContinue,
    noteTurnDone: schedule.noteTurnDone,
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
    beginDirectHandoff,
    markDirectSent,
    clearDirectHandoff,
  };
}
