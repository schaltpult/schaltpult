// Queue-surface copy: strip titles, live-region announcements and row control
// names. Pure string builders; the view and the live region share one wording.

import { messageText } from "../messages/catalog.js";
import { SEND_LATER_COPY } from "./sendLater.js";

export const QUEUED_STRIP_TITLE = "Queued";
export const QUEUED_PAUSED_TITLE = "Queued · paused";
export const QUEUED_STRIP_LABEL = "Queued messages";
export const QUEUED_CLEAR_LABEL = "Clear all queued messages";
export const NEXT_ROW_REMOVED_SENTENCE = "Removed a message that was about to send.";

export const nextRemoveLabel = (i: number, n: number): string => `Remove next message ${i} of ${n}`;
export const queuedRemoveLabel = (i: number, n: number): string => `Remove queued message ${i} of ${n}`;
export const queuedCancelLabel = (state: "delivering" | "sent", i: number): string =>
  state === "sent" ? `Cancel sent message ${i}` : `Cancel message ${i}`;
export const queuedFilesSuffix = (k: number): string => `+${k} file(s)`;
export const scheduledRemoveLabel = (position: number, total: number): string =>
  `Remove scheduled message ${position} of ${total}`;
export const scheduledActionLabel = (label: string, position: number, total: number): string =>
  `${label}: scheduled message ${position} of ${total}`;
export const queuedSendNowAriaLabel = (position: number, total: number): string =>
  `${SEND_LATER_COPY.sendNow}: queued message ${position} of ${total}`;
export const fullMessageLabel = (kind: "next" | "queued", index: number, total: number): string =>
  `Full message for ${kind} item ${index} of ${total}`;

/** The sentence for one live membership change. `<n>` is
 * the post-change count, except for `cleared`, which counts what was cleared
 * (§13 #4/#5: "user clear of exactly one" reads 1). A `hold` is not a
 * membership change and has no sentence. */
function clearedQueuedSentence(count: number): string {
  return count === 1 ? "Cleared 1 queued message." : `Cleared ${count} queued messages.`;
}

function discardedAnnouncement(previous: { count: number; items: readonly { state?: string }[] } | null): string {
  const clearedQueued = previous?.count ?? 0;
  const clearedNext = previous?.items.filter((item) => item.state === "next").length ?? 0;
  const parts: string[] = [];
  if (clearedQueued > 0) parts.push(clearedQueuedSentence(clearedQueued));
  if (clearedNext > 0) parts.push(messageText("queue.cleared-next", { count: clearedNext }));
  return parts.join(" ");
}

export const SCHEDULE_ANNOUNCEMENTS = {
  "scheduled": "Scheduled a message.",
  "schedule-changed": "Changed a scheduled message.",
  "schedule-late": "The time of a scheduled message has passed. It was not sent.",
  "schedule-removed": "Removed a scheduled message.",
} as const;

export type QueueDelta =
  | "enqueued" | "delivered" | "removed" | "next-removed" | "cleared" | "discarded"
  | "failed" | "uncertain" | "paused" | "resumed"
  | keyof typeof SCHEDULE_ANNOUNCEMENTS;

export function queueAnnouncement(
  delta: QueueDelta,
  n: number,
  previous: { count: number; items: readonly { state?: string }[] } | null,
): string {
  switch (delta) {
    case "enqueued": return `Added to the queue. ${n} queued.`;
    case "delivered": return "Started sending the queued message.";
    case "removed": return `Removed a queued message. ${n} queued.`;
    case "next-removed": return NEXT_ROW_REMOVED_SENTENCE;
    case "cleared": return clearedQueuedSentence(previous?.count ?? n);
    case "discarded": return discardedAnnouncement(previous);
    case "failed": return "A queued message failed to send. It is under Failed to send.";
    case "uncertain": return "A queued message's delivery is uncertain. It is under Failed to send.";
    case "paused": return `Queue paused. ${n} queued.`;
    case "resumed": return `Sending the queue. ${n} queued.`;
    case "scheduled":
    case "schedule-changed":
    case "schedule-late":
    case "schedule-removed": return SCHEDULE_ANNOUNCEMENTS[delta];
  }
}
