// The submission types shared by ChatService and its submission flow:
// outcomes, the acceptance request and the flow's dependency port.

import type { AttachmentDraft } from "../attachments/attachmentDraft.js";
import type { ChatRegistry } from "../chat/chatRegistry.js";
import type { HistoryRecorder } from "../chat/historyStore.js";
import type { Log } from "../util/log.js";
import type { SubmissionMode } from "../wire/protocol.js";
import type {
  AcceptanceRefusalReason,
  AttachmentDescriptor,
  FailureKind,
  SubmissionAcceptanceRecord,
} from "./submissionAcceptance.js";
import type { SubmissionRoute } from "./submissionRouting.js";

/** The single handoff payload for failed/uncertain work. The
 * owner port receives the full text and descriptors; the acceptance record
 * is tombstoned immediately afterwards, so exactly one holder remains. */
type SubmissionSettlement = {
  chatId: string;
  agentName: string;
  actionId: string;
  ownerTabId: string;
  text: string;
  attachments: readonly AttachmentDescriptor[];
  outcome: "failed" | "uncertain";
  reason?: string;
  via: "queued" | "direct";
  /** v2 (D6c): the submission's key, kept for an explicit Retry. */
  idempotencyKey?: string;
};

export type SubmitPromptOutcome =
  | { status: "sent"; chatId: string; firstPrompt: boolean }
  | { status: "unknown-chat" }
  | {
      status: "failed";
      chatId: string;
      error: unknown;
      attachmentFailures?: { attachmentId: string; name: string; reason: string }[];
      /** Bytes may have reached the agent — never auto-retried. */
      delivery?: "uncertain";
      failureKind?: Exclude<FailureKind, "busy">;
      /** V9: the fixed host reason a v2 settlement records. */
      settlementReason?: string;
    };

/** A browser send with synchronous acceptance semantics. */
export type AcceptSubmitRequest = {
  chatId: string;
  text: string;
  actionId: string;
  draftRevision: number;
  identity: { runtimeId: string; projectId: string; tabId: string };
  /** Descriptors only — bytes stay with the attachment path. */
  attachments?: readonly AttachmentDescriptor[];
  /** Attachment ids for a tombstoned replay whose descriptors are gone. */
  attachmentIds?: readonly string[];
  /** The host-held drafts the descriptors name. Never
   * serialized and never placed on a frame — the aggregate builds the blocks
   * from these buffers after ownership was verified. */
  attachmentDrafts?: readonly AttachmentDraft[];
  /** Explicit submission mode; queue is the default. */
  mode?: SubmissionMode;
  /** Send later: the instant (epoch ms). The mode does not matter then. */
  sendAt?: number;
  /** The acceptance verdict lands synchronously, before any
   * delivery await — the caller may report `accepted` from here. */
  onAccepted?: (record: SubmissionAcceptanceRecord, route: SubmissionRoute) => void;
};

export type AcceptSubmitOutcome =
  | { status: "accepted-and-sent"; chatId: string; acceptance: SubmissionAcceptanceRecord; firstPrompt: boolean }
  | { status: "replayed"; chatId: string; acceptance: SubmissionAcceptanceRecord }
  // The action was acknowledged; only a payload-free tombstone
  // remains, so a retry is neither a second prompt nor a delivery claim.
  | { status: "replayed-acked"; chatId: string }
  | { status: "refused"; chatId: string; reason: AcceptanceRefusalReason }
  | { status: "unknown-chat" }
  // The submission is accepted and sits in the shared FIFO —
  // a route result, never a fifth SubmissionOutcome.
  | { status: "queued"; chatId: string; acceptance: SubmissionAcceptanceRecord }
  // A send-now waiting for the in-flight request (v2 next row).
  | { status: "next"; chatId: string; acceptance: SubmissionAcceptanceRecord }
  // The message waits for its own time.
  | { status: "scheduled"; chatId: string; acceptance: SubmissionAcceptanceRecord }
  // The prompt RPC was issued, then the transport failed —
  // execution is uncertain and the action is never replayed.
  | { status: "uncertain"; chatId: string; acceptance: SubmissionAcceptanceRecord; error: unknown }
  | { status: "failed"; chatId: string; acceptance: SubmissionAcceptanceRecord; error: unknown };

/** The acceptance record carried by an outcome that settles an action, if any. */
export function settledAcceptanceOf(outcome: AcceptSubmitOutcome): SubmissionAcceptanceRecord | undefined {
  switch (outcome.status) {
    case "accepted-and-sent":
    case "replayed":
    case "uncertain":
    case "failed":
      return outcome.acceptance;
    case "refused":
    case "replayed-acked":
    case "queued":
    case "next":
    case "scheduled":
    case "unknown-chat":
      return undefined;
  }
}

/** ChatService's submitPrompt method. */
export type SubmitPrompt = (
  chatId: string,
  text: string,
  attachments?: readonly AttachmentDraft[],
  options?: { idempotencyKey?: string },
) => Promise<SubmitPromptOutcome>;

/** ChatService's acceptSubmission method. */
export type AcceptSubmission = (request: AcceptSubmitRequest) => Promise<AcceptSubmitOutcome>;

export type SubmissionFlowDeps = {
  registry: Pick<ChatRegistry, "get" | "register" | "close" | "findBySession" | "reserveBySession" | "onChatsChange">;
  log: Log;
  history?: HistoryRecorder;
  /** The failed-work owner. Supplying it is what enables
   * the shared queue route and the one capture path for failed/uncertain
   * settlements; absent, a busy chat keeps the shipped refusal. */
  onSubmissionSettled?(settlement: SubmissionSettlement): void;
  /** Every queued settlement, once the record is settled and
   * before a failed/uncertain record is transferred, so the receipt still
   * carries its outcome and reason. */
  onQueuedReceipt?(record: SubmissionAcceptanceRecord): void;
  /** An accepted submission settled sent — release the host
   * bytes it owned under (chatId, actionId). */
  onSubmissionSent?(chatId: string, actionId: string): void;
  /** Remove/Clear/stop dropped a queued item without a
   * delivery — release the bytes only that submission owned. No receipt and
   * no failed-work row is produced (approved one-notice contract). */
  onSubmissionDropped?(chatId: string, actionId: string): void;
  /** Names restored rows' acceptance records; without it (or without the
   * failed-work owner) they come back without one. */
  hostIdentity?: { readonly runtimeId: string; readonly projectId: string };
};
