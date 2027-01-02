import type { IncomingMessage } from "node:http";
import type { createRuntimeAuthorization } from "./auth.js";
import { parseAllowedHost, parsePublicOrigin } from "./authFile.js";
import { isLoopbackHost } from "../util/loopback.js";
import { readSessionCookie } from "./sessionCookie.js";

/** Canonical `host:port` for comparisons: lowercase DNS and compressed IPv6. */
function canonicalHostPort(value: string): string | undefined {
  const parsed = parseAllowedHost(value);
  return parsed === undefined ? undefined : `${parsed.host}:${parsed.port}`;
}

/** A `Host` value without a port means the http default, 80 (RFC 9110). */
function parseHostHeader(value: string): { host: string; port: number } | undefined {
  return parseAllowedHost(value) ?? parseAllowedHost(`${value}:80`);
}

/** The https origin a browser would name for this `Host`. */
function hostOrigin(host: string): string | undefined {
  return parsePublicOrigin(`https://${host}`);
}

export type Access = "public" | "bootstrap" | "session";
export function authorize(req: IncomingMessage, port: number, access: Access, auth: ReturnType<typeof createRuntimeAuthorization>, networkExposed = false, allowedHosts?: readonly string[], publicOrigins?: readonly string[]): 200 | 401 | 403 {
  const headers = new Map<string, string[]>();
  for (let i = 0; i < req.rawHeaders.length; i += 2) {
    const key = req.rawHeaders[i].toLowerCase();
    const values = headers.get(key) ?? [];
    values.push(req.rawHeaders[i + 1]); headers.set(key, values);
  }
  for (const key of ["host", "origin", "sec-fetch-site", "cookie"]) if ((headers.get(key)?.length ?? 0) > 1) return 403;
  const host = headers.get("host")?.[0];
  if (!host) return 403;
  const parsedHost = parseHostHeader(host);
  if (parsedHost === undefined) return 403;
  const canonicalHost = `${parsedHost.host}:${parsedHost.port}`;
  // Default bind is loopback-only, so the Host allowlist is exact. A
  // non-loopback bind (--host) opts into network exposure: with an explicit
  // allowedHosts list or publicOrigins it matches those names plus loopback,
  // otherwise only the port. The publicOrigins count on every bind: a proxy in
  // front passes its own Host and the browser's https Origin through. Both must
  // name the same address, not two of the list.
  const loopback = parsedHost.port === port && isLoopbackHost(parsedHost.host, { stripBrackets: true });
  const hostOk = !networkExposed
    ? loopback
    : allowedHosts !== undefined || publicOrigins !== undefined
      ? loopback || (allowedHosts ?? []).some(entry => canonicalHostPort(entry) === canonicalHost)
      : parsedHost.port === port;
  const proxyOrigin = publicOrigins === undefined ? undefined : hostOrigin(host);
  const viaProxy = proxyOrigin !== undefined && publicOrigins!.includes(proxyOrigin);
  if (!hostOk && !viaProxy) return 403;
  const origin = headers.get("origin")?.[0];
  // Browsers serialize an origin on port 80 without the port.
  const sameOrigin = (viaProxy && origin === proxyOrigin) || hostOk && (origin === `http://${canonicalHost}` || (parsedHost.port === 80 && origin === `http://${parsedHost.host}`));
  if ((req.method !== "GET" && !origin) || (origin !== undefined && !sameOrigin)) return 403;
  const site = headers.get("sec-fetch-site")?.[0];
  // Address-bar navigation is matched by pathname, never by query string.
  const pathname = (req.url ?? "/").split("?")[0];
  const navigation = site === "none" && access === "public" && req.method === "GET" && pathname === "/"
    && headers.get("sec-fetch-mode")?.length === 1 && headers.get("sec-fetch-mode")?.[0] === "navigate"
    && headers.get("sec-fetch-dest")?.length === 1 && headers.get("sec-fetch-dest")?.[0] === "document";
  if (site !== undefined && site !== "same-origin" && !navigation) return 403;
  const cookie = readSessionCookie(headers.get("cookie")?.[0], auth.cookieName);
  if (cookie.kind === "duplicate") return 403;
  if (access === "session" && (cookie.kind !== "one" || !auth.valid(cookie.secret))) return 401;
  if (access === "session" && cookie.kind === "one") auth.seen(cookie.secret);
  return 200;
}
