// One source for the token and id shapes shared by the HTTP routes, the
// standalone authority and the client's resume storage. Browser-safe: no
// imports.

import {
  MAX_ACTION_ID_LENGTH,
  MAX_CLONE_TICKET_LENGTH,
  MAX_FAILED_ID_LENGTH,
  MAX_TAB_ID_LENGTH,
  RESUME_TOKEN_LENGTH,
} from "../domain/wireLimits.js";

/** One base64url-alphabet id, 1..max characters. */
export function boundedId(max: number): RegExp {
  return new RegExp(`^[A-Za-z0-9_-]{1,${max}}$`);
}

/** The exact shape a server-minted resume token has. */
export const RESUME_TOKEN_SHAPE = new RegExp(`^[A-Za-z0-9_-]{${RESUME_TOKEN_LENGTH}}$`);
/** The pagehide beacon's resume-token shape (the same contract). */
export const TAB_TOKEN_SHAPE = RESUME_TOKEN_SHAPE;
export const PROJECT_ID_SHAPE = /^[A-Za-z0-9_-]+$/;
export const TAB_ID_SHAPE = boundedId(MAX_TAB_ID_LENGTH);
export const ACTION_ID_SHAPE = boundedId(MAX_ACTION_ID_LENGTH);
export const CLONE_TICKET_SHAPE = boundedId(MAX_CLONE_TICKET_LENGTH);
export const FAILED_ID_SHAPE = boundedId(MAX_FAILED_ID_LENGTH);
/** The host-minted chat id shape (`chat-<suffix>`). */
export const CHAT_ID_SHAPE = /^chat-[A-Za-z0-9-]{1,64}$/;
