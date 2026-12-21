// Pure host/view formatters for usage cost and the background-task indicator.
// Moved out of webview/statusBar.ts so host code does not import a DOM
// component for two strings; the status bar imports them from here.

import type { UsageView } from "../wire/protocol.js";
import { getOwnValue } from "../storage/dictionary.js";

/** No Intl dependency — a small hard-coded symbol map with the
 * currency-code fallback when ambiguous/unsupported. */
const CURRENCY_SYMBOLS: Record<string, string> = { USD: "$", EUR: "€", GBP: "£" };

/** The agent-reported amount renders verbatim, never locale-reformatted. */
export function costString(cost: { amount: number; currency: string }): string {
  const symbol = getOwnValue(CURRENCY_SYMBOLS, cost.currency);
  return symbol !== undefined
    ? `${symbol}${String(cost.amount)}`
    : `${cost.currency} ${String(cost.amount)}`;
}

/** The child footer cost line — the ONE cost formatter
 * (costString above) remains the single formatter; a child's cost renders
 * verbatim, and a reported-without-cost record renders the host-built
 * "unknown" label — never a synthesized numeric. */
const CHILD_COST_UNKNOWN_LABEL = "Cost: unknown";

export function childCostLine(u: UsageView): string {
  return u.cost !== undefined ? `Cost: ${costString(u.cost)}` : CHILD_COST_UNKNOWN_LABEL;
}

/** v2: the one host-built background indicator string. Empty means the
 *  latest state_update reported no background work (or none at all). */
export function backgroundTaskText(count: number): string {
  return count > 0 ? `${count} background task${count === 1 ? "" : "s"}` : "";
}
