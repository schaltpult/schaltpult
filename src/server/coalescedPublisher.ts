// 8C: one revisioned snapshot publisher with an injected coalescing
// primitive. No I/O: build/send are supplied by the connection.
//
// The two current publishers differ on purpose and must keep differing:
//   - roots: `schedule` coalesces every request in one tick into one flush;
//     `publish` flushes immediately and consumes the queued flush; the
//     presentation's `snapshot()` returns undefined for an equal projection,
//     so `serialize` is omitted and `build` owns the dedupe.
//   - agents: no `schedule` (every trigger publishes immediately); `serialize`
//     dedupes against the last SENT snapshot unless `force` is set.
// Both stamp a connection-monotonic revision (1-based) only when a frame is
// actually sent.

export type CoalescedPublisherOptions<Snapshot> = {
  /** The next snapshot; undefined = nothing to send for this flush. */
  build(): Snapshot | undefined;
  /** Emit one snapshot with its connection-monotonic revision. */
  send(snapshot: Snapshot, revision: number): void;
  /** Serialized duplicate key of the last sent snapshot. Omitted = `build`
   * decides (the roots presentation already dedupes equal snapshots). */
  serialize?(snapshot: Snapshot): string;
  /** The coalescing primitive. Omitted = an immediate publisher. */
  schedule?(flush: () => void): void;
};

export type CoalescedPublisher = {
  /** Flush now; a queued coalesced flush is consumed. `force` skips the
   * serialized dedupe (an answer that must never be deduped away). */
  publish(options?: { readonly force?: boolean }): void;
  /** Cancel queued work and refuse every later publish (a detached connection). */
  dispose(): void;
};

export type ScheduledCoalescedPublisher = CoalescedPublisher & {
  /** Queue one flush; repeated requests before the flush coalesce. */
  schedule(): void;
};

export function createCoalescedPublisher<Snapshot>(
  options: CoalescedPublisherOptions<Snapshot> & { schedule(flush: () => void): void },
): ScheduledCoalescedPublisher;
export function createCoalescedPublisher<Snapshot>(
  options: CoalescedPublisherOptions<Snapshot>,
): CoalescedPublisher;
export function createCoalescedPublisher<Snapshot>(
  options: CoalescedPublisherOptions<Snapshot> & { schedule?(flush: () => void): void },
): ScheduledCoalescedPublisher {
  const scheduleFlush = options.schedule;
  let revision = 0;
  let lastSerialized: string | undefined;
  let scheduled = false;
  let disposed = false;

  const emit = (force: boolean): void => {
    if (disposed) return;
    const snapshot = options.build();
    if (snapshot === undefined) return;
    if (options.serialize !== undefined) {
      const json = options.serialize(snapshot);
      if (!force && lastSerialized !== undefined && json === lastSerialized) return;
      lastSerialized = json;
    }
    revision += 1;
    options.send(snapshot, revision);
  };

  const flush = (): void => {
    if (!scheduled) return;
    scheduled = false;
    emit(false);
  };

  const publish = (publishOptions?: { readonly force?: boolean }): void => {
    if (disposed) return;
    // The immediate flush consumes a queued one; its microtask is a no-op.
    scheduled = false;
    emit(publishOptions?.force === true);
  };

  const schedule = (): void => {
    if (disposed || scheduled || scheduleFlush === undefined) return;
    scheduled = true;
    scheduleFlush(flush);
  };

  return {
    publish,
    schedule,
    dispose(): void {
      disposed = true;
      scheduled = false;
    },
  };
}
