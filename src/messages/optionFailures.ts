// Option and favorite write failures (messages refactor 4B). Pure: no DOM, no
// vscode. Both hosts build the same field-scoped sticky message from the same
// producer event: one live entry per chat, exactly like the old status-bar slot.
//
// The key is per chat because a later pick on any picker replaced the previous
// failure; the scope names the picker that failed, so the bar puts its marker
// on that field.

import { raiseFailure } from "./boundary.js";
import { tabScopedKey } from "./refusalMessages.js";
import type { Failure } from "./failure.js";
import type { MessageCenter } from "./messageCenter.js";
import type { FieldRef, MessageScope, UserMessage } from "./model.js";

/** The picker field a failure names. */
export function optionField(configId: string): FieldRef {
  return `option:${configId}`;
}

export function optionFailureKey(chatId: string, tabId?: string): string {
  return tabScopedKey(`option-rejected:${chatId}`, tabId);
}

export function favoriteFailureKey(chatId: string, tabId?: string): string {
  return tabScopedKey(`favorite-not-saved:${chatId}`, tabId);
}

export type FieldFailure = Failure & { scope: MessageScope; key: string };

/** A rejected `set_config_option`/`set_mode`; `reason` is the agent's own text, shown verbatim. */
export function optionFailure(chatId: string, configId: string, optionName: string, reason: string, tabId?: string): FieldFailure {
  return {
    code: "option.rejected",
    params: { optionName, reason },
    scope: { kind: "field", chatId, field: optionField(configId) },
    key: optionFailureKey(chatId, tabId),
  };
}

/** A durable favorite write the host refused or could not persist. */
export function favoriteFailure(chatId: string, configId: string, reason: string, tabId?: string): FieldFailure {
  return {
    code: "favorite.not-saved",
    params: { reason },
    scope: { kind: "field", chatId, field: optionField(configId) },
    key: favoriteFailureKey(chatId, tabId),
  };
}

/** Raise a field failure outside a dispatcher (the aggregate's send-time callback). */
export function raiseFieldFailure(center: Pick<MessageCenter, "raise">, failure: FieldFailure): UserMessage | undefined {
  return raiseFailure(center, failure, failure.scope);
}

export function clearOptionFailure(center: Pick<MessageCenter, "clear">, chatId: string, tabId?: string): boolean {
  return center.clear(optionFailureKey(chatId, tabId));
}

export function clearFavoriteFailure(center: Pick<MessageCenter, "clear">, chatId: string, tabId?: string): boolean {
  return center.clear(favoriteFailureKey(chatId, tabId));
}

/** Both failures clear together on a chat switch and on a panel close, as before. */
export function clearFieldFailures(center: Pick<MessageCenter, "clear">, chatId: string, tabId?: string): void {
  clearOptionFailure(center, chatId, tabId);
  clearFavoriteFailure(center, chatId, tabId);
}
