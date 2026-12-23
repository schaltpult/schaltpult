// Delivery, receipt, restore, stop and tab statuses (messages refactor 4C). Pure:
// no DOM, no vscode, no node. Both hosts raise the same catalog message from the
// same fact; the web app's browser-only facts use the same helpers with a local
// key and its own sink.
//
// Keys replace the old per-tab status slots: at most one delivery status per
// tab and chat (`Sending…` gives way to the refusal or failure it was waiting
// for), one restore announcement per tab and chat, one stop outcome per tab, and
// one tab handover sentence per tab. The host prefixes a tab id so two tabs of
// the same project cannot overwrite each other's entries.

import type { ClientMessageSink } from "./clientMessages.js";
import { raiseUnchecked } from "./boundary.js";
import type { MessageCenter, RaiseOptions } from "./messageCenter.js";
import type { UserMessage } from "./model.js";
import type { MessageCode, MessageScope } from "./model.js";
import type { Envelope, TimelineItem } from "../timeline/types.js";

/** A raise with a runtime code (the typed overloads cannot see a variable code). */
export type RaiseStatus = (
  code: MessageCode,
  scope: MessageScope,
  params?: unknown,
  opts?: RaiseOptions,
) => UserMessage | undefined;

/** The keyed raise/clear pair a producer needs; both host and client sinks fit. */
export type StatusSink = {
  raise: RaiseStatus;
  clear(key: string): boolean;
};

export function hostStatusSink(center: Pick<MessageCenter, "raise" | "clear">): StatusSink {
  return {
    raise: (code, scope, params, opts) => raiseUnchecked(center, code, scope, params, opts),
    clear: key => center.clear(key),
  };
}

export function clientStatusSink(client: ClientMessageSink): StatusSink {
  return {
    raise: (code, scope, params, opts) => raiseUnchecked(client, code, scope, params, opts),
    clear: key => client.clear(key),
  };
}

// ---- keys -------------------------------------------------------------------

/** The one delivery status of a tab in a chat. */
export function deliveryStatusKey(tabId: string, chatId: string): string {
  return `delivery:${tabId}:${chatId}`;
}

/** The browser's own acceptance sentence (a resumed round trip, not a host fact). */
export function localDeliveryKey(chatId: string): string {
  return `delivery:local:${chatId}`;
}

/** The one lost-round-trip sentence of a chat; it survives the reconnect tick. */
export function localUnconfirmedKey(chatId: string): string {
  return `delivery:local:unconfirmed:${chatId}`;
}

/** The one restore outcome of a tab in a chat. */
export function restoreStatusKey(tabId: string, chatId: string): string {
  return `restore:${tabId}:${chatId}`;
}

/** The browser's own restore refusal (a local composer or card check). */
export function localRestoreKey(chatId: string | undefined): string {
  return `restore:local:${chatId ?? "app"}`;
}

/** The one stop outcome of a tab. */
export function stopStatusKey(tabId: string): string {
  return `stop:${tabId}`;
}

/** The one tab handover sentence of a tab. */
export function tabStatusKey(tabId: string): string {
  return `tab:${tabId}`;
}

const chatScope = (chatId: string): MessageScope => ({ kind: "chat", chatId });

function opts(key: string, targetTabId: string | undefined): RaiseOptions {
  return { key, ...(targetTabId === undefined ? {} : { targetTabId }) };
}

// ---- delivery ---------------------------------------------------------------

/** A submission this tab just sent is accepted and on its way. */
export function raiseDeliverySending(sink: StatusSink, key: string, chatId: string, targetTabId?: string): void {
  sink.raise("delivery.sending", chatScope(chatId), undefined, opts(key, targetTabId));
}

/** Rows the host writes itself. `user` never shows the agent at work. `stderr` and
 * `notice` also appear while the session is still being created (agent output, a
 * fallback notice), so they count only once the turn has actually started. */
const HOST_ROWS: ReadonlySet<string> = new Set(["stderr", "notice"]);

/** Does this op show that the agent works on the turn, so `Sending…` can go?
 * `turnActive`: the chat's turn has started (it is not idle). */
export function provesTurnUnderWay(op: Envelope["op"], turnActive: boolean): boolean {
  if (op.kind !== "append") return false;
  if (op.item.type === "user") return false;
  return HOST_ROWS.has(op.item.type) ? turnActive : true;
}

/** The same for a client that comes back and saw no op: the running turn has a
 * row after its prompt. */
export function turnShowsWork(items: readonly TimelineItem[], turnActive: boolean): boolean {
  if (!turnActive) return false;
  for (let index = items.length - 1; index >= 0; index -= 1) {
    const item = items[index]!;
    if (item.type === "user") return false;
    if (provesTurnUnderWay({ kind: "append", item }, turnActive)) return true;
  }
  return false;
}

/** The host refused the submission: the text is still in the composer. */
export function raiseDeliveryNotAccepted(sink: StatusSink, key: string, chatId: string, targetTabId?: string): void {
  sink.raise("delivery.not-accepted", chatScope(chatId), undefined, opts(key, targetTabId));
}

/** The tab's unconfirmed round trip turned out to be accepted after all. */
export function raiseDeliveryAccepted(sink: StatusSink, key: string, chatId: string): void {
  sink.raise("delivery.accepted", chatScope(chatId), undefined, opts(key, undefined));
}

/** A lost round trip: the socket closed before the host answered the send. */
export function raiseDeliveryUnconfirmed(sink: StatusSink, key: string, chatId: string): void {
  sink.raise("delivery.unconfirmed-acceptance", chatScope(chatId), undefined, opts(key, undefined));
}

/** A definite failure described in its origin chat. */
export function raiseDeliveryFailed(
  sink: StatusSink,
  key: string,
  chatId: string,
  reason: string | undefined,
  restored: boolean,
): void {
  sink.raise("delivery.failed", chatScope(chatId), { reason, restored }, opts(key, undefined));
}

/** A count of submissions whose delivery could not be confirmed. */
export function raiseDeliveryUncertain(
  sink: StatusSink,
  key: string,
  chatId: string,
  count: number,
  targetTabId?: string,
): void {
  if (count < 1) return;
  sink.raise("delivery.uncertain", chatScope(chatId), { count }, opts(key, targetTabId));
}

// ---- restore ----------------------------------------------------------------

export type RestoreOutcome = "restore.success" | "restore.refused-draft" | "restore.origin-gone" | "restore.origin-ended";

/** A Restore outcome of one rejected row. */
export function raiseRestoreStatus(
  sink: StatusSink,
  key: string,
  chatId: string | undefined,
  code: RestoreOutcome,
  targetTabId?: string,
): void {
  const scope: MessageScope = chatId === undefined ? { kind: "app" } : chatScope(chatId);
  sink.raise(code, scope, undefined, opts(key, targetTabId));
}

// ---- stop -------------------------------------------------------------------

/** `Cleared N queued messages.` / `Failed messages are still available.` */
export function raiseStopStopped(
  sink: StatusSink,
  key: string,
  cleared: number,
  hasFailed: boolean,
  targetTabId?: string,
  clearedNext = 0,
): void {
  sink.raise(
    "stop.conversation-stopped",
    { kind: "app" },
    { cleared, hasFailed, ...(clearedNext > 0 ? { clearedNext } : {}) },
    opts(key, targetTabId),
  );
}

/** `Stopped <title>. Showing <successor>.` */
export function raiseStopSuccessor(sink: StatusSink, key: string, title: string, successor: string, targetTabId?: string): void {
  sink.raise("stop.successor", { kind: "app" }, { title, successor }, opts(key, targetTabId));
}

/** `Stopped <title>. No other conversation is open; …` */
export function raiseStopSuccessorLauncher(sink: StatusSink, key: string, title: string, targetTabId?: string): void {
  sink.raise("stop.successor-launcher", { kind: "app" }, { title }, opts(key, targetTabId));
}

/**
 * A stop-and-close whose teardown failed: the process may still be running
 * (4G). One sticky entry per chat that only the user dismisses, because a later
 * successful close must not erase the fact that this attempt failed.
 */
export function raiseStopCloseFailed(
  sink: Pick<StatusSink, "raise">,
  chatId: string,
  title: string,
  options: RaiseOptions = {},
): void {
  sink.raise("chat.stop-close-failed", chatScope(chatId), { title }, options);
}

// ---- tab handover ------------------------------------------------------------

export type TabStatus = "tab.superseded" | "tab.stale" | "tab.evicted" | "tab.ended-while-away";

/** One tab handover or resync sentence, for the tab it is about. */
export function raiseTabStatus(sink: StatusSink, key: string, code: TabStatus, targetTabId?: string): void {
  sink.raise(code, { kind: "app" }, undefined, opts(key, targetTabId));
}

// ---- clone / duplicate ticket state (browser only) ---------------------------

export type CloneStatus = "clone.used" | "clone.expired";
export type DuplicateStatus =
  | "duplicate.opening"
  | "duplicate.blocked"
  | "duplicate.opened"
  | "duplicate.retry"
  | "duplicate.expired";

/** The host's reason for a failed duplicate; inert copy before the period. */
export function raiseDuplicateFailed(sink: StatusSink, key: string, reason: string): void {
  sink.raise("duplicate.failed", { kind: "app" }, { reason }, { key });
}

/** The browser's local clone/duplicate ticket sentence; one slot, replaced in place. */
export function raiseTicketStatus(sink: StatusSink, key: string, code: CloneStatus | DuplicateStatus): void {
  sink.raise(code, { kind: "app" }, undefined, { key });
}
