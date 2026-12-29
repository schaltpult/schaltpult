// Memoized dispose for test harnesses: a cleanup function may be called from
// both `finally` and an `afterEach`, but it must run exactly once.

/** Wrap `fn` so the first call starts it and every later call shares that
 *  promise (including a rejection). */
export function disposable(fn: () => Promise<void>): () => Promise<void> {
  let pending: Promise<void> | undefined;
  return () => (pending ??= fn());
}
