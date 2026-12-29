// Deterministic clocks shared by the renderer and logging suites: one
// injectable monotonic clock with a manual timer queue, and the fixed stamp
// used by levelled-log assertions.

export type ManualClock = {
  now: number;
  setTimer(run: () => void, ms: number): object;
  clearTimer(handle: unknown): void;
  advance(ms: number): void;
  pending(): number;
};

/** Manual clock + timer queue: `advance` runs due callbacks in time order. */
export function createManualClock(startMs = 1_000): ManualClock {
  const entries: { handle: object; run: () => void; at: number }[] = [];
  let seq = 0;
  const clock: ManualClock = {
    now: startMs,
    setTimer(run, ms) {
      const handle = { id: ++seq };
      entries.push({ handle, run, at: clock.now + ms });
      return handle;
    },
    clearTimer(handle) {
      const i = entries.findIndex((entry) => entry.handle === handle);
      if (i >= 0) entries.splice(i, 1);
    },
    advance(ms) {
      clock.now += ms;
      for (;;) {
        const due = entries.filter((entry) => entry.at <= clock.now).sort((a, b) => a.at - b.at)[0];
        if (due === undefined) return;
        entries.splice(entries.indexOf(due), 1);
        due.run();
      }
    },
    pending() {
      return entries.length;
    },
  };
  return clock;
}

/** Fixed timestamp for levelled-log assertions, independent of the wall clock. */
export const FIXED_STAMP = "2026-12-15T10:00:00.000Z";

export function fixedNow(): Date {
  return new Date(FIXED_STAMP);
}

/** Adapt a ManualClock to the host's `wakeAfter(ms, run) => cancel` timer seam. */
export function manualWakeAfter(clock: ManualClock): (ms: number, run: () => void) => () => void {
  return (ms, run) => {
    const handle = clock.setTimer(run, ms);
    return () => clock.clearTimer(handle);
  };
}
