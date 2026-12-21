// Predicate poll shared by the suites that wait on host state. The copies
// differed only in their poll interval, so the interval is a parameter: use
// `waitFor` (10 ms) or build a variant with `createWaitFor(pollMs)`.

export type WaitFor = (predicate: () => boolean, what: string, timeoutMs?: number) => Promise<void>;

/** Polls `predicate` every `pollMs`; rejects once `timeoutMs` (default 3000) has passed. */
export function createWaitFor(pollMs: number): WaitFor {
  return async (predicate, what, timeoutMs = 3000) => {
    const started = Date.now();
    while (!predicate()) {
      if (Date.now() - started > timeoutMs) throw new Error(`timeout waiting for ${what}`);
      await new Promise((resolve) => setTimeout(resolve, pollMs));
    }
  };
}

export const waitFor: WaitFor = createWaitFor(10);
