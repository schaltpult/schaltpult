import { randomBytes, timingSafeEqual } from "node:crypto";
import type { AuthCredential } from "./authFile.js";
import { SESSION_COOKIE_NAME } from "../wire/sessionProbe.js";
import type { SignedInDevice } from "../wire/signedInDevices.js";

/** Bounded session set size; FIFO eviction of the oldest session beyond it. */
export const MAX_SESSIONS = 16;

/** Links to continue in a browser: each signs in once, and not for long. */
export const LINK_TOKEN_MS = 5 * 60_000;
const MAX_LINK_TOKENS = 8;

/** In-memory auth state handed to a restarted server process over IPC (reset-all):
 * the bootstrap token, the active sessions and the already-validated credential.
 * `revoked` = a logout happened: the token stays unredeemable in the next process. */
export type AuthHandoff = { token: string; sessions?: string[]; /** One per entry of `sessions`. */ devices?: DeviceFacts[]; revoked?: true; redeemed?: true; credential?: AuthCredential };

/** What the list of devices shows of a sign-in. */
type DeviceFacts = { id: string; userAgent: string; local: boolean; signedInAt: number; lastActiveAt: number };
type Session = DeviceFacts & { secret: Buffer; connections: number };

/** Who signs in. `replaces` is the cookie the same browser still has. */
export type SignInFacts = { userAgent?: string; replaces?: string };

const MAX_USER_AGENT_LENGTH = 256;

const SECRET_PATTERN = /^[A-Za-z0-9_-]{43}$/;

export function createRuntimeAuthorization(handoff?: AuthHandoff, credential?: AuthCredential, now: () => number = () => performance.now(), options: {
  /** Differs by server, because browsers share cookies between the ports of a host. */
  cookieName?: string;
  wallClock?: () => number;
} = {}) {
  const wallClock = options.wallClock ?? Date.now;
  const token = handoff === undefined ? randomBytes(32) : Buffer.from(handoff.token, "base64url");
  const activeCredential = credential ?? handoff?.credential;
  const newSession = (secret: Buffer, facts: Partial<DeviceFacts> = {}): Session => ({
    id: facts.id ?? randomBytes(8).toString("hex"),
    userAgent: facts.userAgent ?? "",
    local: facts.local ?? false,
    signedInAt: facts.signedInAt ?? wallClock(),
    lastActiveAt: facts.lastActiveAt ?? wallClock(),
    secret,
    connections: 0,
  });
  let sessions: Session[] = (handoff?.sessions ?? [])
    .map((secret, index) => ({ secret, facts: handoff?.devices?.[index] }))
    .filter(({ secret }) => SECRET_PATTERN.test(secret))
    .map(({ secret, facts }) => newSession(Buffer.from(secret, "base64url"), facts))
    .slice(-MAX_SESSIONS);
  let sessionEnded: (id: string) => void = () => {};
  // Token state is independent of password sessions: an unused token stays
  // redeemable across a restart even when tabs are signed in by password.
  let state: "available" | "redeemed" | "revoked" =
    handoff?.revoked === true ? "revoked"
      : handoff?.redeemed === true ? "redeemed"
      : "available";
  const equal = (a: Buffer, b: Buffer) => a.length === b.length && timingSafeEqual(a, b);

  /** Every client that joins from this computer shares one session, so that
   * starting it often never pushes a browser out of the bounded set. */
  const localSession = (): Session | undefined => sessions.find(session => session.local);

  /** Not carried into a restarted process. `by` is the sign-in that asked for the link. */
  let linkTokens: { secret: Buffer; expiresAt: number; by: string | undefined }[] = [];

  function addSession(facts: Partial<DeviceFacts>): string {
    const session = newSession(randomBytes(32), facts);
    sessions.push(session);
    if (sessions.length > MAX_SESSIONS) endSession(sessions[0]!.id);
    return session.secret.toString("base64url");
  }

  function mintSession({ userAgent = "", replaces }: SignInFacts = {}): string {
    const facts = { userAgent: userAgent.slice(0, MAX_USER_AGENT_LENGTH) };
    const previous = replaces === undefined ? undefined : find(replaces);
    if (previous === undefined || previous.local) return addSession(facts);
    // The same browser signs in again: one device, with a new secret. Its open
    // tabs stay connected and use the new cookie from now on.
    const renewed = Object.assign(previous, facts, { secret: randomBytes(32), signedInAt: wallClock(), lastActiveAt: wallClock() });
    sessions = [...sessions.filter(session => session !== renewed), renewed];
    return renewed.secret.toString("base64url");
  }

  function find(value: string): Session | undefined {
    if (!SECRET_PATTERN.test(value)) return undefined;
    const candidate = Buffer.from(value, "base64url");
    if (candidate.length !== 32) return undefined;
    // Constant-time across every stored session; no early return.
    let matched: Session | undefined;
    for (const session of sessions) {
      if (equal(session.secret, candidate)) matched = session;
    }
    return matched;
  }

  /** Ends one sign-in with its connections and the links it made. */
  function endSession(id: string): void {
    if (!sessions.some(session => session.id === id)) return;
    sessions = sessions.filter(session => session.id !== id);
    linkTokens = linkTokens.filter(link => link.by !== id);
    sessionEnded(id);
  }

  const withId = (id: string): Session | undefined => sessions.find(session => session.id === id);

  return {
    bootstrapToken: token.toString("base64url"),
    cookieName: options.cookieName ?? SESSION_COOKIE_NAME,
    mintSession,
    valid: (value: string): boolean => find(value) !== undefined,
    /** Called with the id of a sign-in that ended by itself, not by `revoke`. */
    onSessionEnd(listener: (id: string) => void): void { sessionEnded = listener; },
    sessionId: (value: string): string | undefined => find(value)?.id,
    /** An authorized request. */
    seen(value: string): void {
      const session = find(value);
      if (session !== undefined) session.lastActiveAt = wallClock();
    },
    connected(id: string): void {
      const session = withId(id);
      if (session === undefined) return;
      session.connections += 1;
      session.lastActiveAt = wallClock();
    },
    disconnected(id: string): void {
      const session = withId(id);
      if (session === undefined) return;
      session.connections -= 1;
      session.lastActiveAt = wallClock();
    },
    /** The asking device first, then the most recently active. */
    devices(asking: string): SignedInDevice[] {
      const current = find(asking);
      return sessions.map(({ secret: _secret, connections, ...facts }) => ({ ...facts, current: facts.id === current?.id, connected: connections > 0 }))
        .sort((a, b) => Number(b.current) - Number(a.current) || Number(b.connected) - Number(a.connected) || b.lastActiveAt - a.lastActiveAt);
    },
    /** False for the shared local sign-in: its clients would be back at once. */
    signOut(id: string): boolean {
      if (withId(id)?.local === true) return false;
      endSession(id);
      return true;
    },
    /** For a caller that proved it runs as this user. */
    localSession(): string {
      return localSession()?.secret.toString("base64url") ?? addSession({ local: true });
    },
    /** For a signed-in client that hands over to a browser. */
    mintLinkToken(by?: string): string {
      const secret = randomBytes(32);
      linkTokens = [...linkTokens.filter(link => link.expiresAt > now()), { secret, expiresAt: now() + LINK_TOKEN_MS, by: by === undefined ? undefined : find(by)?.id }].slice(-MAX_LINK_TOKENS);
      return secret.toString("base64url");
    },
    redeem(value: string, facts: SignInFacts = {}): string | undefined {
      if (!SECRET_PATTERN.test(value)) return undefined;
      const candidate = Buffer.from(value, "base64url");
      const link = linkTokens.find(entry => equal(entry.secret, candidate));
      if (link !== undefined) {
        linkTokens = linkTokens.filter(entry => entry !== link);
        return link.expiresAt > now() ? mintSession(facts) : undefined;
      }
      if (state !== "available" || !equal(token, candidate)) return undefined;
      state = "redeemed";
      return mintSession(facts);
    },
    revoke() {
      sessions = [];
      linkTokens = [];
      state = "revoked";
    },
    /** The handoff for a restarted process; never logged or placed in argv. */
    handoff(): AuthHandoff {
      return {
        token: token.toString("base64url"),
        sessions: sessions.map(session => session.secret.toString("base64url")),
        devices: sessions.map(({ id, userAgent, local, signedInAt, lastActiveAt }) => ({ id, userAgent, local, signedInAt, lastActiveAt })),
        ...(state === "redeemed" ? { redeemed: true as const } : {}),
        ...(state === "revoked" ? { revoked: true as const } : {}),
        ...(activeCredential === undefined ? {} : { credential: activeCredential }),
      };
    },
  };
}
