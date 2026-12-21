// Sample statistics for the workload suites (mocha and Playwright alike), so
// this file imports nothing.

/** Nearest-rank percentile over recorded millisecond samples. */
export function percentile(samples: readonly number[], fraction: number): number {
  const sorted = [...samples].sort((a, b) => a - b);
  const rank = Math.max(1, Math.ceil(fraction * sorted.length));
  return sorted[Math.min(rank, sorted.length) - 1]!;
}
