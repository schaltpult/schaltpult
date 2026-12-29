// Part of the message catalog: Chat loading, delivery and receipts (src/client/receipts.ts).

import type { Catalog } from "../catalogShape.js";


const DELIVERY_SINGULAR = "Delivery could not be confirmed. The message was not sent again.";
export const DELIVERY_CATALOG: Pick<Catalog,
  | "chat.loading"
  | "delivery.sending"
  | "delivery.accepted"
  | "delivery.not-accepted"
  | "delivery.unconfirmed-acceptance"
  | "delivery.uncertain"
  | "delivery.uncertain-not-restored"
  | "delivery.uncertain-ran"
  | "delivery.failed"
  | "restore.success"
  | "restore.refused-draft"
  | "restore.origin-gone"
  | "restore.origin-ended"
> = {
  // --- chat loading, delivery and receipts (src/client/receipts.ts) ---
  "chat.loading": {
    severity: "info", lifetime: "sticky", dismissible: false,
    text: () => "Loading conversation…",
  },
  "delivery.sending": {
    severity: "info", lifetime: "sticky", dismissible: false,
    text: () => "Sending…",
  },
  "delivery.accepted": {
    severity: "success", lifetime: "transient", dismissible: true,
    text: () => "The message was accepted.",
  },
  "delivery.not-accepted": {
    severity: "error", lifetime: "transient", dismissible: true,
    text: () => "The server did not accept this message. It is still in the composer.",
  },
  "delivery.unconfirmed-acceptance": {
    severity: "warning", lifetime: "sticky", dismissible: true,
    text: () => "Acceptance was not confirmed. The message is still in the composer.",
  },
  "delivery.uncertain": {
    severity: "warning", lifetime: "sticky", dismissible: true,
    // UI-SPEC §13 #12/#13: one sentence per count; a count below one has no notice.
    text: ({ count }) =>
      count === 1
        ? DELIVERY_SINGULAR
        : `Delivery could not be confirmed for ${count} messages. They were not sent again.`,
  },
  // The timeline notice beside an uncertain prompt: the echo row stays, the draft is not restored.
  // The `-ran` variant is the v2 response that never arrived, the one case the client cannot rule out.
  "delivery.uncertain-not-restored": {
    severity: "warning", lifetime: "record", dismissible: false,
    text: () => "The agent may have received this message. It was not restored to the composer.",
  },
  "delivery.uncertain-ran": {
    severity: "warning", lifetime: "record", dismissible: false,
    text: () => "The agent may have received this message. It was not restored to the composer. It may already have run.",
  },
  "delivery.failed": {
    severity: "error", lifetime: "transient", dismissible: true,
    // UI-SPEC §9.2/§13 #7–#10: the host reason is inert copy inserted before the
    // final period; the restore fact chooses the second sentence.
    text: ({ reason, restored }) => {
      const lead = reason === undefined ? "This message was not sent." : `This message was not sent: ${reason}.`;
      return `${lead} ${restored ? "The text is back in the composer." : "The text is kept in this tab."}`;
    },
  },
  "restore.success": {
    severity: "success", lifetime: "transient", dismissible: true,
    text: () => "Restored the unsent message.",
  },
  "restore.refused-draft": {
    severity: "warning", lifetime: "transient", dismissible: true,
    text: () => "This tab's draft is newer. Clear it to restore the unsent message.",
  },
  "restore.origin-gone": {
    severity: "warning", lifetime: "transient", dismissible: true,
    text: () => "That conversation is no longer open.",
  },
  "restore.origin-ended": {
    severity: "warning", lifetime: "transient", dismissible: true,
    text: () => "That conversation is no longer open. The unsent message is kept in this tab.",
  },
};
