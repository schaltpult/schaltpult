// Shared per-chat attachment notice ledger and picker-rejection counter.
// Both hosts track the notice keys they raised so acceptance clears only its
// own kind; the server scopes keys to its connection tab.

import { attachmentNotAddedKey, raiseAttachmentNotAdded } from "./refusalMessages.js";
import type { StatusSink } from "./deliveryMessages.js";
import { rememberKeyed } from "../util/rememberKeyed.js";

export type AttachmentNoticeLedger = {
  /** Increment and return this chat's picker-rejection index. */
  nextPickerRejection(chatId: string): number;
  /** Track one raised notice key under its kind. */
  remember(chatId: string, key: string, kind: AttachmentNoticeKind): void;
  /** Track the `attachment-not-added` key for one kind/occurrence. */
  rememberNotAdded(chatId: string, kind: AttachmentNoticeKind, nth?: number): void;
  /** Retire one kind's notices, or all of them when kind is absent. */
  clear(chatId: string, kind?: AttachmentNoticeKind): void;
};

export type AttachmentNoticeKind = "file" | "image";

export type AttachmentNotAddedRefusal = {
  chatId: string;
  kind: AttachmentNoticeKind;
  reason: string;
  targetTabId?: string;
};

/** Raise the `attachment-not-added` notice and track it in the ledger. The
 * picker (`file`) kind takes the next rejection index even when there is no
 * sink; the pasted (`image`) kind replaces its single slot. */
export function reportAttachmentNotAdded(
  sink: Pick<StatusSink, "raise"> | undefined,
  ledger: AttachmentNoticeLedger,
  refusal: AttachmentNotAddedRefusal,
): void {
  const nth = refusal.kind === "file" ? ledger.nextPickerRejection(refusal.chatId) : undefined;
  if (sink === undefined) return;
  raiseAttachmentNotAdded(sink, {
    chatId: refusal.chatId,
    kind: refusal.kind,
    reason: refusal.reason,
    ...(nth !== undefined ? { nth } : {}),
    ...(refusal.targetTabId !== undefined ? { targetTabId: refusal.targetTabId } : {}),
  });
  ledger.rememberNotAdded(refusal.chatId, refusal.kind, nth);
}

export function createAttachmentNoticeLedger(options: {
  /** Withdraw the tracked keys from the host's message sink. */
  clearKeys(keys: readonly string[]): void;
  /** Server: keys are scoped per connection tab so another tab cannot clear them. */
  targetTabId?: string;
}): AttachmentNoticeLedger {
  const pickerRejections = new Map<string, number>();
  const raised = new Map<string, Array<{ key: string; kind: AttachmentNoticeKind }>>();

  const remember = (chatId: string, key: string, kind: AttachmentNoticeKind): void => {
    rememberKeyed(raised, chatId, { key, kind });
  };

  return {
    nextPickerRejection(chatId) {
      const nth = pickerRejections.get(chatId) ?? 0;
      pickerRejections.set(chatId, nth + 1);
      return nth;
    },
    remember,
    rememberNotAdded(chatId, kind, nth) {
      remember(chatId, attachmentNotAddedKey(chatId, kind, nth, options.targetTabId), kind);
    },
    clear(chatId, kind) {
      const list = raised.get(chatId) ?? [];
      const keep = kind === undefined ? [] : list.filter((entry) => entry.kind !== kind);
      const gone = kind === undefined
        ? list.map((entry) => entry.key)
        : list.filter((entry) => entry.kind === kind).map((entry) => entry.key);
      if (keep.length === 0) raised.delete(chatId);
      else raised.set(chatId, keep);
      options.clearKeys(gone);
    },
  };
}
