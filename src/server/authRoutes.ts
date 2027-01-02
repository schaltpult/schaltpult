// The standalone server's session, link, logout, local sign-in and password
// routes, keyed by `METHOD pathname`.

import type { IncomingMessage } from "node:http";
import type { AuthCredential } from "./authFile.js";
import { LINK_TOKEN_MS, type SignInFacts } from "./auth.js";
import { SESSION_LINK_PATH, type SessionLinkBody } from "../wire/sessionLink.js";
import { DEVICE_SIGN_OUT_PATH, DEVICES_PATH, type SignedInDevice, type SignedInDevicesBody } from "../wire/signedInDevices.js";
import { fieldsOf } from "../util/guards.js";
import { verifyCredential } from "./authFile.js";
import { throttleClientOf, parsePasswordLoginBody } from "./passwordLogin.js";
import { answerLocalSignIn, LOCAL_SIGN_IN_PATH, type LocalServerRecord } from "../util/localServer.js";
import { readSessionCookie, sessionClearCookie, sessionSetCookie } from "./sessionCookie.js";
import { networkOrigins } from "./networkOrigins.js";
import { sessionProbeBody, type SessionLoginMethod } from "../wire/sessionProbe.js";
import { readBoundedBody, readJsonBody, sendInvalid } from "./requestBody.js";
import type { AccessRoute } from "./staticRoutes.js";

export type AuthRoutesDeps = {
  auth: {
    valid(secret: string): boolean;
    cookieName: string;
    redeem(token: string, facts?: SignInFacts): string | undefined;
    mintLinkToken(by?: string): string;
    mintSession(facts?: SignInFacts): string;
    sessionId(secret: string): string | undefined;
    devices(asking: string): SignedInDevice[];
    signOut(id: string): boolean;
    localSession(): string;
    revoke(): void;
    bootstrapToken: string;
  };
  credential?: AuthCredential;
  bindHost: string;
  loginMethods(): SessionLoginMethod[];
  loginThrottle: {
    begin(client?: string): { kind: "run" } | { kind: "limited"; retryAfterMs: number };
    finish(success: boolean, client?: string): void;
  };
  revokeChannels(): void;
};

export function createAuthRoutes(deps: AuthRoutesDeps): {
  routes: Record<string, AccessRoute>;
  admitLocal(record: LocalServerRecord): void;
} {
  const { auth, credential, bindHost, loginMethods, loginThrottle, revokeChannels } = deps;
  let localRecord: LocalServerRecord | undefined;
  // authorize() has already matched the Origin with the Host.
  const secure = (req: IncomingMessage): boolean => req.headers.origin !== undefined && (credential?.publicOrigins ?? []).includes(req.headers.origin);
  const cookieOf = (req: IncomingMessage): string | undefined => {
    const cookie = readSessionCookie(req.headers.cookie, auth.cookieName);
    return cookie.kind === "one" ? cookie.secret : undefined;
  };
  const signInFacts = (req: IncomingMessage): SignInFacts => ({ userAgent: req.headers["user-agent"], replaces: cookieOf(req) });
  const routes: Record<string, AccessRoute> = {};
  routes["GET /api/session"] = { access: "bootstrap", handler: ({ req, send }) => {
    const secret = cookieOf(req);
    const authorized = secret !== undefined && auth.valid(secret);
    send(authorized ? 200 : 401, JSON.stringify(sessionProbeBody(authorized, loginMethods())));
  } };
  routes["POST /api/session"] = { access: "bootstrap", handler: async ({ req, res, send }) => {
    const data = await readJsonBody(req, 4096, (_value, text) => isSingleTokenBody(text));
    if (data === undefined) { sendInvalid(send); return; }
    const session = auth.redeem((data as { token: string }).token, signInFacts(req));
    if (!session) { send(401, '{"error":"unauthorized"}'); return; }
    res.setHeader("Set-Cookie", sessionSetCookie(auth.cookieName, session, secure(req)));
    send(200, '{"ok":true}');
  } };
  // Only the process that published its record answers; see localServerRecord.ts.
  routes[`POST ${LOCAL_SIGN_IN_PATH}`] = { access: "bootstrap", handler: async ({ req, res, send }) => {
    const buffer = await readBoundedBody(req, 1024);
    let body: unknown;
    try { body = JSON.parse(buffer?.toString("utf8") ?? ""); } catch { sendInvalid(send); return; }
    const proof = localRecord === undefined ? undefined : answerLocalSignIn(localRecord, body);
    if (proof === undefined) { send(401, '{"error":"unauthorized"}'); return; }
    res.setHeader("Set-Cookie", sessionSetCookie(auth.cookieName, auth.localSession(), secure(req)));
    send(200, JSON.stringify({ ok: true, proof }));
  } };
  routes[`POST ${SESSION_LINK_PATH}`] = { access: "session", handler: ({ req, send }) => {
    const origins = networkOrigins(bindHost, req.socket.localPort!, credential);
    const body: SessionLinkBody = { token: auth.mintLinkToken(cookieOf(req)), expiresInMs: LINK_TOKEN_MS, origins };
    send(200, JSON.stringify(body));
  } };
  // The session access of these routes needs the one valid cookie.
  const devicesBody = (req: IncomingMessage): string => {
    const body: SignedInDevicesBody = { devices: auth.devices(cookieOf(req)!) };
    return JSON.stringify(body);
  };
  routes[`GET ${DEVICES_PATH}`] = { access: "session", handler: ({ req, send }) => send(200, devicesBody(req)) };
  routes[`POST ${DEVICE_SIGN_OUT_PATH}`] = { access: "session", handler: async ({ req, res, send }) => {
    const { id } = fieldsOf(await readJsonBody(req, 256));
    if (typeof id !== "string") { sendInvalid(send); return; }
    // The asking device can have been signed out while the body came in.
    const asking = auth.sessionId(cookieOf(req)!);
    if (asking === undefined) { send(401, '{"error":"unauthorized"}'); return; }
    if (!auth.signOut(id)) { send(409, '{"error":"local-device"}'); return; }
    if (id === asking) {
      res.setHeader("Set-Cookie", sessionClearCookie(auth.cookieName, secure(req)));
      send(200, '{"devices":[]}');
      return;
    }
    send(200, devicesBody(req));
  } };
  routes["POST /api/logout"] = { access: "session", handler: ({ req, res, send }) => {
    auth.revoke(); revokeChannels(); res.setHeader("Set-Cookie", sessionClearCookie(auth.cookieName, secure(req)));
    send(200, '{"ok":true}');
  } };
  if (credential !== undefined) {
    const activeCredential = credential;
    routes["POST /api/session/password"] = { access: "bootstrap", handler: async ({ req, res, send }) => {
      const body = await readBoundedBody(req, 4096);
      if (body === undefined) { sendInvalid(send); return; }
      const parsed = parsePasswordLoginBody(req.headers["content-type"], body);
      if (!parsed.ok) { sendInvalid(send); return; }
      // Per-client throttle keyed by the TCP peer address; X-Forwarded-For is
      // never trusted.
      const client = throttleClientOf(req.socket.remoteAddress);
      const attempt = loginThrottle.begin(client);
      if (attempt.kind === "limited") {
        send(429, JSON.stringify({ error: "rate-limited", retryAfterMs: attempt.retryAfterMs }));
        return;
      }
      let ok = false;
      try {
        ok = await verifyCredential(activeCredential, parsed.username, parsed.password);
      } finally {
        loginThrottle.finish(ok, client);
      }
      if (!ok) { send(401, '{"error":"unauthorized"}'); return; }
      const secret = auth.mintSession(signInFacts(req));
      res.setHeader("Set-Cookie", sessionSetCookie(auth.cookieName, secret, secure(req)));
      send(200, '{"ok":true}');
    } };
  }
  return {
    routes,
    admitLocal(record) { localRecord = record; },
  };
}

/** The exact token-redeem body: one `token` string of token characters. */
const SINGLE_TOKEN_BODY = /^\s*\{\s*"token"\s*:\s*"[A-Za-z0-9_-]*"\s*\}\s*$/;

function isSingleTokenBody(text: string): boolean {
  return SINGLE_TOKEN_BODY.test(text);
}
