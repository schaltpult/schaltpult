// One wording for the queued badge and its accessible name across both hosts.

import type { HostMessage, QueuedPromptView } from "../wire/protocol.js";
import { SHARED_TERMS } from "./commandCopy.js";
import { scheduledText } from "./sendLater.js";

/** What a message on its way says. Only the agent decides when it takes a sent
 * one, so no row claims that it steers the turn. */
export const ON_ITS_WAY_TEXT = {
  delivering: "Sending now",
  sent: "Sent, waiting for the agent",
  next: "Sends next",
} as const;

/** The mark of a message the agent took during a turn (`UserItem.joined`). */
export const JOINED_TEXT = "Added to the running turn";

/** Can a Send now pull this row out of the queue? */
export function canSendQueued(row: Pick<QueuedPromptView, "state">, facts: { readonly sendNowOffered: boolean }): boolean {
  return row.state === undefined && facts.sendNowOffered;
}

/** Visible queued badge (`N queued`); undefined hides the badge at 0. */
export function queuedBadgeLabel(count: number): string | undefined {
  return count > 0 ? SHARED_TERMS.counts.queuedBadge({ count }) : undefined;
}

type QueueSummary = {
  /** `2 queued, paused, 1 scheduled`; empty when all messages are on their way. */
  readonly total: string;
  readonly shown: readonly QueuedPromptView[];
  /** Messages that wait and are not shown. */
  readonly more: number;
};

/** It left the queue, but the agent has not taken it yet. */
export const queuedOnItsWay = ({ state }: QueuedPromptView): boolean => state === "delivering" || state === "sent";

/** The first `max` messages. One that is not sent by itself any more comes
 * first, so that it is never the one left out. */
export function queueSummary(queue: { readonly count: number; readonly items: readonly QueuedPromptView[]; readonly paused?: true }, max: number): QueueSummary {
  const { count, items, paused } = queue;
  const shown = [...items.filter(item => item.held !== undefined), ...items.filter(item => item.held === undefined)].slice(0, max);
  const scheduled = items.filter(item => item.state === "scheduled").length;
  const waiting = (rows: readonly QueuedPromptView[]): number => rows.filter(row => !queuedOnItsWay(row)).length;
  return {
    total: [
      ...(count > 0 ? [`${count} queued${paused === true ? ", paused" : ""}`] : []),
      ...(scheduled > 0 ? [`${scheduled} scheduled`] : []),
    ].join(", "),
    shown,
    more: waiting(items) - waiting(shown),
  };
}

/** What a waiting message says, or how many files it has when it says nothing. */
export function queuedText(item: Pick<QueuedPromptView, "preview" | "attachments">): string {
  return item.preview.trim() !== "" ? item.preview : `${item.attachments} ${item.attachments === 1 ? "file" : "files"}`;
}

/** Where a message is; empty for one that only waits for its turn. */
export function queuedStateText(item: QueuedPromptView, now: number): string {
  if (item.state === undefined) return "";
  return item.state === "scheduled" ? scheduledText(item, now) : ON_ITS_WAY_TEXT[item.state];
}

/** Accessible name for the composer queued chip (`1 message queued` / `N messages queued`). */
export function queuedChipAriaLabel(count: number): string {
  return SHARED_TERMS.counts.queuedChipAria({ count });
}

/** One connection-scoped answer to `chat/queue-show`; absent is explicit. */
export function queuedPromptTextFrame(
  chatId: string,
  id: string,
  outcome: { present: true; text: string } | { present: false },
): Extract<HostMessage, { t: "queued-prompt-text" }> {
  return outcome.present
    ? { t: "queued-prompt-text", chatId, id, status: "present", text: outcome.text }
    : { t: "queued-prompt-text", chatId, id, status: "absent" };
}
