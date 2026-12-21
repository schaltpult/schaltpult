// 4C/B1-B3: plan entry vocabulary and known flags are resolved in the
// version normalisers without moving entries. This test drives the real
// reducer through the real normalisers and pins the resulting views (values
// AND key order) and the exact log lines, including the cap/skip interplay.

import assert from "node:assert/strict";
import { createTimelineReducer } from "../src/timeline/reducer.js";
import type { PlanEntryView, PlanItem, TimelineItem } from "../src/timeline/types.js";
import { normalizeV2Update } from "../src/protocol/v2/normalize.js";
import type { Log } from "../src/util/log.js";
const collectLog = (sink: (line: string) => void): Log => ({ error: sink, warn: sink, info: sink, debug: sink });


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
  const reducer = createTimelineReducer("plan-vocab", { now: () => FIXED_NOW, log: collectLog((line) => logs.push(line)) });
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

/** v2 wire plan payload through the real `normalizeV2Update`, then the reducer. */
function applyV2(entries: unknown): Outcome {
  const { reducer, logs } = make();
  const updates = normalizeV2Update({
    sessionUpdate: "plan_update",
    plan: { type: "items", planId: "plan-1", entries },
  });
  assert.equal(updates.length, 1, "the plan fixture normalizes to one update");
  const env = reducer.apply(updates[0]);
  return outcome(reducer, logs, env?.op.kind);
}

/** Values and key order both pinned. */
function expectEntries(result: Outcome, expected: Entry[]): void {
  assert.deepEqual(result.entries, expected);
  assert.equal(JSON.stringify(result.entries), JSON.stringify(expected), "entry key order");
}

const entry = (content: string, status = "pending", priority = "high") => ({ content, status, priority });

describe("plan entry vocabulary (4C/B1-B3)", () => {
  it("keeps the known v1 vocabulary in place", () => {
    const result = applyV1([
      entry("one", "pending", "high"),
      entry("two", "in_progress", "medium"),
      entry("three", "completed", "low"),
    ]);
    assert.equal(result.op, "append");
    expectEntries(result, [
      view("one", "pending", "high"),
      view("two", "in_progress", "medium"),
      view("three", "completed", "low"),
    ]);
    assert.deepEqual(result.logs, []);
  });

  it("skips a v1 cancelled status (closed vocabulary) and keeps scanning", () => {
    const result = applyV1([
      entry("cancelled", "cancelled", "high"),
      entry("kept", "pending", "high"),
    ]);
    expectEntries(result, [view("kept", "pending", "high")]);
    assert.deepEqual(result.logs, ["[timeline] plan entries skipped: 1"]);
  });

  it("skips v1 statuses and priorities outside the closed sets", () => {
    const result = applyV1([
      entry("bad status", "blocked", "high"),
      entry("bad priority", "pending", "urgent"),
      entry("kept", "completed", "medium"),
    ]);
    expectEntries(result, [view("kept", "completed", "medium")]);
    assert.deepEqual(result.logs, ["[timeline] plan entries skipped: 2"]);
  });

  it("keeps known v2 vocabulary with both flags true", () => {
    const result = applyV2([entry("one", "pending", "high"), entry("two", "in_progress", "medium")]);
    expectEntries(result, [
      view("one", "pending", "high", { statusKnown: true, priorityKnown: true }),
      view("two", "in_progress", "medium", { statusKnown: true, priorityKnown: true }),
    ]);
    assert.deepEqual(result.logs, []);
  });

  it("keeps a v2 cancelled status with statusKnown true", () => {
    const result = applyV2([entry("stopped", "cancelled", "low")]);
    expectEntries(result, [view("stopped", "cancelled", "low", { statusKnown: true, priorityKnown: true })]);
    assert.deepEqual(result.logs, []);
  });

  it("keeps an unknown v2 status with statusKnown false", () => {
    const result = applyV2([entry("odd", "_com.example/queued", "high")]);
    expectEntries(result, [view("odd", "_com.example/queued", "high", { statusKnown: false, priorityKnown: true })]);
    assert.deepEqual(result.logs, []);
  });

  it("keeps an unknown v2 priority with priorityKnown false", () => {
    const result = applyV2([entry("odd", "pending", "_custom/urgent")]);
    expectEntries(result, [view("odd", "pending", "_custom/urgent", { statusKnown: true, priorityKnown: false })]);
    assert.deepEqual(result.logs, []);
  });

  it("skips v2 empty-string status and priority", () => {
    const result = applyV2([
      entry("bad status", "", "high"),
      entry("bad priority", "pending", ""),
      entry("kept", "completed", "low"),
    ]);
    expectEntries(result, [view("kept", "completed", "low", { statusKnown: true, priorityKnown: true })]);
    assert.deepEqual(result.logs, ["[timeline] plan entries skipped: 2"]);
  });

  it("skips non-object entries and missing or empty content at their position", () => {
    const entries = [
      null,
      "nope",
      42,
      [],
      { content: "", status: "pending", priority: "high" },
      { status: "pending", priority: "high" },
      entry("kept", "pending", "high"),
    ];
    const v1 = applyV1(entries);
    expectEntries(v1, [view("kept", "pending", "high")]);
    assert.deepEqual(v1.logs, ["[timeline] plan entries skipped: 6"]);

    const v2 = applyV2(entries);
    expectEntries(v2, [view("kept", "pending", "high", { statusKnown: true, priorityKnown: true })]);
    assert.deepEqual(v2.logs, ["[timeline] plan entries skipped: 6"]);
  });

  it("drops hostile v1 extra keys and never emits the known flags", () => {
    const result = applyV1([
      {
        content: "hostile",
        status: "pending",
        priority: "high",
        statusKnown: true,
        priorityKnown: true,
        evil: { nested: true },
      },
    ]);
    expectEntries(result, [view("hostile", "pending", "high")]);
    assert.deepEqual(result.logs, []);
  });

  it("derives v2 flags regardless of hostile values and drops extra keys", () => {
    const result = applyV2([
      {
        content: "hostile status",
        status: "_com.example/queued",
        priority: "high",
        statusKnown: true,
        priorityKnown: false,
        evil: "x",
      },
      {
        content: "hostile priority",
        status: "completed",
        priority: "_custom/urgent",
        statusKnown: false,
        priorityKnown: true,
      },
    ]);
    expectEntries(result, [
      view("hostile status", "_com.example/queued", "high", { statusKnown: false, priorityKnown: true }),
      view("hostile priority", "completed", "_custom/urgent", { statusKnown: true, priorityKnown: false }),
    ]);
    assert.deepEqual(result.logs, []);
  });

  it("truncates 150 valid entries at 100 with exactly one truncation line", () => {
    const many = Array.from({ length: 150 }, (_, index) => entry(`step ${index}`));
    for (const [name, apply] of [["v1", applyV1], ["v2", applyV2]] as const) {
      const result = apply(many);
      assert.equal(result.entries.length, 100, name);
      assert.equal(result.entries[99]!.content, "step 99", name);
      assert.deepEqual(result.logs, ["[timeline] plan entries truncated to 100"], name);
    }
  });

  it("counts skips only before the cap break, after the truncation line", () => {
    const entries = [
      null,
      { content: "", status: "pending", priority: "high" },
      { status: "pending", priority: "high" },
      ...Array.from({ length: 100 }, (_, index) => entry(`step ${index}`)),
      ...Array.from({ length: 5 }, () => null),
    ];
    for (const [name, apply] of [["v1", applyV1], ["v2", applyV2]] as const) {
      const result = apply(entries);
      assert.equal(result.entries.length, 100, name);
      assert.deepEqual(result.logs, [
        "[timeline] plan entries truncated to 100",
        "[timeline] plan entries skipped: 3",
      ], name);
    }
  });

  it("keeps an empty list as a valid plan", () => {
    for (const [name, apply] of [["v1", applyV1], ["v2", applyV2]] as const) {
      const result = apply([]);
      assert.equal(result.op, "append", name);
      expectEntries(result, []);
      assert.deepEqual(result.logs, [], name);
    }
  });
});
