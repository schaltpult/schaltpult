// 32-01: shared deterministic watchdog ports — one fake monotonic clock and
// one manual timer for every suite that drives `createTurnWatchdog`.
import type { WatchdogPorts } from "../../src/host/turnWatchdog.js";

export type ManualTimer = WatchdogPorts & {
  /** Force-run every captured callback (old epochs must be inert). */
  fire(): void;
  advance(ms: number): void;
  readonly scheduled: number[];
};

export function manualPorts(startMs = 0): ManualTimer {
  let now = startMs;
  const entries: { handle: object; run: () => void; at: number }[] = [];
  let seq = 0;
  return {
    clock: { now: () => now },
    timer: {
      schedule: (delayMs, run) => {
        const handle = { id: ++seq };
        entries.push({ handle, run, at: now + delayMs });
        return handle;
      },
      cancel: (handle) => {
        const i = entries.findIndex((e) => e.handle === handle);
        if (i >= 0) entries.splice(i, 1);
      },
    },
    advance(ms: number) {
      now += ms;
      for (;;) {
        const due = entries.filter((e) => e.at <= now).sort((a, b) => a.at - b.at)[0];
        if (!due) break;
        entries.splice(entries.indexOf(due), 1);
        due.run();
      }
    },
    fire() {
      for (const e of [...entries]) {
        entries.splice(entries.indexOf(e), 1);
        e.run();
      }
    },
    get scheduled() {
      return entries.map((e) => e.at - now);
    },
  } as ManualTimer;
}

/** One event-loop turn — lets in-flight ACP frames reach the aggregate. */
export const settleTick = (): Promise<void> => new Promise((r) => setImmediate(r));
