// Deterministic browser timer globals for the webapp harness: setTimeout,
// clearTimeout, setInterval and clearInterval over one manual clock, so the
// reconnect backoff and other debounced work advance without wall-clock waits.

export type ManualTimers = {
  setTimeout(run: () => void, ms?: number): number;
  clearTimeout(handle: unknown): void;
  setInterval(run: () => void, ms?: number): number;
  clearInterval(handle: unknown): void;
  /** Run every timer due within `ms`, in time order; repeats fire as due. */
  advance(ms: number): void;
  /** Current virtual time in ms. */
  now(): number;
  pending(): number;
  readonly scheduled: number[];
};

export function createManualTimers(startMs = 0): ManualTimers {
  let current = startMs;
  let seq = 0;
  const entries: Array<{ id: number; run: () => void; at: number; every?: number }> = [];
  const remove = (id: number): boolean => {
    const index = entries.findIndex(entry => entry.id === id);
    if (index < 0) return false;
    entries.splice(index, 1);
    return true;
  };
  const timers: ManualTimers = {
    setTimeout(run, ms = 0) {
      const id = ++seq;
      entries.push({ id, run, at: current + Math.max(0, ms) });
      return id;
    },
    clearTimeout(handle) {
      if (typeof handle === "number") remove(handle);
    },
    setInterval(run, ms = 0) {
      const id = ++seq;
      entries.push({ id, run, at: current + Math.max(0, ms), every: Math.max(1, ms) });
      return id;
    },
    clearInterval(handle) {
      if (typeof handle === "number") remove(handle);
    },
    advance(ms) {
      const target = current + ms;
      for (;;) {
        const due = entries.filter(entry => entry.at <= target).sort((a, b) => a.at - b.at || a.id - b.id)[0];
        if (due === undefined) break;
        current = due.at;
        if (due.every === undefined) remove(due.id);
        else due.at += due.every;
        due.run();
      }
      current = target;
    },
    now: () => current,
    pending: () => entries.length,
    get scheduled() {
      return entries.map(entry => entry.at - current);
    },
  };
  return timers;
}
