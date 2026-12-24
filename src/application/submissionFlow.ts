// The submission flow of the chat application service: acceptance,
// direct/queued/next routing, queued-record settlement and transfer.
// Owned state: the accepted-record FIFO map and the one acceptance authority
// per service instance (per ProjectRuntime).

import { RequestError } from "@agentclientprotocol/sdk/unstable";
import { randomUUID } from "node:crypto";
import { AttachmentSendError } from "../attachments/blockBuilder.js";
import type { AttachmentDraft } from "../attachments/attachmentDraft.js";
import type { UnsentRow } from "../chat/promptQueue.js";
import { PromptTooLargeError } from "../attachments/promptBudget.js";
import { MAY_HAVE_RUN_REASON, NOT_SENT_CANCELLED_REASON } from "../domain/failedWorkReasons.js";
import { classifyPromptFailure, isPromptFailureLogged } from "../util/errors.js";
import {
  createSubmissionAcceptance,
  type FailureKind,
  type SubmissionAcceptance,
  type SubmissionAcceptanceRecord,
} from "./submissionAcceptance.js";
import {
  recordedSubmissionMode,
  routeChatSubmission,
} from "./submissionRouting.js";
import type { SubmissionMode } from "../wire/protocol.js";
import type {
  AcceptSubmission,
  AcceptSubmitOutcome,
  AcceptSubmitRequest,
  SubmissionFlowDeps,
  SubmitPrompt,
  SubmitPromptOutcome,
} from "./submissionTypes.js";

type QueuedDeliverySettlement = {
  actionId: string;
  outcome: "sent" | "failed" | "uncertain";
  reason?: string;
  failureKind?: string;
};

export type SubmissionFlow = {
  submitPrompt: SubmitPrompt;
  acceptSubmission: AcceptSubmission;
  acceptance(): SubmissionAcceptance;
  isQueuedSubmission(chatId: string, actionId: string): boolean;
  /** A queued delivery settled under its acceptance action id. */
  settleQueuedDelivery(chatId: string, agentName: string, settled: QueuedDeliverySettlement): void;
  /** Remove/Clear/stop dropped a queued item without a delivery. */
  dropQueuedItem(chatId: string, actionId: string): void;
  /** A scheduled message got a new text. */
  editQueuedItem(chatId: string, actionId: string, text: string): void;
  /** Put the rows of an earlier run back into the chat's queue. */
  restoreRows(chatId: string, rows: readonly UnsentRow[]): void;
};

export function createSubmissionFlow(deps: SubmissionFlowDeps): SubmissionFlow {
  /** Accepted records that are waiting in the shared FIFO,
   * keyed [chatId, actionId] — the settlement seam is the only reader. */
  const queuedRecords = new Map<string, SubmissionAcceptanceRecord>();
  const queuedKey = (chatId: string, actionId: string): string =>
    JSON.stringify([chatId, actionId]);
  // One acceptance authority per service instance (per ProjectRuntime).
  // Busy is a ROUTE, not a refusal, once a failed-work owner exists —
  // a service without one keeps the shipped busy refusal (no lossy queue).
  const acceptance = createSubmissionAcceptance({
    busy: chatId =>
      deps.onSubmissionSettled === undefined &&
      (deps.registry.get(chatId)?.chat.busyForSend() ?? false),
    log: deps.log,
  });

  /** Settle under the action id, hand the payload to the one
   * owner port, then release the source. Order is fixed: the destination is
   * written before the source tombstone replaces the record. */
  function settleAndTransfer(
    chatId: string,
    agentName: string,
    record: SubmissionAcceptanceRecord,
    outcome: "sent" | "failed" | "uncertain",
    reason: string | undefined,
    failureKind: string | undefined,
    via: "queued" | "direct",
    options: { receipt?: boolean } = {},
  ): SubmissionAcceptanceRecord {
    const settled = acceptance.settle(record, outcome, reason, failureKind as FailureKind | undefined);
    if (options.receipt === true || via === "queued") deps.onQueuedReceipt?.(settled);
    if (outcome === "sent") {
      deps.onSubmissionSent?.(chatId, record.actionId);
      return settled;
    }
    if (deps.onSubmissionSettled === undefined) return settled;
    deps.onSubmissionSettled({
      chatId,
      agentName,
      actionId: record.actionId,
      ownerTabId: record.identity.tabId,
      text: record.text,
      attachments: record.attachments,
      outcome,
      ...(reason !== undefined ? { reason } : {}),
      via,
      ...(record.idempotencyKey !== undefined ? { idempotencyKey: record.idempotencyKey } : {}),
    });
    acceptance.transfer(record.identity, record.actionId);
    return settled;
  }

  async function submitPrompt(
    chatId: string,
    text: string,
    attachments?: readonly AttachmentDraft[],
    options?: { idempotencyKey?: string },
  ): Promise<SubmitPromptOutcome> {
    const entry = deps.registry.get(chatId);
    if (!entry) return { status: "unknown-chat" };
    const hadSession = entry.chat.state().sessionId !== undefined;
    // Recorded when the prompt goes out, not when the turn ends: a v1 prompt
    // answers only after the whole turn, and a crash or shutdown during a long
    // first turn must still leave the session in the history.
    let recorded = false;
    const recordSession = (): void => {
      const sessionId = entry.chat.state().sessionId;
      if (sessionId === undefined) return;
      if (!hadSession && !recorded) {
        deps.history?.onSessionNew(entry.agentName, entry.cwd, sessionId, text);
      } else {
        deps.history?.onActivity(entry.agentName, entry.cwd, sessionId);
      }
      if (!recorded) deps.history?.onPrompt?.(entry.agentName, entry.cwd, sessionId, text);
      recorded = true;
    };
    try {
      const notices = await entry.chat.prompt(text, attachments, { ...options, onSent: recordSession });
      recordSession(); // the end of the turn is activity too
      return {
        status: "sent",
        chatId,
        firstPrompt: !hadSession,
        ...(notices !== undefined && notices.length > 0 ? { attachmentNotices: notices } : {}),
      };
    } catch (error) {
      // The typed outcome comes only from the classifier
      // — never from silence, a timeout or the error text.
      const classification = classifyPromptFailure(error);
      // V9 (D6b/D6c): a v2 failure names exactly what the host knows —
      // `-32800` is a held prompt that was not inserted; only a non-answer
      // (transport loss / retire) makes an uncertain insertion unknown.
      // Hand-built aggregates (tests) predate the getter; absent = v1.
      const v2 = entry.chat.protocolVersion() === 2;
      const settlementReason = !v2
        ? undefined
        : classification.outcome === "cancelled"
          ? NOT_SENT_CANCELLED_REASON
          : classification.outcome === "uncertain" && !(error instanceof RequestError)
            ? MAY_HAVE_RUN_REASON
            : undefined;
      // Attachment read failures carry their own per-chip surface —
      // no duplicate aggregate notice row.
      if (error instanceof AttachmentSendError) {
        deps.log.error(`chatService: attachment send failed: ${error.message}`);
        return {
          status: "failed",
          chatId,
          error,
          attachmentFailures: error.failures,
          failureKind: "pre-delivery",
        };
      }
      // Whole-prompt rejection — one error-toned host notice, no
      // per-chip attachment failures (the draft and every chip stay intact).
      if (error instanceof PromptTooLargeError) {
        deps.log.warn(`chatService: prompt rejected by frame budget: ${error.frameBytes} bytes`);
        entry.chat.reportPromptFailure(error, error.message);
        return { status: "failed", chatId, error, failureKind: "pre-delivery" };
      }
      const redactedFailure = entry.chat.redactText(String(error));
      if (classification.outcome === "cancelled") {
        deps.log.debug(`chatService: prompt cancelled: ${redactedFailure}`);
      } else if (!isPromptFailureLogged(error)) {
        deps.log.error(`chatService: prompt failed: ${redactedFailure}`);
      }
      // The failure is a host-aggregate timeline row — it survives
      // snapshot replay instead of living only in the renderer DOM.
      entry.chat.reportPromptFailure(error, redactedFailure);
      if (classification.outcome === "uncertain") {
        return {
          status: "failed",
          chatId,
          error,
          delivery: "uncertain",
          ...(settlementReason !== undefined ? { settlementReason } : {}),
        };
      }
      return {
        status: "failed",
        chatId,
        error,
        ...(settlementReason !== undefined ? { settlementReason } : {}),
        ...(classification.outcome === "failed"
          ? { failureKind: classification.failureKind }
          : {}),
      };
    }
  }

  async function acceptSubmission(request: AcceptSubmitRequest): Promise<AcceptSubmitOutcome> {
    const entry = deps.registry.get(request.chatId);
    if (!entry) return { status: "unknown-chat" };
    // Route before the acceptance verdict so the stored record carries the
    // effective mode (v1 busy send-now downgrades to queue). The enqueue still
    // runs in the verdict's synchronous block so FIFO order is acceptance order.
    const requestedMode: SubmissionMode = request.mode ?? "queue";
    const chat = entry.chat;
    const route = request.sendAt !== undefined ? "later" : routeChatSubmission(chat, {
      mode: requestedMode,
      queueAvailable: deps.onSubmissionSettled !== undefined,
    });
    const storedMode = recordedSubmissionMode(requestedMode, route);
    // The acceptance verdict lands BEFORE any await: identity, draft
    // revision and full text are captured while the caller is still
    // synchronous, so no delivery timing can reorder acceptance.
    // V9 (D6c): every submission gets one key at acceptance; v2 sends it with
    // every attempt and a Retry reuses it. v1 keeps it host-side only.
    const idempotencyKey = randomUUID();
    const verdict = acceptance.accept({
      identity: { ...request.identity, chatId: request.chatId },
      actionId: request.actionId,
      text: request.text,
      draftRevision: request.draftRevision,
      ...(request.attachments !== undefined ? { attachments: request.attachments } : {}),
      idempotencyKey,
      mode: storedMode,
    });
    if (verdict.status === "refused") return { status: "refused", chatId: request.chatId, reason: verdict.reason };
    if (verdict.status === "replayed-tombstone") return { status: "replayed-acked", chatId: request.chatId };
    if (verdict.status === "replayed") return { status: "replayed", chatId: request.chatId, acceptance: verdict.record };
    // Route before the accepted hook so the host knows a queued/next capture
    // never raises `Sending…`.
    request.onAccepted?.(verdict.record, route);
    if (route === "queue") {
      queuedRecords.set(queuedKey(request.chatId, verdict.record.actionId), verdict.record);
      chat.enqueuePrompt(
        request.text,
        request.attachmentDrafts,
        verdict.record.actionId,
        verdict.record.idempotencyKey,
      );
      return { status: "queued", chatId: request.chatId, acceptance: verdict.record };
    }
    if (route === "later") {
      queuedRecords.set(queuedKey(request.chatId, verdict.record.actionId), verdict.record);
      chat.schedulePrompt(
        request.text,
        request.attachmentDrafts,
        request.sendAt!,
        verdict.record.actionId,
        verdict.record.idempotencyKey,
      );
      return { status: "scheduled", chatId: request.chatId, acceptance: verdict.record };
    }
    if (route === "next") {
      queuedRecords.set(queuedKey(request.chatId, verdict.record.actionId), verdict.record);
      chat.enqueueNextPrompt(request.text, request.attachmentDrafts, {
        actionId: verdict.record.actionId,
        idempotencyKey: verdict.record.idempotencyKey,
      });
      return { status: "next", chatId: request.chatId, acceptance: verdict.record };
    }
    const outcome = await submitPrompt(request.chatId, request.text, request.attachmentDrafts, {
      idempotencyKey: verdict.record.idempotencyKey,
    });
    if (outcome.status === "sent") {
      const record = acceptance.settle(verdict.record, "sent");
      deps.onSubmissionSent?.(request.chatId, record.actionId);
      return { status: "accepted-and-sent", chatId: request.chatId, acceptance: record, firstPrompt: outcome.firstPrompt };
    }
    if (outcome.status === "failed") {
      if (outcome.delivery === "uncertain") {
        // A possibly-executed prompt is terminal and never retried.
        const record = settleAndTransfer(
          request.chatId, entry.agentName, verdict.record, "uncertain",
          outcome.settlementReason ?? String(outcome.error), undefined, "direct",
        );
        return { status: "uncertain", chatId: request.chatId, acceptance: record, error: outcome.error };
      }
      const record = settleAndTransfer(
        request.chatId, entry.agentName, verdict.record, "failed",
        outcome.settlementReason ?? String(outcome.error), outcome.failureKind, "direct",
      );
      return { status: "failed", chatId: request.chatId, acceptance: record, error: outcome.error };
    }
    // unknown-chat cannot happen here (checked above) — the capture settles failed.
    const record = settleAndTransfer(
      request.chatId, entry.agentName, verdict.record, "failed", outcome.status, undefined, "direct",
    );
    return { status: "failed", chatId: request.chatId, acceptance: record, error: new Error(outcome.status) };
  }

  /** A queued delivery settled — the acceptance record moves out of
   * `accepted` under its own action id. Host-side effect, so never
   * liveness-gated (same policy as onSessionInfo's history effects). */
  function settleQueuedDelivery(
    chatId: string,
    agentName: string,
    settled: QueuedDeliverySettlement,
  ): void {
    const key = queuedKey(chatId, settled.actionId);
    const record = queuedRecords.get(key);
    if (record === undefined) {
      deps.log.warn(`chatService: queued settlement for unknown action ${settled.actionId}`);
      return;
    }
    queuedRecords.delete(key);
    settleAndTransfer(
      chatId,
      agentName,
      record,
      settled.outcome,
      settled.reason,
      settled.failureKind,
      record.mode === "send-now" ? "direct" : "queued",
      { receipt: true },
    );
  }

  /** 51 gap: Remove/Clear/stop drop a queued item without a delivery. The
   * capture is released; no receipt and no failed-work row is produced. */
  function dropQueuedItem(chatId: string, actionId: string): void {
    // Release before the record lookup so an unknown
    // capture still frees any bytes that reached the submission owner.
    deps.onSubmissionDropped?.(chatId, actionId);
    const key = queuedKey(chatId, actionId);
    const record = queuedRecords.get(key);
    if (record === undefined) {
      deps.log.warn(`chatService: dropped queued item for unknown action ${actionId}`);
      return;
    }
    queuedRecords.delete(key);
    acceptance.drop(record);
  }

  function editQueuedItem(chatId: string, actionId: string, text: string): void {
    const key = queuedKey(chatId, actionId);
    const record = queuedRecords.get(key);
    if (record !== undefined) queuedRecords.set(key, acceptance.amend(record, text));
  }

  /** With a failed-work owner every row needs an acceptance record, or a
   * delivery that fails would leave no trace. */
  function restoreRows(chatId: string, rows: readonly UnsentRow[]): void {
    const chat = deps.registry.get(chatId)?.chat;
    // A message of attachments only has nothing left to send.
    const usable = rows.filter(row => row.text.trim() !== "");
    if (chat === undefined) return;
    const identity = deps.hostIdentity;
    if (identity === undefined || deps.onSubmissionSettled === undefined) return chat.restoreUnsent(usable);
    chat.restoreUnsent(usable.map(row => {
      const verdict = acceptance.accept({
        identity: { ...identity, chatId, tabId: "restored" },
        actionId: randomUUID(), text: row.text, draftRevision: 0, idempotencyKey: randomUUID(), mode: "queue",
      });
      if (verdict.status !== "accepted") return row;
      const { record } = verdict;
      queuedRecords.set(queuedKey(chatId, record.actionId), record);
      return { ...row, actionId: record.actionId, idempotencyKey: record.idempotencyKey };
    }));
  }

  return {
    submitPrompt,
    acceptSubmission,
    acceptance: () => acceptance,
    isQueuedSubmission: (chatId, actionId) => queuedRecords.has(queuedKey(chatId, actionId)),
    settleQueuedDelivery,
    dropQueuedItem,
    editQueuedItem,
    restoreRows,
  };
}
