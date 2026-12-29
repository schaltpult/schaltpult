// Sample statistics and latency budgets for the workload suites (mocha and
// Playwright alike), so this file imports nothing.

/** The literal latency budgets. Never raised to make a run pass. */
export const LOAD_MORE_P95_BUDGET_MS = 500;
export const FOCUS_P95_BUDGET_MS = 500;
export const EXPAND_CEILING_MS = 5000;

/** The at-most budget comparison: a value exactly equal to the budget passes. */
export function withinBudget(valueMs: number, budgetMs: number): boolean {
  return valueMs <= budgetMs;
}

export type Summary = { n: number; p50Ms: number; p95Ms: number; maxMs: number };

/** Nearest-rank percentile over recorded millisecond samples. */
export function percentile(samples: readonly number[], fraction: number): number {
  const sorted = [...samples].sort((a, b) => a - b);
  const rank = Math.max(1, Math.ceil(fraction * sorted.length));
  return sorted[Math.min(rank, sorted.length) - 1]!;
}

export function summarize(samples: readonly number[]): Summary {
  return {
    n: samples.length,
    p50Ms: Math.round(percentile(samples, 0.5)),
    p95Ms: Math.round(percentile(samples, 0.95)),
    maxMs: Math.round(Math.max(...samples)),
  };
}
