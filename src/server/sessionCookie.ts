// One reader and builder for the session cookie shared by authorize and the
// HTTP routes. The Set-Cookie strings are pinned by test.

import { SESSION_COOKIE_NAME } from "../wire/sessionProbe.js";

const SESSION_COOKIE_PREFIX = `${SESSION_COOKIE_NAME}=`;

export type SessionCookieRead =
  | { kind: "none" }
  | { kind: "duplicate" }
  | { kind: "one"; secret: string };

export function readSessionCookie(header: string | undefined): SessionCookieRead {
  const cookies = (header ?? "").split(";").map(part => part.trim()).filter(part => part.startsWith(SESSION_COOKIE_PREFIX));
  if (cookies.length > 1) return { kind: "duplicate" };
  if (cookies.length === 0) return { kind: "none" };
  return { kind: "one", secret: cookies[0]!.slice(SESSION_COOKIE_PREFIX.length) };
}

export function sessionSetCookie(secret: string): string {
  return `${SESSION_COOKIE_NAME}=${secret}; HttpOnly; SameSite=Strict; Path=/`;
}

export function sessionClearCookie(): string {
  return `${SESSION_COOKIE_NAME}=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0`;
}
