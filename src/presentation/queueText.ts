// One wording for the queued badge and its accessible name across both hosts.

import type { HostMessage } from "../wire/protocol.js";

/** Visible queued badge (`N queued`); undefined hides the badge at 0. */
export function queuedBadgeLabel(count: number): string | undefined {
  return count > 0 ? `${count} queued` : undefined;
}

/** Accessible name for the composer queued chip (`1 message queued` / `N messages queued`). */
export function queuedChipAriaLabel(count: number): string {
  return count === 1 ? "1 message queued" : `${count} messages queued`;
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
