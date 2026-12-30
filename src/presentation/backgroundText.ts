// Pure host/view formatters for usage cost and the background-task indicator.
// Moved out of webview/statusBar.ts so host code does not import a DOM
// component for two strings; the status bar imports them from here.

import type { StopCapture } from "../application/stopGuard.js";
import type { BackgroundItemView, UsageView } from "../wire/protocol.js";
import { getOwnValue } from "../storage/dictionary.js";
import { COMMAND_COPY, SHARED_TERMS } from "./commandCopy.js";

/** No Intl dependency — a small hard-coded symbol map with the
 * currency-code fallback when ambiguous/unsupported. */
const CURRENCY_SYMBOLS: Record<string, string> = { USD: "$", EUR: "€", GBP: "£" };

/** The agent-reported amount, rounded to at most three decimals (agents sum
 * floats: 3.0297972999999994), never locale-reformatted. */
export function costString(cost: { amount: number; currency: string }): string {
  const symbol = getOwnValue(CURRENCY_SYMBOLS, cost.currency);
  const amount = String(Number(cost.amount.toFixed(3)));
  return symbol !== undefined
    ? `${symbol}${amount}`
    : `${cost.currency} ${amount}`;
}

/** The child footer cost line — the ONE cost formatter
 * (costString above) remains the single formatter; a child's cost renders
 * through it, and a reported-without-cost record renders the host-built
 * "unknown" label — never a synthesized numeric. */
const CHILD_COST_UNKNOWN_LABEL = "Cost: unknown";

export function childCostLine(u: UsageView): string {
  return u.cost !== undefined ? `Cost: ${costString(u.cost)}` : CHILD_COST_UNKNOWN_LABEL;
}

export const BACKGROUND_KIND_LABELS: Readonly<Record<BackgroundItemView["kind"], string>> = {
  terminal: "Terminal",
  tool: "Tool",
  subagent: "Subagent",
  other: "Task",
};

/** v2: the one host-built background indicator string. Empty means the
 *  latest state_update reported no background work (or none at all). */
export function backgroundTaskText(count: number): string {
  return count > 0 ? SHARED_TERMS.counts.backgroundTasks({ count }) : "";
}

/** The indicator fact of one chat; `backgroundText` is empty without background work. */
export function backgroundFactOf(items: readonly BackgroundItemView[] | undefined): { backgroundText: string; backgroundItems: readonly BackgroundItemView[] } {
  const list = items ?? [];
  return { backgroundText: backgroundTaskText(list.length), backgroundItems: list };
}

/** `2 background tasks are still running`; undefined without any. */
export function backgroundRunningText(count: number): string | undefined {
  return count > 0 ? SHARED_TERMS.counts.backgroundRunning({ count }) : undefined;
}

/** Queued and send-now prompts that closing discards; undefined = none. */
export function queuedLossText(queued: number, queueNext: number): string | undefined {
  return SHARED_TERMS.counts.queuedLoss({ queued, next: queueNext });
}

/** Requests that closing cancels; undefined = none. */
function waitingRequestsText(count: number): string | undefined {
  return count > 0 ? `${count} request${count === 1 ? " is" : "s are"} still waiting for your answer.` : undefined;
}

/** The close card's reason; undefined = the card's own sentence covers it. */
export function closeWarningText(capture: StopCapture): string | undefined {
  const running = backgroundRunningText(capture.background.length);
  const queued = queuedLossText(capture.queue.length, capture.queueNext.length);
  const unfinished = capture.turn.kind === "present" || capture.draft === "present";
  // A subagent can wait for an answer while the root turn is idle; a live turn's sentence covers its requests.
  const waiting = capture.turn.kind === "absent" ? waitingRequestsText(capture.requests.length) : undefined;
  if (running === undefined && queued === undefined && waiting === undefined) {
    // Asked again because the last consequence ended before the answer.
    return unfinished ? undefined : "Nothing in this chat is running or waiting any more.";
  }
  const parts: string[] = [];
  if (unfinished) parts.push(COMMAND_COPY["chat.stopAndClose"].closeReason);
  if (waiting !== undefined) parts.push(waiting);
  if (queued !== undefined) parts.push(queued);
  if (running !== undefined) parts.push(parts.length > 0 ? `${running}.` : `${running} in this chat.`);
  return parts.join(" ");
}
