// The runtime's submission settlement wiring: one capture path into the
// chat-owned failed-work store, the byte-ownership transfer and the receipt
// fan-out for queued settlements.

import type { Emitter } from "../util/emitter.js";
import type { SubmissionFlowDeps } from "../application/submissionTypes.js";
import type { FailedWorkStore } from "../application/failedWork.js";
import type { ByteOwnership, SubmissionOwner } from "../application/byteOwnership.js";
import type { FailedWorkChange } from "./projectTypes.js";
import type { SubmissionAcceptanceRecord } from "../application/submissionAcceptance.js";

export type RuntimeSubmissionSettlementDeps = {
  projectId: string;
  failedWork: FailedWorkStore;
  bytes: ByteOwnership;
  failedWorkListeners: Emitter<[FailedWorkChange]>;
  receiptListeners: Emitter<[SubmissionAcceptanceRecord]>;
};

export type RuntimeSubmissionSettlement = Required<Pick<
  SubmissionFlowDeps,
  "onSubmissionSettled" | "onQueuedReceipt" | "onSubmissionSent" | "onSubmissionDropped"
>>;

export function createSubmissionSettlementWiring(deps: RuntimeSubmissionSettlementDeps): RuntimeSubmissionSettlement {
  const { projectId, failedWork, bytes, failedWorkListeners, receiptListeners } = deps;
  return {
    onSubmissionSettled(settlement) {
      const added = failedWork.add({
        projectId,
        chatId: settlement.chatId,
        actionId: settlement.actionId,
        agentName: settlement.agentName,
        text: settlement.text,
        attachments: settlement.attachments,
        ...(settlement.reason !== undefined ? { reason: settlement.reason } : {}),
        ...(settlement.idempotencyKey !== undefined ? { idempotencyKey: settlement.idempotencyKey } : {}),
        outcome: settlement.outcome,
        via: settlement.via,
      });
      if (added.kind !== "added") return;
      // The chat-owned failed row now holds what
      // the submission held. A settlement that held nothing moves nothing.
      bytes.transferOwner(
        { kind: "submission", chatId: settlement.chatId, actionId: settlement.actionId },
        { kind: "failed", chatId: settlement.chatId, actionId: settlement.actionId },
      );
      failedWorkListeners.emit({
        kind: "added",
        chatId: settlement.chatId,
        itemId: added.item.itemId,
        outcome: settlement.outcome,
        via: settlement.via,
        ownerTabId: settlement.ownerTabId,
        actionId: settlement.actionId,
      });
    },
    onQueuedReceipt(record) {
      receiptListeners.emit(record);
    },
    // A settled-sent submission releases its bytes. The
    // action id is the owner key the channel transferred them to.
    onSubmissionSent(chatId, actionId) {
      const owner: SubmissionOwner = { kind: "submission", chatId, actionId };
      bytes.releaseOwner(owner);
    },
    // A queued item dropped by Remove, Clear or stop
    // releases exactly the bytes its submission owned.
    onSubmissionDropped(chatId, actionId) {
      const owner: SubmissionOwner = { kind: "submission", chatId, actionId };
      bytes.releaseOwner(owner);
    },
  };
}
