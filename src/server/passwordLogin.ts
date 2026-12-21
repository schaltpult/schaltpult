// Password-login request body parsing and the per-client failure throttle.
// Pure helpers: no HTTP server and no DOM.

import { isPlainObject } from "../util/guards.js";
import { normalizeUsername, PASSWORD_MAX_LENGTH, USERNAME_MAX_LENGTH } from "./authFile.js";

export type PasswordLoginBody =
  | { ok: true; username: string; password: string }
  | { ok: false };

/** Strict `<method> <type>` media type check; parameters (`; charset=...`) allowed. */
function isJsonContentType(contentType: string | undefined): boolean {
  if (contentType === undefined) return false;
  const mediaType = contentType.split(";")[0]?.trim().toLowerCase();
  return mediaType === "application/json";
}

export function parsePasswordLoginBody(contentType: string | undefined, body: Buffer): PasswordLoginBody {
  if (!isJsonContentType(contentType)) return { ok: false };
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(body);
  } catch {
    return { ok: false };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return { ok: false };
  }
  if (!isPlainObject(parsed)) return { ok: false };
  const keys = Object.keys(parsed);
  if (keys.length !== 2 || !Object.prototype.hasOwnProperty.call(parsed, "username")
    || !Object.prototype.hasOwnProperty.call(parsed, "password")) return { ok: false };
  const { username, password } = parsed;
  if (typeof username !== "string" || typeof password !== "string") return { ok: false };
  const normalizedUsername = normalizeUsername(username);
  if (normalizedUsername.length === 0 || password.length === 0) return { ok: false };
  if (normalizedUsername.length > USERNAME_MAX_LENGTH || password.normalize("NFC").length > PASSWORD_MAX_LENGTH) return { ok: false };
  return { ok: true, username: normalizedUsername, password };
}

/** Delay after the Nth consecutive failure: 0, 1 s, 2 s, 4 s, 8 s, then 30 s cap. */
export function failureDelayMs(failures: number): number {
  if (failures <= 1) return 0;
  if (failures === 2) return 1000;
  if (failures === 3) return 2000;
  if (failures === 4) return 4000;
  if (failures === 5) return 8000;
  return 30_000;
}

export type LoginThrottle = {
  begin(client?: string): { kind: "run" } | { kind: "limited"; retryAfterMs: number };
  finish(success: boolean, client?: string): void;
};

/** Bound on tracked client addresses; expired entries are pruned first. */
export const MAX_THROTTLE_CLIENTS = 1024;
/** Idle time after the failure delay before an entry is pruned and resets. */
export const THROTTLE_ENTRY_IDLE_MS = 5 * 60_000;

type ThrottleEntry = { failures: number; nextAllowedAt: number; expiresAt: number; inFlight: boolean };

export function createLoginThrottle(now: () => number = Date.now): LoginThrottle {
  const clients = new Map<string, ThrottleEntry>();

  function prune(at: number): void {
    for (const [client, entry] of clients) {
      if (!entry.inFlight && entry.expiresAt <= at) clients.delete(client);
    }
  }

  function touch(client: string, entry: ThrottleEntry): void {
    clients.delete(client);
    clients.set(client, entry);
  }

  function ensureRoom(at: number): void {
    prune(at);
    while (clients.size >= MAX_THROTTLE_CLIENTS) {
      let victim: string | undefined;
      for (const [client, entry] of clients) {
        if (!entry.inFlight) { victim = client; break; }
      }
      if (victim === undefined) victim = clients.keys().next().value;
      if (victim === undefined) return;
      clients.delete(victim);
    }
  }

  return {
    begin(client = "") {
      const at = now();
      prune(at);
      const entry = clients.get(client);
      if (entry !== undefined) {
        if (at < entry.nextAllowedAt) return { kind: "limited", retryAfterMs: entry.nextAllowedAt - at };
        if (entry.inFlight) return { kind: "limited", retryAfterMs: Math.max(entry.nextAllowedAt - at, 1000) };
        entry.inFlight = true;
        touch(client, entry);
        return { kind: "run" };
      }
      ensureRoom(at);
      clients.set(client, { failures: 0, nextAllowedAt: 0, expiresAt: at + THROTTLE_ENTRY_IDLE_MS, inFlight: true });
      return { kind: "run" };
    },
    finish(success, client = "") {
      const entry = clients.get(client);
      if (entry === undefined) return;
      entry.inFlight = false;
      if (success) {
        clients.delete(client);
        return;
      }
      entry.failures += 1;
      entry.nextAllowedAt = now() + failureDelayMs(entry.failures);
      entry.expiresAt = entry.nextAllowedAt + THROTTLE_ENTRY_IDLE_MS;
      touch(client, entry);
    },
  };
}
