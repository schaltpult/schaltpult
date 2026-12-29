// One queue-teardown policy: which closing rows count as cleared, and which
// notices those counts produce. Both the aggregate teardown and the host-side
// pre-close drain use this; only the timing and the cancel flag differ.
import { messageText } from "../messages/catalog.js";

export type QueueClosedNotice =
  | { readonly key: "queue.cleared-closed" }
  | { readonly key: "queue.cleared-next"; readonly count: number };

export type QueueCloseCounts = { readonly cleared: number; readonly clearedNext: number };

export type QueueClosePlan = QueueCloseCounts & { readonly notices: readonly QueueClosedNotice[] };

/** Queued and scheduled rows are counted as cleared together; next rows are counted separately. */
export function closeQueuePlan(counts: {
  readonly queued: number;
  readonly scheduled: number;
  readonly next: number;
}): QueueClosePlan {
  const cleared = counts.queued + counts.scheduled;
  const clearedNext = counts.next;
  const notices: QueueClosedNotice[] = [];
  if (cleared > 0) notices.push({ key: "queue.cleared-closed" });
  if (clearedNext > 0) notices.push({ key: "queue.cleared-next", count: clearedNext });
  return { cleared, clearedNext, notices };
}

export function queueClosedNoticeText(notice: QueueClosedNotice): string {
  return notice.key === "queue.cleared-closed"
    ? messageText("queue.cleared-closed")
    : messageText("queue.cleared-next", { count: notice.count });
}
