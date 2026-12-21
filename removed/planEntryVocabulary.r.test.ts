// Extracted from ./planEntryVocabulary.test.ts by scripts/extract-r-tests.mjs — R-bucket tests only.
// Review, then: node scripts/test-tiers.mjs archive --bucket R
// 4C/B1-B3: plan entry vocabulary and known flags are resolved in the
// version normalisers without moving entries. This test drives the real
// reducer through the real normalisers and pins the resulting views (values
// AND key order) and the exact log lines, including the cap/skip interplay.

import assert from "node:assert/strict";
import { createTimelineReducer, type PlanEntryView, type PlanItem, type TimelineItem } from "../src/timeline/reducer.js";

const FIXED_NOW = 1_760_000_000_000;
const planRows = (items: TimelineItem[]): PlanItem[] =>
  items.filter((item): item is PlanItem => item.type === "plan");

type KnownFlags = { statusKnown: boolean; priorityKnown: boolean };
type Entry = PlanEntryView;
type Outcome = { op: string | undefined; entries: Entry[]; logs: string[] };

const GLYPHS: Record<string, string> = {
  completed: "✓",
  in_progress: "◐",
  pending: "○",
  cancelled: "⊘",
};
const LABELS: Record<string, string> = {
  completed: "completed",
  in_progress: "in progress",
  pending: "pending",
  cancelled: "cancelled",
};

/** Expected view in the reducer's exact key order. */
function view(content: string, status: string, priority: string, known?: KnownFlags): Entry {
  return {
    content,
    status,
    priority,
    glyph: GLYPHS[status] ?? "○",
    statusLabel: LABELS[status] ?? status,
    priorityLabel: `Priority: ${priority}`,
    ...(known !== undefined ? { statusKnown: known.statusKnown, priorityKnown: known.priorityKnown } : {}),
  };
}

function make(): { reducer: ReturnType<typeof createTimelineReducer>; logs: string[] } {
  const logs: string[] = [];
  const reducer = createTimelineReducer("plan-vocab", { now: () => FIXED_NOW, log: (line) => logs.push(line) });
  return { reducer, logs };
}

function outcome(reducer: ReturnType<typeof createTimelineReducer>, logs: string[], op: string | undefined): Outcome {
  return { op, entries: planRows(reducer.snapshot())[0]?.entries ?? [], logs };
}

/** Raw v1 wire plan payload through `reducer.apply` (the normaliser runs inside). */
function applyV1(entries: unknown): Outcome {
  const { reducer, logs } = make();
  const env = reducer.apply({ sessionUpdate: "plan", entries });
  return outcome(reducer, logs, env?.op.kind);
}

/** Values and key order both pinned. */
function expectEntries(result: Outcome, expected: Entry[]): void {
  assert.deepEqual(result.entries, expected);
  assert.equal(JSON.stringify(result.entries), JSON.stringify(expected), "entry key order");
}

const entry = (content: string, status = "pending", priority = "high") => ({ content, status, priority });

describe("plan entry vocabulary (4C/B1-B3)", () => {

  it("skips a v1 empty-string status", () => {
    const result = applyV1([entry("empty", "", "high"), entry("kept", "in_progress", "low")]);
    expectEntries(result, [view("kept", "in_progress", "low")]);
    assert.deepEqual(result.logs, ["[timeline] plan entries skipped: 1"]);
  });
});
