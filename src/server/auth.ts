import { randomBytes, timingSafeEqual } from "node:crypto";
import type { AuthCredential } from "./authFile.js";

/** Bounded session set size; FIFO eviction of the oldest session beyond it. */
export const MAX_SESSIONS = 16;

/** In-memory auth state handed to a restarted server process over IPC (reset-all):
 * the bootstrap token, the active sessions and the already-validated credential.
 * `revoked` = a logout happened: the token stays unredeemable in the next process. */
export type AuthHandoff = { token: string; sessions?: string[]; revoked?: true; redeemed?: true; credential?: AuthCredential };

const SECRET_PATTERN = /^[A-Za-z0-9_-]{43}$/;

export function createRuntimeAuthorization(handoff?: AuthHandoff, credential?: AuthCredential) {
  const token = handoff === undefined ? randomBytes(32) : Buffer.from(handoff.token, "base64url");
  const activeCredential = credential ?? handoff?.credential;
  const carriedSessions = (handoff?.sessions ?? [])
    .filter(secret => SECRET_PATTERN.test(secret))
    .map(secret => Buffer.from(secret, "base64url"));
  const sessions: Buffer[] = carriedSessions.slice(-MAX_SESSIONS);
  // Token state is independent of password sessions: an unused token stays
  // redeemable across a restart even when tabs are signed in by password.
  let state: "available" | "redeemed" | "revoked" =
    handoff?.revoked === true ? "revoked"
      : handoff?.redeemed === true ? "redeemed"
      : "available";
  const equal = (a: Buffer, b: Buffer) => a.length === b.length && timingSafeEqual(a, b);

  /** Every client that joins from this computer shares one session, so that
   * starting it often never pushes a browser out of the bounded set. */
  let localSession: string | undefined;

  function mintSession(): string {
    const secret = randomBytes(32);
    sessions.push(secret);
    if (sessions.length > MAX_SESSIONS) sessions.shift();
    return secret.toString("base64url");
  }

  function valid(value: string): boolean {
    if (!SECRET_PATTERN.test(value)) return false;
    const candidate = Buffer.from(value, "base64url");
    if (candidate.length !== 32) return false;
    // Constant-time across every stored session; no early return.
    let matched = false;
    for (const session of sessions) {
      if (equal(session, candidate)) matched = true;
    }
    return matched;
  }

  return {
    bootstrapToken: token.toString("base64url"),
    mintSession,
    valid,
    /** For a caller that proved it runs as this user. */
    localSession(): string {
      if (localSession === undefined || !valid(localSession)) localSession = mintSession();
      return localSession;
    },
    redeem(value: string): string | undefined {
      if (state !== "available" || !SECRET_PATTERN.test(value) || !equal(token, Buffer.from(value, "base64url"))) return undefined;
      state = "redeemed";
      return mintSession();
    },
    revoke() {
      sessions.length = 0;
      state = "revoked";
    },
    /** The handoff for a restarted process; never logged or placed in argv. */
    handoff(): AuthHandoff {
      return {
        token: token.toString("base64url"),
        sessions: sessions.map(session => session.toString("base64url")),
        ...(state === "redeemed" ? { redeemed: true as const } : {}),
        ...(state === "revoked" ? { revoked: true as const } : {}),
        ...(activeCredential === undefined ? {} : { credential: activeCredential }),
      };
    },
  };
}
