// Pure reconnect state machine for the standalone browser shell. No DOM,
// no storage, no transport — the composition root supplies connect() and ports.

export type ConnectionState =
  | "connecting"
  | "live"
  | "reconnecting"
  | "superseded"
  | "stale"
  | "offline";

/** Bounded backoff: 250 → 500 → 1000 → 2000 → 4000 ms, then held at 4000.
 *  Attempts stay unbounded so a tab recovers once the server is reachable. */
const RECONNECT_BACKOFF_MS = [250, 500, 1000, 2000, 4000] as const;

/** One `Reconnecting…` write after 250 ms of continuous non-live. */
const RECONNECT_STATUS_DELAY_MS = 250;

/** Policy-violation close: authorization ended, never retry. */
export const AUTH_CLOSE_CODE = 1008;

/** Delay before retry `attempt` (0-based): 250 → 500 → 1000 → 2000 → 4000 ms,
 * then held at the last step. */
export function backoffDelay(attempt: number): number {
  return RECONNECT_BACKOFF_MS[Math.min(Math.max(0, attempt), RECONNECT_BACKOFF_MS.length - 1)];
}

type ReconnectPorts = {
  clock: { now(): number };
  timer: {
    schedule(delayMs: number, run: () => void): unknown;
    cancel(handle: unknown): void;
  };
};

type ReconnectDeps = {
  connect(): void;
  ports: ReconnectPorts;
  onConnection(state: ConnectionState): void;
  onStatus(text: "Reconnecting…" | ""): void;
};

export type Reconnect = {
  start(): void;
  installed(): void;
  closed(code: number | undefined): void;
  superseded(): void;
  stale(): void;
  /** Pause the armed retry while an authoritative probe answers. */
  holdRetries(): void;
  /** Resume the backoff after an inconclusive probe. */
  releaseRetries(): void;
  state(): ConnectionState;
  dispose(): void;
};

const TERMINAL: ReadonlySet<ConnectionState> = new Set<ConnectionState>(["superseded", "stale", "offline"]);

export function createReconnect(deps: ReconnectDeps): Reconnect {
  const { connect, ports, onConnection, onStatus } = deps;

  let state: ConnectionState = "connecting";
  let started = false;
  let everInstalled = false;
  let attempt = 0;
  let disposed = false;
  let statusHandle: unknown;
  let retryHandle: unknown;
  /** A probe holds the retry so no newer socket can race its answer. */
  let retryHeld = false;
  /** Start of the current continuous non-live episode. */
  let reconnectingAt: number | undefined;
  let statusVisible = false;

  const cancelStatus = (): void => {
    if (statusHandle === undefined) return;
    ports.timer.cancel(statusHandle);
    statusHandle = undefined;
  };

  const cancelRetry = (): void => {
    if (retryHandle === undefined) return;
    ports.timer.cancel(retryHandle);
    retryHandle = undefined;
  };

  /** Arm the backoff retry for the current attempt index. */
  const scheduleRetry = (): void => {
    const delay = backoffDelay(attempt);
    attempt += 1;
    retryHandle = ports.timer.schedule(delay, () => {
      retryHandle = undefined;
      if (disposed || state !== "reconnecting") return;
      connect();
    });
  };

  const goOffline = (): void => {
    cancelStatus();
    cancelRetry();
    retryHeld = false;
    reconnectingAt = undefined;
    enter("offline");
    clearStatus();
  };

  const enter = (next: ConnectionState): void => {
    if (state === next) return;
    state = next;
    onConnection(next);
  };

  const clearStatus = (): void => {
    if (!statusVisible) return;
    statusVisible = false;
    onStatus("");
  };

  const armStatus = (episodeStart: number): void => {
    if (statusHandle !== undefined || statusVisible) return;
    statusHandle = ports.timer.schedule(RECONNECT_STATUS_DELAY_MS, () => {
      statusHandle = undefined;
      if (disposed || state !== "reconnecting" || statusVisible) return;
      if (reconnectingAt !== episodeStart) return;
      if (ports.clock.now() - episodeStart < RECONNECT_STATUS_DELAY_MS) return;
      statusVisible = true;
      onStatus("Reconnecting…");
    });
  };

  /** Both terminal ends disarm every pending signal, then enter their state. */
  const enterTerminal = (terminal: "superseded" | "stale"): void => {
    if (disposed) return;
    cancelStatus();
    cancelRetry();
    retryHeld = false;
    reconnectingAt = undefined;
    statusVisible = false;
    enter(terminal);
  };

  return {
    start() {
      if (disposed || started) return;
      started = true;
      state = "connecting";
      onConnection("connecting");
      connect();
    },

    installed() {
      if (disposed || TERMINAL.has(state)) return;
      cancelStatus();
      cancelRetry();
      retryHeld = false;
      attempt = 0;
      everInstalled = true;
      reconnectingAt = undefined;
      enter("live");
      clearStatus();
    },

    closed(code) {
      if (disposed || TERMINAL.has(state)) return;
      cancelRetry();
      retryHeld = false;

      if (code === AUTH_CLOSE_CODE) {
        goOffline();
        return;
      }

      if (!everInstalled && state !== "reconnecting") {
        // No base was ever installed: the inherited Disconnected surface, no retry.
        cancelStatus();
        reconnectingAt = undefined;
        enter("offline");
        return;
      }

      const wasReconnecting = state === "reconnecting";
      enter("reconnecting");
      if (!wasReconnecting) {
        const episodeStart = ports.clock.now();
        reconnectingAt = episodeStart;
        armStatus(episodeStart);
      }

      scheduleRetry();
    },

    superseded() {
      enterTerminal("superseded");
    },

    stale() {
      enterTerminal("stale");
    },

    holdRetries() {
      if (disposed) return;
      // `closed()` already counted this attempt when it armed the retry.
      // Cancelling must not burn the step, or the release skips a backoff
      // delay and the documented 250/500/1000/2000/4000 sequence doubles.
      if (retryHandle !== undefined) {
        cancelRetry();
        attempt = Math.max(0, attempt - 1);
      }
      retryHeld = true;
    },

    releaseRetries() {
      if (disposed || !retryHeld) return;
      retryHeld = false;
      if (state !== "reconnecting") return;
      scheduleRetry();
    },

    state() {
      return state;
    },

    dispose() {
      cancelStatus();
      cancelRetry();
      retryHeld = false;
      disposed = true;
    },
  };
}
