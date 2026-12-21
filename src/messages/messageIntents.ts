// Field validation for the two renderer -> host message intents (messages
// refactor 3A). Pure: no DOM, no vscode. The panel's shared intent validator and
// the standalone command authority both call these, so the bounds live once.
//
//   message/dismiss { key, episode? }   the user dismissed a host-owned message
//   message/action  { key, actionId }   the user pressed a button on one
//
// Strictness (no extra fields) is each caller's own key check; this module
// validates the values.

import { MAX_MESSAGE_ACTION_ID_LENGTH, MAX_MESSAGE_KEY_LENGTH } from "./model.js";

export type MessageDismissFields = { key: string; episode?: number };
export type MessageActionFields = { key: string; actionId: string };

type Parsed<T> = { ok: true; fields: T } | { ok: false; reason: string };

/** Printable text only: no control characters, never empty, bounded. */
function boundedToken(value: unknown, max: number): value is string {
  // eslint-disable-next-line no-control-regex
  return typeof value === "string" && value.length > 0 && value.length <= max && !/[\u0000-\u001f\u007f]/.test(value);
}

export function parseMessageDismiss(raw: Record<string, unknown>): Parsed<MessageDismissFields> {
  if (!boundedToken(raw.key, MAX_MESSAGE_KEY_LENGTH)) return { ok: false, reason: "message/dismiss needs a bounded message key" };
  const episode = raw.episode;
  if (episode !== undefined && (typeof episode !== "number" || !Number.isSafeInteger(episode) || episode < 0)) {
    return { ok: false, reason: "message/dismiss episode must be a non-negative integer" };
  }
  return { ok: true, fields: episode === undefined ? { key: raw.key } : { key: raw.key, episode } };
}

export function parseMessageAction(raw: Record<string, unknown>): Parsed<MessageActionFields> {
  if (!boundedToken(raw.key, MAX_MESSAGE_KEY_LENGTH)) return { ok: false, reason: "message/action needs a bounded message key" };
  if (!boundedToken(raw.actionId, MAX_MESSAGE_ACTION_ID_LENGTH)) {
    return { ok: false, reason: "message/action needs a bounded action id" };
  }
  return { ok: true, fields: { key: raw.key, actionId: raw.actionId } };
}
