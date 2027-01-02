// The shared client core's platform pieces, for a Node process.

import { WebSocket } from "ws";
import { RUNTIME_TAG_HEADER } from "../wire/resetPhrase.js";
import { SESSION_COOKIE_NAME } from "../wire/sessionProbe.js";
import type { ClientHttp, ClientTimers, KeyValueStore, OpenClientSocket } from "../client/ports.js";

const HANDSHAKE_TIMEOUT_MS = 10_000;

/** What "Signed-in devices" names this client by; browsers use the same words. */
const SYSTEM: Partial<Record<NodeJS.Platform, string>> = { linux: "Linux", darwin: "Mac OS X", win32: "Windows" };
const USER_AGENT = `schaltpult-tui (${SYSTEM[process.platform] ?? process.platform})`;

/** Keeps the session cookie this process was given: in memory, never logged. */
export type ServerLink = {
  readonly origin: string;
  readonly http: ClientHttp;
  readonly openSocket: OpenClientSocket;
  /** Which server process answers here. */
  runtimeTag(timeoutMs: number): Promise<string | undefined>;
};

function sessionCookieOf(headers: Headers): string | undefined {
  for (const line of headers.getSetCookie()) {
    const pair = line.split(";", 1)[0]!.trim();
    if (pair.startsWith(`${SESSION_COOKIE_NAME}_`)) return pair;
  }
  return undefined;
}

/** `origin` is `http://host[:port]`, or `https://…` behind a reverse proxy. */
export function createServerLink(origin: string): ServerLink {
  let cookie: string | undefined;
  const headers = (): Record<string, string> => ({ Origin: origin, "User-Agent": USER_AGENT, ...(cookie === undefined ? {} : { Cookie: cookie }) });

  return {
    origin,
    http: async (path, request = {}) => {
      const response = await fetch(`${origin}${path}`, {
        method: request.method ?? "GET",
        redirect: "error",
        headers: { ...headers(), ...(request.json === undefined ? {} : { "Content-Type": "application/json" }) },
        ...(request.json === undefined ? {} : { body: JSON.stringify(request.json) }),
        ...(request.timeoutMs === undefined ? {} : { signal: AbortSignal.timeout(request.timeoutMs) }),
      });
      cookie = sessionCookieOf(response.headers) ?? cookie;
      return response;
    },
    async runtimeTag(timeoutMs) {
      const response = await fetch(`${origin}/api/session`, { redirect: "error", headers: headers(), signal: AbortSignal.timeout(timeoutMs) });
      await response.body?.cancel();
      return response.headers.get(RUNTIME_TAG_HEADER) ?? undefined;
    },
    openSocket: events => {
      const socket = new WebSocket(`${origin.replace(/^http/, "ws")}/api/stream`, {
        headers: headers(),
        handshakeTimeout: HANDSHAKE_TIMEOUT_MS,
      });
      // Every failure is followed by `close`, which is what the core reads.
      socket.on("error", () => {});
      socket.on("message", (data, isBinary) => { if (!isBinary) events.message(data.toString()); });
      socket.on("close", code => events.close(code));
      return socket;
    },
  };
}

export const nodeTimers: ClientTimers = {
  now: () => performance.now(),
  schedule: (ms, run) => setTimeout(run, ms),
  cancel: handle => clearTimeout(handle as NodeJS.Timeout),
};

/** Resume tokens and pending actions live as long as the process. */
export function createMemoryStore(): KeyValueStore {
  const values = new Map<string, string>();
  return {
    getItem: key => values.get(key) ?? null,
    setItem: (key, value) => { values.set(key, value); },
    removeItem: key => { values.delete(key); },
  };
}
