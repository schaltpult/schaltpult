// Keyed pre-render presentation scheduler for streamed text.
// Authoritative text mutation stays synchronous in the reducer; presentation
// (Markdown computation + patch emission) coalesces per item key. Timing is
// injected — the default port coalesces on the event loop (setImmediate),
// never a production timeout.

export type PresentationPorts = {
  /** Arrange for `run` to execute later; coalescing is the port's job. */
  schedule(run: () => void): void;
  /** Cancel the arranged run (flush/invalidate already drained the queue). */
  cancel(): void;
};

export type PresentationScheduler = {
  /** Mark `key` dirty; `present` runs at most once per flush, in first-dirty order. */
  markDirty(key: string, present: () => void): void;
  isDirty(key: string): boolean;
  hasPending(): boolean;
  pendingKeys(): readonly string[];
  /** Present every dirty key now (cancels the scheduled run). */
  flush(): void;
  /** Drop all queued presentations without running them. */
  invalidate(): void;
};

/** Single-slot event-loop coalescing (setImmediate); no production timeout. */
export function eventLoopPresentationPorts(): PresentationPorts {
  let immediate: NodeJS.Immediate | undefined;
  return {
    schedule(run) {
      if (immediate !== undefined) return;
      immediate = setImmediate(() => {
        immediate = undefined;
        run();
      });
    },
    cancel() {
      if (immediate === undefined) return;
      clearImmediate(immediate);
      immediate = undefined;
    },
  };
}

export function createPresentationScheduler(ports: PresentationPorts): PresentationScheduler {
  const dirty = new Map<string, () => void>(); // insertion order = first-dirty order
  let scheduled = false;
  const flush = (): void => {
    if (dirty.size === 0) {
      ports.cancel();
      return;
    }
    ports.cancel();
    scheduled = false;
    const pending = [...dirty.values()];
    dirty.clear();
    for (const present of pending) present();
  };
  return {
    markDirty(key, present) {
      dirty.set(key, present);
      if (!scheduled) {
        scheduled = true;
        ports.schedule(flush);
      }
    },
    isDirty: (key) => dirty.has(key),
    hasPending: () => dirty.size > 0,
    pendingKeys: () => [...dirty.keys()],
    flush,
    invalidate() {
      dirty.clear();
      ports.cancel();
      scheduled = false;
    },
  };
}
