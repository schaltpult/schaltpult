// Test-side work queue for handler fixtures: mirrors production `runSafely` by
// retaining the promise, so `flush()` awaits every queued job and a rejected
// job surfaces in the test instead of being dropped.

export type WorkQueue = {
  /** Pass as a handler ctx's `runSafely`. */
  runSafely(label: string, work: Promise<unknown>): void;
  /** Await every job queued so far (including jobs they enqueue); rethrows a failure. */
  flush(): Promise<void>;
};

export function createWorkQueue(): WorkQueue {
  const pending: Promise<unknown>[] = [];
  return {
    runSafely: (_label, work) => { pending.push(work); },
    flush: async () => {
      while (pending.length > 0) {
        const batch = pending.splice(0);
        const results = await Promise.allSettled(batch);
        const failed = results.find((result): result is PromiseRejectedResult => result.status === "rejected");
        if (failed !== undefined) throw failed.reason;
      }
    },
  };
}
