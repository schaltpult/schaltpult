// One wording for context use and cost, for every client.

import type { UsageView } from "../wire/protocol.js";
import { costString } from "./backgroundText.js";

/** Human-readable token counts: 950 → "950", 42000 → "42k", 1500000 → "1.5m". */
function abbrevTokens(n: number): string {
  if (n >= 1000000) return `${(n / 1000000).toFixed(1).replace(/\.0$/, "")}m`;
  return n >= 1000 ? `${Math.round(n / 1000)}k` : `${n}`;
}

/** `used`/`size` once both are held; null → no percentage, no meter. */
export function windowOf(u: UsageView): { used: number; size: number } | null {
  return u.used !== undefined && u.size !== undefined ? { used: u.used, size: u.size } : null;
}

/** The context numbers alone: `Context used/total (P%)`, a bare token
 * count, or nothing when no number is held. Never an invented percentage. */
function contextNumbers(u: UsageView): string {
  if (u.used === undefined) return "";
  const w = windowOf(u);
  if (w === null || w.size <= 0) return `${abbrevTokens(u.used)} tokens`;
  const pct = Math.round((w.used / w.size) * 100);
  return `Context ${abbrevTokens(w.used)}/${abbrevTokens(w.size)} (${pct}%)`;
}

/** Whether a footer has anything to show (a record may hold no values). */
export function hasUsageText(u: UsageView): boolean {
  return contextNumbers(u) !== "" || u.cost !== undefined;
}

/** Exported for the child view's read-only usage footer — one
 * formatter, never a forked copy of the context text. */
export function contextText(u: UsageView): string {
  const numbers = contextNumbers(u);
  const cost = u.cost !== undefined ? costString(u.cost) : "";
  return [numbers, cost].filter((part) => part !== "").join(" · ");
}

/** Tooltip detail: used/capacity/pct (+ cost) — the full data behind the
 * compact text. Threshold states keep their paired text as the prefix. */
export function contextTitle(u: UsageView): string {
  const w = windowOf(u);
  if (w !== null && w.size > 0) return contextText(u);
  const numbers = u.used === undefined ? "" : `${abbrevTokens(u.used)} tokens used`;
  const cost = u.cost !== undefined ? costString(u.cost) : "";
  return [numbers, cost].filter((part) => part !== "").join(" · ");
}
