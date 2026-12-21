// A05: deterministic presentation timing for suites that drive the aggregate
// through the real SDK. The SDK dispatches one frame per event-loop task, so a
// scheduled event-loop flush may land mid-message; this port keeps a queued
// presentation pending until the reducer's own flush (new run, boundary,
// snapshot).
import type { PresentationPorts } from "../../src/timeline/presentationScheduler.js";

export type ManualPresentationPorts = PresentationPorts & {
  /** A scheduled run is queued and has not been flushed or cancelled yet. */
  isPending(): boolean;
};

export function manualPresentationPorts(): ManualPresentationPorts {
  let run: (() => void) | undefined;
  return {
    schedule(scheduled) {
      if (run === undefined) run = scheduled;
    },
    cancel() {
      run = undefined;
    },
    isPending: () => run !== undefined,
  };
}
