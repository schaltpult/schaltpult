// One-use, source-bound, expiring clone tickets. The store is
// the only clone authority for the explicit app Duplicate action; it holds no
// connection state and never logs a ticket value.

import { randomBytes } from "node:crypto";
import { isObjectLike } from "../util/guards.js";

export type CloneTicketSource = {
  tabId: string;
  /** `cloned` is the caller's to send once the clone is really applied;
   * `failed` reports a consume that could not be applied (never silently). */
  notify(event: "cloned" | "expired" | "failed"): void;
};

export type CloneTicketClaim = { boundProjectId: string | undefined };

export type CloneTicketRefusal = "used" | "expired" | "foreign";

export type CloneTicketOutcome<T> =
  // The transaction is still open — the caller applies the payload
  // and only then notifies the source.
  | { ok: true; projectId: string; sourceTabId: string; payload: T; notify: (event: "cloned" | "failed") => void }
  | { ok: false; reason: CloneTicketRefusal };

export type CloneTicketsOptions = {
  ttlMs?: number;
  now?: () => number;
  mintId?: () => string;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (handle: unknown) => void;
  maxPerSource?: number;
};

export type CloneTickets<T> = {
  mint(source: CloneTicketSource, projectId: string, payload: T): { ticket: string; expiresAt: number };
  consume(ticket: string, claim: CloneTicketClaim): CloneTicketOutcome<T>;
  revokeSource(tabId: string): void;
  dispose(): void;
};

type LiveTicket<T> = {
  projectId: string;
  sourceTabId: string;
  source: CloneTicketSource;
  payload: T;
  expiresAt: number;
  timer: unknown;
};

type Tombstone = { reason: "used" | "expired"; dropAfter: number };

function deepFreeze<T>(value: T, seen = new Set<object>()): T {
  if (!isObjectLike(value)) return value;
  if (seen.has(value)) return value;
  seen.add(value);
  Object.freeze(value);
  for (const key of Object.keys(value)) deepFreeze(value[key], seen);
  return value;
}

export function createCloneTickets<T>(options: CloneTicketsOptions = {}): CloneTickets<T> {
  const ttlMs = options.ttlMs ?? 60_000;
  const now = options.now ?? Date.now;
  const mintId = options.mintId ?? (() => randomBytes(32).toString("base64url"));
  const maxPerSource = options.maxPerSource ?? 4;
  const setTimer = options.setTimer ?? ((fn: () => void, ms: number): unknown => {
    const handle = setTimeout(fn, ms);
    // An unsettled ticket must never keep the process alive.
    handle.unref();
    return handle;
  });
  const clearTimer = options.clearTimer ?? ((handle: unknown): void => {
    clearTimeout(handle as ReturnType<typeof setTimeout>);
  });

  // Ticket identity is exact string equality with the minted value; anything
  // else (wrong length, illegal character) can only miss the map.
  const tickets = new Map<string, LiveTicket<T>>();
  const tombstones = new Map<string, Tombstone>();
  const dropAfterFor = (live: LiveTicket<T>): number => live.expiresAt + ttlMs;

  const sweep = (at: number): void => {
    for (const [ticket, tombstone] of tombstones) {
      if (tombstone.dropAfter <= at) tombstones.delete(ticket);
    }
  };
  const take = (ticket: string): LiveTicket<T> | undefined => {
    const live = tickets.get(ticket);
    if (live === undefined) return undefined;
    tickets.delete(ticket);
    clearTimer(live.timer);
    return live;
  };
  const bury = (ticket: string, live: LiveTicket<T>, reason: Tombstone["reason"]): void => {
    tombstones.set(ticket, { reason, dropAfter: dropAfterFor(live) });
  };
  const expire = (ticket: string): void => {
    const live = take(ticket);
    if (live === undefined) return;
    bury(ticket, live, "expired");
    live.source.notify("expired");
  };
  const liveTicketsOf = (tabId: string): string[] => {
    const found: string[] = [];
    for (const [ticket, live] of tickets) {
      if (live.sourceTabId === tabId) found.push(ticket);
    }
    return found;
  };

  return {
    mint(source, projectId, payload) {
      const at = now();
      sweep(at);
      // Map order is insertion order, so the cap releases the oldest first.
      const existing = liveTicketsOf(source.tabId);
      while (existing.length >= maxPerSource) {
        const oldest = existing.shift() as string;
        const live = take(oldest);
        if (live !== undefined) bury(oldest, live, "expired");
      }
      const ticket = mintId();
      const expiresAt = at + ttlMs;
      const live: LiveTicket<T> = {
        projectId,
        sourceTabId: source.tabId,
        source,
        payload: deepFreeze(structuredClone(payload)),
        expiresAt,
        timer: undefined,
      };
      tickets.set(ticket, live);
      live.timer = setTimer(() => expire(ticket), ttlMs);
      return { ticket, expiresAt };
    },
    consume(ticket, claim) {
      const at = now();
      sweep(at);
      // Single use: the record is gone (and its timer cleared) before any
      // outcome leaves this function, so a replay finds a tombstone instead.
      const live = take(ticket);
      if (live === undefined) {
        const tombstone = tombstones.get(ticket);
        return tombstone === undefined ? { ok: false, reason: "foreign" } : { ok: false, reason: tombstone.reason };
      }
      if (at > live.expiresAt) {
        bury(ticket, live, "expired");
        live.source.notify("expired");
        return { ok: false, reason: "expired" };
      }
      if (claim.boundProjectId !== undefined && claim.boundProjectId !== live.projectId) {
        bury(ticket, live, "used");
        return { ok: false, reason: "foreign" };
      }
      bury(ticket, live, "used");
      // The source is told only after the clone is applied (or
      // refused); consuming alone is not success.
      return {
        ok: true,
        projectId: live.projectId,
        sourceTabId: live.sourceTabId,
        payload: live.payload,
        notify: event => live.source.notify(event),
      };
    },
    revokeSource(tabId) {
      // The source tab closed: its private draft copies die with it, silently.
      for (const ticket of liveTicketsOf(tabId)) {
        const live = take(ticket);
        if (live !== undefined) bury(ticket, live, "expired");
      }
    },
    dispose() {
      for (const ticket of [...tickets.keys()]) take(ticket);
      tombstones.clear();
    },
  };
}
