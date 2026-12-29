// Part of the message catalog: Option and favorite write failures (4B; field-scoped sticky messages).

import type { Catalog } from "../catalogShape.js";

export const OPTIONS_CATALOG: Pick<Catalog,
  | "option.rejected"
  | "favorite.not-saved"
  | "permission-rule.not-saved"
  | "chats.none-open"
  | "chat.message-full"
  | "chat.already-closed"
> = {
  // --- option and favorite write failures (4B; field-scoped sticky messages) ---
  "option.rejected": {
    severity: "error", lifetime: "sticky", dismissible: true,
    text: ({ optionName, reason }) => `Couldn't set ${optionName}: ${reason}. Reverted.`,
  },
  "favorite.not-saved": {
    severity: "warning", lifetime: "sticky", dismissible: true,
    text: ({ reason }) => `Favorite not saved: ${reason}`,
  },
  "permission-rule.not-saved": {
    severity: "error", lifetime: "sticky", dismissible: true,
    text: ({ reason }) => `This request was allowed, but the rule was not saved. ${reason}`,
  },
  "chats.none-open": {
    severity: "info", lifetime: "transient", dismissible: true,
    text: () => "No open chats.",
  },
  "chat.message-full": {
    severity: "warning", lifetime: "transient", dismissible: true,
    text: () => "This does not fit into the message any more.",
  },
  // The coordinator's answer to an activation whose target is already closed.
  "chat.already-closed": {
    severity: "info", lifetime: "transient", dismissible: true,
    text: () => "This conversation has closed",
  },
};
