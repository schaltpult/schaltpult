// Exactly-once response envelope per agent-initiated requestId.
// First resolution (UI answer, cancel dismissal, or teardown) responds
// exactly once; later attempts for the same id are logged no-ops.
// Cancellation is cooperative (JSON-RPC spec): the context signal aborting
// only tells us the peer lost interest — what to send is the three-way rule.

import { noopLog, type Log } from "../util/log.js";

export type Resolution<R> =
  | { kind: "result"; result: R }
  | { kind: "cancelled" }
  | { kind: "aborted" }
  | { kind: "error"; code: number; message: string };

export type ResponderPort<R> = {
  respond(result: R): unknown;
  respondWithError(error: { code: number; message: string }): unknown;
};

export type TrackOptions<R> = {
  responder: ResponderPort<R>;
  /** Handler-context signal: aborts on `$/cancel_request` or connection close. */
  signal?: AbortSignal;
  /** Dismiss the associated UI entry when the request is cancelled. */
  onDismiss?: (requestId: string | number) => void;
  /** Called once after any resolution; also covers pre-aborted registration. */
  onSettled?: () => void;
  /** Value sent for `{ kind: "cancelled" }` (e.g. permission outcome "cancelled"). */
  cancelledResult: R;
  /**
   * Three-way rule for signal abort:
   * - "cancelled": respond with `cancelledResult` (default)
   * - "aborted":   respond with -32800 (activity actually aborted, nothing ran)
   * - "none":      hold the response — a side effect occurred, the accurate
   *                late completion result must still be deliverable
   */
  onAbort?: "cancelled" | "aborted" | "none";
  /** Participate in the ROOT turn's cancelPending
   * sweep. Child-scoped requests opt out (false) — cancelling an ancestor
   * never settles or dismisses a descendant's requests. Default true. */
  turnScoped?: boolean;
  log?: Log;
};

type Entry<R> = {
  requestId: string | number;
  options: TrackOptions<R>;
  settled: boolean;
  dismissed: boolean;
  unsubscribe?: () => void;
};

export type TrackedRequest<R> = {
  readonly requestId: string | number;
  readonly settled: boolean;
  resolveOnce(resolution: Resolution<R>): boolean;
};

export type RequestTracker<R = unknown> = {
  track(requestId: string | number, options: TrackOptions<R>): TrackedRequest<R>;
  get(requestId: string | number): TrackedRequest<R> | undefined;
  /** Resolve by id; false (no-op) for unknown or already-settled ids. */
  resolve(requestId: string | number, resolution: Resolution<R>): boolean;
  /** Dismiss the UI entry by id; no-op (logged) if unknown or settled. */
  dismiss(requestId: string | number): boolean;
  /** Cancel pending activities using their three-way abort policy; keep the tracker usable. */
  cancelPending(): void;
  /** Resolve all outstanding requests as cancelled and clear the map. */
  teardown(): number;
};

export function createRequestTracker<R>(log: Log = noopLog): RequestTracker<R> {
  const entries = new Map<string | number, Entry<R>>();

  // Single send site: every resolution path funnels through here, so the
  // responder can never be invoked twice for one requestId.
  function send(entry: Entry<R>, resolution: Resolution<R>): void {
    switch (resolution.kind) {
      case "result":
        entry.options.responder.respond(resolution.result);
        break;
      case "cancelled":
        entry.options.responder.respond(entry.options.cancelledResult);
        break;
      case "aborted":
        entry.options.responder.respondWithError({ code: -32800, message: "Cancelled" });
        break;
      case "error":
        entry.options.responder.respondWithError({ code: resolution.code, message: resolution.message });
        break;
    }
  }

  function settle(entry: Entry<R>, resolution: Resolution<R>): boolean {
    if (entry.settled) {
      log.warn(`requestTracker: ${String(entry.requestId)} already settled — duplicate resolution ignored`);
      return false;
    }
    entry.settled = true;
    entry.unsubscribe?.();
    entries.delete(entry.requestId);
    try {
      send(entry, resolution);
    } finally {
      entry.options.onSettled?.();
    }
    return true;
  }

  function dismissEntry(entry: Entry<R>): void {
    if (entry.dismissed) return;
    entry.dismissed = true;
    entry.options.onDismiss?.(entry.requestId);
  }

  function handleAbort(entry: Entry<R>): void {
    if (entry.settled) {
      (entry.options.log ?? log).warn(
        `requestTracker: ${String(entry.requestId)} cancel after settle — dismissal is a no-op`,
      );
      return;
    }
    dismissEntry(entry);
    const rule = entry.options.onAbort ?? "cancelled";
    if (rule === "none") return; // side effect occurred; wait for the accurate result
    settle(entry, rule === "aborted" ? { kind: "aborted" } : { kind: "cancelled" });
  }

  function asTracked(entry: Entry<R>): TrackedRequest<R> {
    return {
      get requestId() {
        return entry.requestId;
      },
      get settled() {
        return entry.settled;
      },
      resolveOnce: (resolution) => settle(entry, resolution),
    };
  }

  return {
    track(requestId, options) {
      const existing = entries.get(requestId);
      if (existing) {
        log.warn(`requestTracker: ${String(requestId)} already tracked — refusing duplicate registration`);
        return asTracked(existing);
      }
      const entry: Entry<R> = { requestId, options, settled: false, dismissed: false };
      if (options.signal) {
        const signal = options.signal;
        if (signal.aborted) {
          handleAbort(entry);
        } else {
          const onAbortSignal = () => handleAbort(entry);
          signal.addEventListener("abort", onAbortSignal, { once: true });
          entry.unsubscribe = () => signal.removeEventListener("abort", onAbortSignal);
        }
      }
      // If abort handling already settled (pre-aborted signal), the entry is
      // gone from the map; still return a view so callers can no-op safely.
      if (!entry.settled) entries.set(requestId, entry);
      return asTracked(entry);
    },
    get: (requestId) => {
      const entry = entries.get(requestId);
      return entry ? asTracked(entry) : undefined;
    },
    resolve(requestId, resolution) {
      const entry = entries.get(requestId);
      if (!entry) {
        log.warn(`requestTracker: resolve of unknown request ${String(requestId)} — ignored`);
        return false;
      }
      return settle(entry, resolution);
    },
    dismiss(requestId) {
      const entry = entries.get(requestId);
      if (!entry) {
        log.warn(`requestTracker: dismiss of unknown request ${String(requestId)} — ignored`);
        return false;
      }
      dismissEntry(entry);
      return true;
    },
    cancelPending() {
      for (const entry of [...entries.values()]) {
        if (entry.options.turnScoped === false) continue; // Descendant requests survive an ancestor cancel
        handleAbort(entry);
      }
    },
    teardown() {
      const outstanding = [...entries.values()];
      for (const entry of outstanding) {
        dismissEntry(entry);
        settle(entry, { kind: "cancelled" });
      }
      entries.clear();
      return outstanding.length;
    },
  };
}
