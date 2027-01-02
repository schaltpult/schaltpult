// One reader and builder for the session cookie shared by authorize and the
// HTTP routes. The Set-Cookie strings are pinned by test.

import { createHash } from "node:crypto";
import { hostname } from "node:os";
import { SESSION_COOKIE_NAME } from "../wire/sessionProbe.js";
import type { StateDirInput } from "../storage/atomicDocumentFile.js";

/** One name per server. Browsers share cookies between the ports of a host, so
 * with one name for all, signing in to one server would sign out of another.
 * One server runs per state directory; the computer's name tells apart servers
 * of several computers behind one proxy name. The same after a restart, so that
 * browsers do not collect old cookies. */
export function sessionCookieName(stateDir: StateDirInput, computer = hostname()): string {
  const directory = typeof stateDir === "string" ? stateDir : stateDir.kind === "ready" ? stateDir.stateDir : "";
  return `${SESSION_COOKIE_NAME}_${createHash("sha256").update(JSON.stringify([computer, directory])).digest("hex").slice(0, 12)}`;
}

type SessionCookieRead =
  | { kind: "none" }
  | { kind: "duplicate" }
  | { kind: "one"; secret: string };

export function readSessionCookie(header: string | undefined, name: string): SessionCookieRead {
  const prefix = `${name}=`;
  const cookies = (header ?? "").split(";").map(part => part.trim()).filter(part => part.startsWith(prefix));
  if (cookies.length > 1) return { kind: "duplicate" };
  if (cookies.length === 0) return { kind: "none" };
  return { kind: "one", secret: cookies[0]!.slice(prefix.length) };
}

/** `secure`: the browser came over https, through the proxy of a public origin. */
export function sessionSetCookie(name: string, secret: string, secure = false): string {
  return `${name}=${secret}; HttpOnly; SameSite=Strict; Path=/${secure ? "; Secure" : ""}`;
}

export function sessionClearCookie(name: string, secure = false): string {
  return `${name}=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0${secure ? "; Secure" : ""}`;
}
