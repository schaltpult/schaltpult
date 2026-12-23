// Observe-only turn
// inactivity watchdog. Silence is NOT evidence of failure — this module
// computes an independent "possibly stalled" health detail and nothing else:
// no process, protocol, selection or settlement effects ever leave it.
//
// Locked policy (phase 08 CONTEXT):
// - Configurable threshold, default 300 s; 0 maps to an explicit disabled
//   policy (never an immediate deadline); nonfinite/negative values fall
//   back to the documented default with a diagnostic.
// - Meaningful progress = accepted turn-scoped agent message/tool/plan/usage
//   changes, child transcript activity and accepted subagent announcements
//   for the live session and owning generation/turn. Duplicated no-op
//   status/usage frames and repeated identical announcements, titles/options/
//   commands, stderr, traffic and typing are not progress.
// - Excluded waits (user input pending, idle) stop the clock and clear the
//   visible warning; resume continues with the remaining eligible budget.
// - Clock and timer are injected; generation/turn/epoch guards make every
//   late callback inert.

export const DEFAULT_INACTIVITY_WARNING_SECONDS = 300;
/** Documented upper bound (24 h); shared with the authority and stores. */
export const MAX_INACTIVITY_WARNING_SECONDS = 86_400;

export type InactivityPolicy =
  | { state: "disabled" }
  | { state: "enabled"; thresholdSeconds: number };

export type InactivitySetting = {
  policy: InactivityPolicy;
  /** "fallback" = malformed input replaced by the documented default. */
  source: "default" | "configured" | "disabled-by-setting" | "fallback";
  diagnostic?: string;
};

/** Configuration boundary: every nonfinite/negative value is rejected here. */
export function normalizeInactivitySetting(raw: unknown): InactivitySetting {
  if (raw === undefined || raw === null) {
    return { policy: { state: "enabled", thresholdSeconds: DEFAULT_INACTIVITY_WARNING_SECONDS }, source: "default" };
  }
  if (typeof raw !== "number" || !Number.isFinite(raw)) {
    return {
      policy: { state: "enabled", thresholdSeconds: DEFAULT_INACTIVITY_WARNING_SECONDS },
      source: "fallback",
      diagnostic: `schaltpult.inactivityWarningSeconds must be a finite number >= 0 — got ${String(raw)}; using the default ${DEFAULT_INACTIVITY_WARNING_SECONDS}s`,
    };
  }
  if (raw < 0) {
    return {
      policy: { state: "enabled", thresholdSeconds: DEFAULT_INACTIVITY_WARNING_SECONDS },
      source: "fallback",
      diagnostic: `schaltpult.inactivityWarningSeconds must be >= 0 — got ${raw}; using the default ${DEFAULT_INACTIVITY_WARNING_SECONDS}s`,
    };
  }
  if (!Number.isInteger(raw) || raw > MAX_INACTIVITY_WARNING_SECONDS) {
    return {
      policy: { state: "enabled", thresholdSeconds: DEFAULT_INACTIVITY_WARNING_SECONDS },
      source: "fallback",
      diagnostic: `schaltpult.inactivityWarningSeconds must be an integer between 0 and ${MAX_INACTIVITY_WARNING_SECONDS} — got ${raw}; using the default ${DEFAULT_INACTIVITY_WARNING_SECONDS}s`,
    };
  }
  if (raw === 0) return { policy: { state: "disabled" }, source: "disabled-by-setting" };
  return { policy: { state: "enabled", thresholdSeconds: raw }, source: "configured" };
}

export type TurnHealth =
  | { state: "healthy" }
  | {
      state: "possibly-stalled";
      thresholdSeconds: number;
      /** Eligible (non-excluded) seconds since the last meaningful progress. */
      secondsSinceProgress: number;
    };

export type WatchdogClock = { now(): number }; // monotonic ms
export type WatchdogTimer = {
  schedule(delayMs: number, run: () => void): unknown;
  cancel(handle: unknown): void;
};
export type WatchdogPorts = { clock: WatchdogClock; timer: WatchdogTimer };

export type ProgressKind = "message" | "tool" | "output" | "plan" | "usage" | "announcement";
/** `value` participates in duplicate suppression: an identical (key,value)
 * pair for tool/usage signals is a no-op, never a reset; an announcement
 * signature is remembered for the whole generation. */
export type ProgressSignal = { kind: ProgressKind; key: string; value?: string };

export type WatchdogIdentity = { generation: number; turnToken: number };
export type WatchdogTurnState = { phase: string; pending: number };
/** Generation-scoped descendant fact: it intentionally survives settlement
 * within the generation, so there is no turn token. */
export type DescendantScope = { generation: number };

export type TurnWatchdog = {
  configure(policy: InactivityPolicy): void;
  /** Current turn state (identity-guarded); idle settles and clears. */
  turnState(identity: WatchdogIdentity, turn: WatchdogTurnState): void;
  /** Accepted meaningful progress for the owning turn (identity-guarded). */
  progress(identity: WatchdogIdentity, signal: ProgressSignal): void;
  /** A descendant of the owning generation awaits user input
   * (generation-guarded; survives settlement within the generation).
   * An excluded wait for the armed turn: the clock pauses and the warning
   * clears until `waiting` is false again. */
  descendantWait(scope: DescendantScope, waiting: boolean): void;
  /** The turn settled — clear budget, warning and timers. */
  settle(): void;
  /** The owning generation retired — clear everything. */
  retire(): void;
  health(): TurnHealth;
  /** Every later call is inert. */
  dispose(): void;
};

/** User-input waits are excluded: a running turn and a cancellation with no
 * pending interaction stay eligible; waiting (pending requests) does not. */
function eligible(turn: WatchdogTurnState): boolean {
  if (turn.phase === "running") return true;
  if (turn.phase === "cancelRequested") return turn.pending === 0;
  return false;
}

type Armed = {
  identity: WatchdogIdentity;
  lastProgressClock: number;
  /** undefined while paused (excluded wait) — the clock is stopped. */
  accruingSince: number | undefined;
  accumulatedMs: number;
  lastSignal: Map<string, string>;
  timerHandle: unknown;
};

export function createTurnWatchdog(
  ports: WatchdogPorts,
  onHealthChange: (health: TurnHealth) => void,
): TurnWatchdog {
  let policy: InactivityPolicy = { state: "enabled", thresholdSeconds: DEFAULT_INACTIVITY_WARNING_SECONDS };
  let armed: Armed | undefined;
  let published: "healthy" | "possibly-stalled" = "healthy";
  let publishedDetail: TurnHealth = { state: "healthy" };
  let disposed = false;
  /** Combined cache: the armed turn is eligible AND no descendant waits. */
  let eligibleNow = false;
  /** Last non-idle turn state observed for the armed identity. */
  let lastTurn: WatchdogTurnState | undefined;
  /** Descendant user wait, generation-scoped. Survives settle; cleared by
   * retire()/dispose() so a stale flag can never pause a new generation. */
  let descendantWaiting: { generation: number; awaiting: boolean } | undefined;
  /** Accepted announcement signatures, keyed by host childId. Bounded by
   * announced children, never by frame volume; survives settle/re-arm so a
   * re-asserted identical announcement can never mask a stall. */
  const announcementSignatures = new Map<string, string>();

  const publish = (health: TurnHealth): void => {
    const next = health.state;
    if (next === published && next === "healthy") return;
    const detailChanged = JSON.stringify(health) !== JSON.stringify(publishedDetail);
    publishedDetail = health;
    if (next === published) {
      // A still-stalled turn whose detail changed (e.g. a live
      // threshold change) must reach subscribers — no-change stays suppressed.
      if (detailChanged) onHealthChange(health);
      return;
    }
    published = next;
    onHealthChange(health);
  };

  const cancelTimer = (): void => {
    if (armed !== undefined && armed.timerHandle !== undefined) {
      ports.timer.cancel(armed.timerHandle);
      armed.timerHandle = undefined;
    }
  };

  const elapsedMs = (): number => {
    if (armed === undefined) return 0;
    return armed.accumulatedMs + (armed.accruingSince !== undefined ? ports.clock.now() - armed.accruingSince : 0);
  };

  const evaluate = (): void => {
    if (disposed || armed === undefined) return;
    if (policy.state === "disabled") return;
    if (armed.accruingSince === undefined) return; // paused — nothing accrues
    const thresholdMs = policy.thresholdSeconds * 1000;
    const elapsed = elapsedMs();
    if (elapsed >= thresholdMs) {
      cancelTimer();
      publish({
        state: "possibly-stalled",
        thresholdSeconds: policy.thresholdSeconds,
        secondsSinceProgress: Math.round(elapsed / 100) / 10,
      });
      return;
    }
    publish({ state: "healthy" }); // recompute: below the (new) threshold again
    cancelTimer();
    const watchdog = armed;
    armed.timerHandle = ports.timer.schedule(thresholdMs - elapsed, () => {
      // Epoch guard: only the currently armed turn's callback may evaluate.
      if (disposed || armed !== watchdog) return;
      evaluate();
    });
  };

  const pause = (): void => {
    if (armed === undefined || armed.accruingSince === undefined) return;
    armed.accumulatedMs += ports.clock.now() - armed.accruingSince;
    armed.accruingSince = undefined;
    cancelTimer();
    publish({ state: "healthy" }); // excluded waits clear the visible warning
  };

  /** The ONE combined-eligibility recompute used by turnState,
   * descendantWait and configure. A descendant of the armed generation waiting
   * for the user pauses the shared budget; resume continues the remainder. */
  const applyEligibility = (): void => {
    const descendant =
      armed !== undefined &&
      descendantWaiting !== undefined &&
      descendantWaiting.generation === armed.identity.generation &&
      descendantWaiting.awaiting;
    eligibleNow = armed !== undefined && lastTurn !== undefined && eligible(lastTurn) && !descendant;
    if (eligibleNow) {
      if (armed !== undefined && armed.accruingSince === undefined) armed.accruingSince = ports.clock.now();
      evaluate();
    } else {
      pause();
    }
  };

  return {
    configure(next) {
      const wasDisabled = policy.state === "disabled";
      policy = next;
      if (disposed) return;
      if (next.state === "disabled") {
        cancelTimer();
        publish({ state: "healthy" });
        // A disabled watchdog observes nothing: the clock freezes and the
        // budget restarts on re-enable (fresh window, never retroactive stall).
        if (armed !== undefined) {
          armed.accumulatedMs = 0;
          armed.lastProgressClock = ports.clock.now();
          armed.accruingSince = undefined;
        }
        return;
      }
      if (wasDisabled && armed !== undefined) {
        // Re-enabling starts the inactivity window at this moment.
        const now = ports.clock.now();
        armed.accumulatedMs = 0;
        armed.lastProgressClock = now;
        armed.accruingSince = eligibleNow ? now : undefined;
      }
      if (armed !== undefined && eligibleNow && armed.accruingSince === undefined) {
        armed.accruingSince = ports.clock.now(); // resume the frozen clock
      }
      evaluate(); // threshold change recomputes against eligible elapsed
    },
    turnState(identity, turn) {
      if (disposed) return;
      if (turn.phase === "idle") {
        this.settle();
        return;
      }
      if (armed === undefined || armed.identity.generation !== identity.generation || armed.identity.turnToken !== identity.turnToken) {
        cancelTimer();
        armed = {
          identity,
          lastProgressClock: ports.clock.now(),
          accruingSince: undefined,
          accumulatedMs: 0,
          lastSignal: new Map(),
          timerHandle: undefined,
        };
      }
      lastTurn = turn;
      applyEligibility();
    },
    descendantWait(scope, waiting) {
      if (disposed) return;
      // A foreign generation must not replace the armed generation's fact;
      // storing it before arming is still allowed (arm-while-waiting).
      if (armed !== undefined && armed.identity.generation !== scope.generation) return;
      descendantWaiting = { generation: scope.generation, awaiting: waiting };
      applyEligibility();
    },
    progress(identity, signal) {
      if (disposed || armed === undefined) return;
      if (armed.identity.generation !== identity.generation || armed.identity.turnToken !== identity.turnToken) return;
      const value = signal.value ?? "";
      if (signal.kind === "announcement") {
        if (announcementSignatures.get(signal.key) === value) return;
        announcementSignatures.set(signal.key, value);
      } else {
        const dedupKey = `${signal.kind}:${signal.key}`;
        // Duplicate no-op status/usage frames are not progress.
        if ((signal.kind === "tool" || signal.kind === "usage") && armed.lastSignal.get(dedupKey) === value) return;
        armed.lastSignal.set(dedupKey, value);
      }
      armed.lastProgressClock = ports.clock.now();
      armed.accumulatedMs = 0;
      if (armed.accruingSince !== undefined) armed.accruingSince = ports.clock.now();
      publish({ state: "healthy" }); // fresh progress clears any warning
      evaluate();
    },
    settle() {
      cancelTimer();
      armed = undefined;
      lastTurn = undefined;
      eligibleNow = false; // a stale combined cache never leaks into a re-armed turn
      publish({ state: "healthy" });
    },
    retire() {
      this.settle();
      descendantWaiting = undefined;
      announcementSignatures.clear();
    },
    health() {
      return publishedDetail;
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      cancelTimer();
      armed = undefined;
      descendantWaiting = undefined;
      announcementSignatures.clear();
    },
  };
}
