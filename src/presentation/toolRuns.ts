// Runs of finished tool calls: which rows fold into one summary row, and what
// that row says. Every client asks here; how the row folds is the client's own.

import { diffTotals } from "./diffView.js";

/** Only a call that ended well folds; a failure stays in sight. */
export function isSuccessStatus(status: string): boolean {
  return status === "done" || status === "completed";
}

export type ToolRun<T> = {
  /** Where the first member is in the list that was given. */
  readonly start: number;
  /** At least two. */
  readonly members: readonly T[];
};

/** `rows` in transcript order; undefined is anything that ends a run. */
export function toolRuns<T>(rows: readonly (T | undefined)[]): readonly ToolRun<T>[] {
  const runs: ToolRun<T>[] = [];
  let members: T[] = [];
  const end = (at: number): void => {
    if (members.length >= 2) runs.push({ start: at - members.length, members });
    members = [];
  };
  rows.forEach((row, at) => { if (row === undefined) end(at); else members.push(row); });
  end(rows.length);
  return runs;
}

export type ToolRunFacts = {
  /** "3 tool calls" */
  readonly count: string;
  /** Absent when no line changed. */
  readonly lines?: { readonly added: number; readonly removed: number };
  /** Such as "2 reads", as the agent names them; empty when they are too many to help. */
  readonly kinds: readonly string[];
};

export function toolRunFacts(items: readonly object[]): ToolRunFacts {
  let added = 0;
  let removed = 0;
  for (const item of items) {
    const totals = diffTotals(item);
    added += totals.added;
    removed += totals.removed;
  }
  return {
    count: `${items.length} tool call${items.length === 1 ? "" : "s"}`,
    ...(added > 0 || removed > 0 ? { lines: { added, removed } } : {}),
    kinds: kindBreakdown(items),
  };
}

function kindBreakdown(items: readonly object[]): readonly string[] {
  const counts = new Map<string, number>();
  for (const item of items) {
    const { kind } = item as { readonly kind?: unknown };
    const raw = typeof kind === "string" ? kind.trim() : "";
    if (raw === "") continue;
    counts.set(raw, (counts.get(raw) ?? 0) + 1);
  }
  if (counts.size > 3) return [];
  const parts = [...counts].map(([kind, count]) => `${count} ${kindWord(kind, count)}`);
  return parts.join(" · ").length <= 40 ? parts : [];
}

function kindWord(kind: string, count: number): string {
  if (count === 1) return kind;
  if (/(?:s|x|z|ch|sh)$/i.test(kind)) return `${kind}es`;
  if (/[^aeiou]y$/i.test(kind)) return `${kind.slice(0, -1)}ies`;
  return `${kind}s`;
}
