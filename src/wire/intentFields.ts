// Pure field parsers shared by the wire intent rules and the server authority.
// Membership, liveness and target gates stay with each host; only the shape
// and pairing of these payload fields lives here. Reason wording is supplied
// by the caller so each host keeps its refusal strings.

import { MAX_ANCHOR_ITEM_ID } from "../domain/wireLimits.js";
import { capturedTurnOf } from "./intentRules/shared.js";

export type ParsedFields<F> = { ok: true; fields: F } | { ok: false; reason: string };

export type CapturedTurnMessages = {
  generation: string;
  turnToken: string;
  pair: string;
};

/** `{ generation?, turnToken? }`: both integer >= 1 and travelling together. */
export function parseDismissHealthFields(
  raw: Record<string, unknown>,
  messages: CapturedTurnMessages,
): ParsedFields<{ generation?: number; turnToken?: number }> {
  const parsed = capturedTurnOf(raw, { paired: true });
  if (!parsed.ok) {
    return { ok: false, reason: parsed.kind === "generation" ? messages.generation : parsed.kind === "turnToken" ? messages.turnToken : messages.pair };
  }
  return { ok: true, fields: parsed.fields };
}

/** `{ enabled: boolean }`. */
export function parseAutoApproveFields(
  raw: Record<string, unknown>,
  messages: { enabled: string },
): ParsedFields<{ enabled: boolean }> {
  if (typeof raw.enabled !== "boolean") return { ok: false, reason: messages.enabled };
  return { ok: true, fields: { enabled: raw.enabled } };
}

/** `{ anchorItemId?: string; pinned: boolean }`. */
export function parseViewportFields(
  raw: Record<string, unknown>,
  messages: { anchorItemId: string; pinned: string },
): ParsedFields<{ anchorItemId?: string; pinned: boolean }> {
  const anchorItemId = raw.anchorItemId;
  if (anchorItemId !== undefined && (typeof anchorItemId !== "string" || anchorItemId.length > MAX_ANCHOR_ITEM_ID)) {
    return { ok: false, reason: messages.anchorItemId };
  }
  if (typeof raw.pinned !== "boolean") return { ok: false, reason: messages.pinned };
  return {
    ok: true,
    fields: {
      ...(anchorItemId !== undefined ? { anchorItemId } : {}),
      pinned: raw.pinned,
    },
  };
}
