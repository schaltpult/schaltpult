// One-line records of what the user, or an automatic rule, answered.

import type { AutoApprovalSource } from "../subagents/interactions.js";
import type { SettledElicitationCard, SettledPermissionCard } from "../wire/protocol.js";

/** Settled-card provenance copy, mapped from the projected enum. No client
 * derives provenance from the toggle or autoPicked; each durable layer is
 * named explicitly. Unknown runtime values render nothing. */
export const AUTO_APPROVAL_COPY: Record<AutoApprovalSource, string> = {
  "setting-global": "Auto-approval enabled by Settings (global)",
  "setting-project": "Auto-approval enabled by Settings (this project)",
  chat: "Auto-approval enabled for this conversation",
  rule: "Allowed by your rule",
};

/** Why nobody was asked; empty for a value this client does not know. */
export function autoApprovalText(card: Pick<SettledPermissionCard, "autoApprovalSource" | "autoApprovalRule">): string {
  const source = card.autoApprovalSource;
  if (source === undefined || !Object.hasOwn(AUTO_APPROVAL_COPY, source)) return "";
  const rule = source === "rule" ? card.autoApprovalRule : undefined;
  return `${AUTO_APPROVAL_COPY[source]}${rule === undefined ? "" : `: ${rule}`}`;
}

export type PermissionReceipt = { outcome: "allowed" | "rejected" | "cancelled"; text: string };

export function permissionReceipt(c: Pick<SettledPermissionCard, "title" | "options" | "chosenOptionId" | "outcome">): PermissionReceipt {
  const chosen = c.options.find(option => option.optionId === c.chosenOptionId);
  const outcome = c.outcome === "cancelled" ? "cancelled" : chosen?.kind.startsWith("reject") === true ? "rejected" : "allowed";
  const verb = { cancelled: "Cancelled", rejected: "Rejected", allowed: "Allowed" }[outcome];
  // Name the choice when it says more than the verb does ("Allow always").
  const choice = chosen === undefined || /^(allow|reject)$/i.test(chosen.name) ? "" : ` (${chosen.name})`;
  return { outcome, text: `${verb} · ${c.title}${choice}` };
}

export function elicitationOutcome(c: Pick<SettledElicitationCard, "outcome">): "Answered" | "Declined" | "Cancelled" {
  return c.outcome === "accept" ? "Answered" : c.outcome === "decline" ? "Declined" : "Cancelled";
}
