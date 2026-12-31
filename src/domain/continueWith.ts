// "Continue with another agent": how much of a chat goes into the new chat's
// message box. Shared by every client and the wire intent rules.

import { MAX_DRAFT_TEXT_LENGTH } from "./wireLimits.js";

export const CONTINUE_SCOPES = ["whole", "last"] as const;
export type ContinueScope = (typeof CONTINUE_SCOPES)[number];

export function isContinueScope(value: unknown): value is ContinueScope {
  return value === "whole" || value === "last";
}

/** How many user/agent messages "the last part" keeps. */
export const CONTINUE_RECENT_MESSAGES = 20;

/** Room left in the message box for the user to write beside the conversation. */
export const CONTINUE_WRITE_ROOM = 10_000;

/** The text goes into a message box and leaves room to write; the draft cap bounds the join. */
export const CONTINUE_TEXT_LIMIT = MAX_DRAFT_TEXT_LENGTH - CONTINUE_WRITE_ROOM;

/** A count with thousands separators (100000 -> 100,000). */
export function formatContinueLimit(limit: number): string {
  return String(limit).replace(/\B(?=(\d{3})+(?!\d))/g, ",");
}

export type ContinueDraftJoin =
  | { readonly joined: true; readonly text: string; readonly prefix: number }
  | { readonly joined: false; readonly text: string; readonly limit: number };

/**
 * Join the conversation and the user's draft: conversation first, one empty
 * line, then the draft. `prefix` is where the draft starts in `text`. When
 * together they exceed `limit`, the draft stays as it is and is returned.
 */
export function joinContinueDraft(
  conversation: string,
  draft: string,
  limit: number = MAX_DRAFT_TEXT_LENGTH,
): ContinueDraftJoin {
  if (conversation === "") return { joined: true, text: draft, prefix: 0 };
  if (draft === "") {
    return conversation.length <= limit
      ? { joined: true, text: conversation, prefix: conversation.length }
      : { joined: false, text: draft, limit };
  }
  const prefix = `${conversation.replace(/\n+$/, "")}\n\n`;
  const text = `${prefix}${draft}`;
  return text.length <= limit
    ? { joined: true, text, prefix: prefix.length }
    : { joined: false, text: draft, limit };
}
