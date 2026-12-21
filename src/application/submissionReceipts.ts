// The receipt projection of the ONE acceptance store.
// Only identity, outcome and a host-owned reason cross this boundary — never
// submission text, descriptors, drafts or agent-supplied error strings.

import type { FailureKind, SubmissionAcceptanceRecord } from "./submissionAcceptance.js";

export type ReceiptView = {
  actionId: string;
  chatId: string;
  outcome: SubmissionAcceptanceRecord["outcome"];
  reason?: string;
  /** The payload now lives in the failed-work store — the client
   * must not run the rejected/uncertain path for this receipt. */
  failedWork?: true;
};

/** Fixed host copy per failure kind — inert, no terminal punctuation. */
export const FAILURE_REASONS: Readonly<Record<FailureKind, string>> = Object.freeze({
  "agent-refused": "the agent refused it",
  "auth-required": "sign-in is required",
  "session-gone": "the session is no longer available",
  "pre-delivery": "it could not be prepared for delivery",
  busy: "a reply is already in progress",
});

/** Presence-only receipts, one per record, in the store's acceptance order. */
export function projectReceipts(
  records: readonly SubmissionAcceptanceRecord[],
  opts?: { chatId?: string },
): readonly ReceiptView[] {
  const out: ReceiptView[] = [];
  for (const record of records) {
    if (opts?.chatId !== undefined && record.identity.chatId !== opts.chatId) continue;
    const reason = record.failureKind === undefined ? undefined : FAILURE_REASONS[record.failureKind];
    out.push(Object.freeze({
      actionId: record.actionId,
      chatId: record.identity.chatId,
      outcome: record.outcome,
      ...(reason === undefined ? {} : { reason }),
    }) as ReceiptView);
  }
  return Object.freeze(out);
}

export type RejectedRow = {
  chatId: string;
  actionId: string;
  sequence: number;
  count: number;
};

/**
 * The rejected-work slot is a projection of failed records —
 * never a second store. Rows keep acceptance order; ordinals are per chat and
 * recompute when a row is acknowledged, so identical texts stay distinct.
 */
export function projectRejected(records: readonly SubmissionAcceptanceRecord[]): readonly RejectedRow[] {
  const totals = new Map<string, number>();
  for (const record of records) {
    if (record.outcome !== "failed") continue;
    totals.set(record.identity.chatId, (totals.get(record.identity.chatId) ?? 0) + 1);
  }
  const seen = new Map<string, number>();
  const rows: RejectedRow[] = [];
  for (const record of records) {
    if (record.outcome !== "failed") continue;
    const chatId = record.identity.chatId;
    const sequence = (seen.get(chatId) ?? 0) + 1;
    seen.set(chatId, sequence);
    rows.push(Object.freeze({ chatId, actionId: record.actionId, sequence, count: totals.get(chatId)! }) as RejectedRow);
  }
  return Object.freeze(rows);
}

/** Live uncertain delivery receipts for one chat — the §9.3 notice count. */
export function uncertainCount(records: readonly SubmissionAcceptanceRecord[], chatId: string): number {
  let count = 0;
  for (const record of records) {
    if (record.outcome === "uncertain" && record.identity.chatId === chatId) count += 1;
  }
  return count;
}
