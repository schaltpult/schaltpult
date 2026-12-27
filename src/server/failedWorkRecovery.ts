// Chat-owned failed work of one project runtime: the failed rows' projection,
// recover (to a live draft or a retained stopped record), discard, explicit
// retry and the lost-response lookup. Moved out of `createRuntime`; the
// runtime object delegates to the members returned here. The `retrying` set and
// the change emitter are runtime state and are passed in.

import type { ChatApplication } from "../application/chatApplication.js";
import type { FailedRetryResult, FailedWorkChange, ProjectRuntime } from "./projectTypes.js";
import type { StoppedWorkRecord, createStoppedWorkStore } from "../application/stoppedWork.js";
import type { FailedWorkStore, RecoveryDestination } from "../application/failedWork.js";
import type { ByteOwnership, DraftOwner, FailedOwner } from "../application/byteOwnership.js";
import { MAY_HAVE_RUN_REASON, NOT_SENT_CANCELLED_REASON } from "../domain/failedWorkReasons.js";
import { promptFailureReason } from "../chat/promptFailureReason.js";
import { routeChatSubmission } from "../application/submissionRouting.js";
import type { createEmitter } from "../util/emitter.js";
import { errorMessage } from "../util/errorMessage.js";

export type FailedWorkRecoveryDeps = {
  projectId: string;
  /** The runtime's application, absent until activation. */
  app(): ChatApplication | undefined;
  failedWork: FailedWorkStore;
  stoppedWork: ReturnType<typeof createStoppedWorkStore>;
  bytes: ByteOwnership;
  failedWorkListeners: ReturnType<typeof createEmitter<[FailedWorkChange]>>;
  /** V9 (D6c): rows with a resend in flight — single-winner per item. */
  retrying: Set<string>;
  previousStoppedRecord(tabId: string, chatId: string): StoppedWorkRecord | undefined;
};

export type FailedWorkRecovery = Pick<
  ProjectRuntime,
  "failedWorkRows" | "recoverFailed" | "discardFailed" | "retryFailed" | "failedRecoveryState"
>;

export function createFailedWorkRecovery(deps: FailedWorkRecoveryDeps): FailedWorkRecovery {
  const { projectId, failedWork, stoppedWork, bytes, failedWorkListeners, retrying, previousStoppedRecord } = deps;
  /** Every presenting tab re-projects without the consumed row. */
  function notifyFailedWorkRemoved(chatId: string, itemId: string): void {
    failedWorkListeners.emit({ kind: "removed", chatId, itemId });
  }
  return {
    failedWorkRows: chatId => failedWork.rows(chatId).map(row => {
      const item = failedWork.itemOf(chatId, row.itemId);
      if (item === undefined) return row;
      // The flag is the projection's own check — a row whose handles
      // its failed owner no longer supplies cannot be recovered here.
      const owner: FailedOwner = { kind: "failed", chatId, actionId: item.actionId };
      const missing = row.attachments.some(attachment => !bytes.holdsAll(owner, [attachment.id]));
      return missing ? { ...row, bytesUnavailable: true as const } : row;
    }),
    recoverFailed(request) {
      if (retrying.has(JSON.stringify([request.chatId, request.itemId]))) {
        return { kind: "failed", recoveryId: request.recoveryId, itemId: request.itemId, reason: "a retry is already in progress" };
      }
      const chatLive = deps.app()?.registry.get(request.chatId) !== undefined;
      const item = failedWork.itemOf(request.chatId, request.itemId);
      const failedText = item?.text ?? "";
      const failedOwner: FailedOwner | undefined = item === undefined
        ? undefined
        : { kind: "failed", chatId: item.chatId, actionId: item.actionId };
      /** The move is validated before any mutation, so a
       * handle this owner cannot supply leaves text and bytes intact. */
      const moveToDraft = (payload: { attachments: readonly import("../application/submissionAcceptance.js").AttachmentDescriptor[] }): void => {
        const destination: DraftOwner = { kind: "draft", tabId: request.tabId, chatId: request.chatId };
        const finalIds = payload.attachments.map(descriptor => descriptor.id);
        const moved = failedOwner === undefined
          ? undefined
          : bytes.recoverToDraft(failedOwner, destination, finalIds, request.resolution ?? "direct");
        if (moved === undefined) throw new Error("bytes-unavailable");
      };
      let destinationKind: "draft" | "retained";
      let destination: RecoveryDestination;
      let commit: (payload: { text: string; attachments: readonly import("../application/submissionAcceptance.js").AttachmentDescriptor[] }) => unknown;
      if (chatLive) {
        if (request.live === undefined) {
          return { kind: "refused", reason: "not-presented", recoveryId: request.recoveryId };
        }
        destinationKind = "draft";
        destination = request.live.destination;
        commit = payload => {
          // The destination owns the handles before the row goes.
          moveToDraft(payload);
          request.live!.commit(payload.text);
          // The receipt carries what was actually committed,
          // so an Append's merged text can reach this tab's composer.
          return { destination: "draft", text: payload.text };
        };
      } else {
        destinationKind = "retained";
        const previous = previousStoppedRecord(request.tabId, request.chatId);
        const previousRevision = previous?.draft.revision ?? 0;
        destination = previous?.draft.kind === "present"
          ? { text: previous.draft.text, attachments: [], revision: previous.draft.revision }
          : { text: "", attachments: [], revision: 0 };
        commit = payload => {
          // A stopped chat's retained slot cannot hold a
          // handle, so a byte-holding item is refused and its text and bytes
          // stay until an explicit Discard. Nothing is copied or reduced.
          if (payload.attachments.length > 0) throw new Error("bytes-unavailable");
          // The previous record is discarded below, which would strand the
          // bytes it holds; keep it until an explicit Discard.
          if (previous !== undefined && bytes.describeDrafts({ kind: "retained", tabId: request.tabId, recordId: previous.recordId }).length > 0) {
            throw new Error("bytes-unavailable");
          }
          const record = stoppedWork.retain({
            projectId,
            chatId: request.chatId,
            tabId: request.tabId,
            agentName: item?.agentName ?? "",
            draft: { kind: "present", text: payload.text, revision: previousRevision + 1 },
          });
          // Destination first, source only after the retain succeeded.
          if (previous !== undefined) stoppedWork.discard(request.tabId, previous.recordId);
          return { destination: "retained", recordId: record.recordId, text: payload.text };
        };
      }
      const outcome = failedWork.recover({
        tabId: request.tabId,
        chatId: request.chatId,
        itemId: request.itemId,
        recoveryId: request.recoveryId,
        destination,
        ...(request.resolution !== undefined ? { resolution: request.resolution } : {}),
        ...(request.expectedRevision !== undefined ? { expectedRevision: request.expectedRevision } : {}),
        commit,
      });
      if (outcome.kind === "recovered") {
        const receipt = outcome.receipt as { destination?: "draft" | "retained"; recordId?: string; text?: string } | undefined;
        notifyFailedWorkRemoved(request.chatId, outcome.itemId);
        return {
          kind: "recovered",
          recoveryId: outcome.recoveryId,
          itemId: outcome.itemId,
          chatId: outcome.chatId,
          resolution: outcome.resolution,
          destination: receipt?.destination ?? destinationKind,
          ...(receipt?.recordId !== undefined ? { recordId: receipt.recordId } : {}),
          text: receipt?.text ?? failedText,
        };
      }
      if (outcome.kind === "conflict") return { ...outcome, destination: destinationKind };
      // A consumed item still names itself, so the refusing tab can
      // drop its stale row instead of pinning it forever.
      if (outcome.kind === "unknown") return { ...outcome, itemId: request.itemId };
      return outcome;
    },
    discardFailed(request) {
      if (retrying.has(JSON.stringify([request.chatId, request.itemId]))) {
        return {
          kind: "refused",
          recoveryId: request.recoveryId,
          itemId: request.itemId,
          reason: "a retry is already in progress",
        };
      }
      // The item carries the action id the failed owner is keyed by,
      // so it is read before the store consumes the row.
      const item = failedWork.itemOf(request.chatId, request.itemId);
      const outcome = failedWork.discard({
        tabId: request.tabId,
        chatId: request.chatId,
        itemId: request.itemId,
        recoveryId: request.recoveryId,
      });
      if (outcome.kind === "discarded") {
        if (item !== undefined) {
          const owner: FailedOwner = { kind: "failed", chatId: item.chatId, actionId: item.actionId };
          bytes.releaseOwner(owner);
        }
        notifyFailedWorkRemoved(outcome.chatId, outcome.itemId);
      }
      return outcome;
    },
    async retryFailed(request, later) {
      const item = failedWork.itemOf(request.chatId, request.itemId);
      if (item === undefined) {
        return { kind: "unknown", recoveryId: request.recoveryId, itemId: request.itemId };
      }
      const entry = deps.app()?.registry.get(request.chatId);
      const chat = entry?.chat;
      const state = chat?.state();
      if (
        chat === undefined
        || state === undefined
        || chat.protocolVersion() !== 2
        || state.binding.state !== "established"
        || state.lifecycle.phase !== "ready"
      ) {
        return {
          kind: "refused",
          recoveryId: request.recoveryId,
          itemId: item.itemId,
          reason: "this conversation is not connected over ACP v2",
        };
      }
      if (item.idempotencyKey === undefined) {
        return {
          kind: "refused",
          recoveryId: request.recoveryId,
          itemId: item.itemId,
          reason: "this message has no retry key",
        };
      }
      const owner: FailedOwner = { kind: "failed", chatId: item.chatId, actionId: item.actionId };
      const attachmentIds = item.attachments.map(attachment => attachment.id);
      const resolved = bytes.resolveDraft(owner, attachmentIds);
      if (!resolved.ok) {
        return {
          kind: "refused",
          recoveryId: request.recoveryId,
          itemId: item.itemId,
          reason: "the attachments are no longer available",
        };
      }
      // Single-winner per row: a double click can never send twice.
      const inflightKey = JSON.stringify([request.chatId, request.itemId]);
      if (retrying.has(inflightKey)) {
        return {
          kind: "refused",
          recoveryId: request.recoveryId,
          itemId: item.itemId,
          reason: "a retry is already in progress",
        };
      }
      retrying.add(inflightKey);
      const drafts = resolved.drafts;
      const route = routeChatSubmission(chat, {
        mode: "send-now",
        queueAvailable: true,
      });
      const refused = (reason: string): FailedRetryResult =>
        ({ kind: "refused", recoveryId: request.recoveryId, itemId: item.itemId, reason });
      /** The row stays; only its reason moves to the new failure. */
      const notSent = (reason: string): FailedRetryResult => {
        const failed = failedWork.failRetry(item.chatId, item.itemId, reason);
        if (failed.kind === "failed") {
          failedWorkListeners.emit({ kind: "updated", chatId: failed.chatId, itemId: failed.itemId });
        }
        return { kind: "failed", recoveryId: request.recoveryId, itemId: item.itemId, reason };
      };
      /** Insertion observed: the row and its bytes leave together. */
      const sent = (): FailedRetryResult => {
        bytes.releaseOwner(owner);
        const outcome = failedWork.retry({
          tabId: request.tabId,
          chatId: request.chatId,
          itemId: request.itemId,
          recoveryId: request.recoveryId,
        });
        if (outcome.kind !== "retried") {
          return { kind: "unknown", recoveryId: request.recoveryId, itemId: request.itemId };
        }
        notifyFailedWorkRemoved(outcome.chatId, outcome.itemId);
        return { kind: "retried", recoveryId: outcome.recoveryId, itemId: outcome.itemId, chatId: outcome.chatId };
      };
      if (route === "next") {
        try {
          chat.enqueueNextPrompt({
            text: item.text,
            attachments: drafts,
            idempotencyKey: item.idempotencyKey,
            settleAfterAcceptance: true,
            owner: { settled: (outcome, detail) => {
              retrying.delete(inflightKey);
              const result = outcome === "sent" ? sent()
                : outcome === "dropped" ? refused("it was withdrawn before it was sent")
                  : notSent(detail?.reason ?? (outcome === "uncertain" ? MAY_HAVE_RUN_REASON : NOT_SENT_CANCELLED_REASON));
              later?.(result);
            } },
          });
        } catch (error) {
          retrying.delete(inflightKey);
          return refused(chat.redactText(errorMessage(error)));
        }
        return { kind: "pending", recoveryId: request.recoveryId, itemId: item.itemId, chatId: item.chatId };
      }
      try {
        await chat.prompt(
          item.text,
          drafts.length > 0 ? drafts : undefined,
          { idempotencyKey: item.idempotencyKey, settleAfterAcceptance: true },
        );
      } catch (error) {
        return notSent(promptFailureReason(error, { v2: true, redact: text => chat.redactText(text) }));
      } finally {
        retrying.delete(inflightKey);
      }
      return sent();
    },
    failedRecoveryState(tabId, recoveryId) {
      const outcome = failedWork.outcomeOf(tabId, recoveryId);
      if (outcome.kind === "discarded") return outcome;
      if (outcome.kind === "retried") return outcome;
      // The memo only records final recovered/discarded outcomes.
      if (outcome.kind !== "recovered") return { kind: "unknown", recoveryId };
      const receipt = outcome.receipt as { destination?: "draft" | "retained"; recordId?: string; text?: string } | undefined;
      return {
        kind: "recovered",
        recoveryId: outcome.recoveryId,
        itemId: outcome.itemId,
        chatId: outcome.chatId,
        resolution: outcome.resolution,
        destination: receipt?.destination ?? "draft",
        ...(receipt?.recordId !== undefined ? { recordId: receipt.recordId } : {}),
        text: receipt?.text ?? "",
      };
    },
  };
}
