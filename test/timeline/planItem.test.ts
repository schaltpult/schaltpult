// 25-02 (FIX-01): a user turn owns at most one plan item. The first plan
// update appends it; later updates patch the same id with a freshly allocated,
// complete entry list. Turn identity resets at echoUser, the echo claim, a
// fresh replayed user chunk and restore().

import assert from "node:assert/strict";
import { createTimelineReducer } from "../../src/timeline/reducer.js";
import type { TimelineItem } from "../../src/timeline/types.js";
import { formatCreatedAt } from "../../src/timeline/createdAt.js";
import { createRecordingLog, type RecordingLog } from "../support/recordingLog.js";

const FIXED_NOW = 1_760_000_000_000;
const FIXED_LABEL = formatCreatedAt(FIXED_NOW);

type PlanEntryView = {
  content: string;
  status: string;
  priority: string;
  glyph: string;
  statusLabel: string;
  priorityLabel: string;
};
type PlanRow = TimelineItem & { type: "plan"; entries: PlanEntryView[]; emptyLabel: string };

const text = (t: string) => ({ type: "text", text: t });
const planUpdate = (entries: unknown) => ({ sessionUpdate: "plan", entries });
const entry = (content: string, status = "pending", priority = "high") => ({ content, status, priority });
const make = (recorded: RecordingLog = createRecordingLog()) =>
  createTimelineReducer("c", { now: () => FIXED_NOW, log: recorded.log });
const planRows = (items: TimelineItem[]): PlanRow[] =>
  items.filter((item): item is PlanRow => item.type === "plan");

const view = (content: string, status: string, priority: string): PlanEntryView => ({
  content,
  status,
  priority,
  glyph: status === "completed" ? "✓" : status === "in_progress" ? "◐" : "○",
  statusLabel: status === "completed" ? "completed" : status === "in_progress" ? "in progress" : "pending",
  priorityLabel: `Priority: ${priority}`,
});

describe("25-02 plan item: one per turn, complete replacement (FIX-01)", () => {
  it("appends on the first plan update and patches the same id with the complete replaced list", () => {
    const r = make();
    const first = r.apply(planUpdate([entry("one", "pending", "high")]));
    assert.ok(first?.op.kind === "append");
    assert.equal(first.op.item.type, "plan");
    const firstItem = first.op.item as PlanRow;
    assert.deepEqual(firstItem.entries, [view("one", "pending", "high")]);
    const firstEntries = firstItem.entries;
    assert.equal(firstItem.emptyLabel, "No plan items");
    assert.equal(firstItem.createdAt, FIXED_NOW);
    assert.equal(firstItem.createdAtLabel, FIXED_LABEL);

    const second = r.apply(planUpdate([entry("two", "completed", "low"), entry("three", "in_progress", "medium")]));
    assert.ok(second?.op.kind === "patch");
    assert.equal(second.op.id, firstItem.id, "same plan item id");
    const patched = second.op.patch as Partial<PlanRow>;
    assert.deepEqual(patched.entries, [view("two", "completed", "low"), view("three", "in_progress", "medium")]);
    assert.notEqual(patched.entries, firstEntries, "a fresh entries array is allocated");

    const rows = planRows(r.snapshot());
    assert.equal(rows.length, 1, "exactly one plan row");
    assert.equal(rows[0]!.id, firstItem.id);
    assert.equal(rows[0]!.createdAt, FIXED_NOW, "first accept stamp survives the patch");
    assert.deepEqual(rows[0]!.entries.map((e) => e.content), ["two", "three"]);
  });

  it("entries: [] replaces the list; no [plan] placeholder is ever appended", () => {
    const r = make();
    r.apply(planUpdate([entry("step")]));
    const env = r.apply(planUpdate([]));
    assert.ok(env?.op.kind === "patch");
    const rows = planRows(r.snapshot());
    assert.equal(rows.length, 1);
    assert.deepEqual(rows[0]!.entries, []);
    assert.equal(rows[0]!.emptyLabel, "No plan items");
    const placeholderLabels = r.snapshot()
      .filter((item) => item.type === "placeholder")
      .map((item) => (item as { label: string }).label);
    assert.ok(!placeholderLabels.includes("[plan]"), "no legacy placeholder");
  });

  it("a non-array entries payload returns null without touching the plan row", () => {
    const r = make();
    const first = r.apply(planUpdate([entry("step")]));
    assert.ok(first?.op.kind === "append");
    assert.equal(r.apply(planUpdate("not-an-array")), null);
    assert.equal(r.apply(planUpdate(undefined)), null);
    assert.equal(planRows(r.snapshot()).length, 1);
  });

  it("skips malformed entries with a log line without dropping the update", () => {
    const recorded = createRecordingLog();
    const r = make(recorded);
    const env = r.apply(planUpdate([
      null,
      "nope",
      { content: "", status: "pending", priority: "high" },
      { content: "bad status", status: "blocked", priority: "high" },
      { content: "bad priority", status: "pending", priority: "urgent" },
      entry("kept", "in_progress", "medium"),
    ]));
    assert.ok(env?.op.kind === "append");
    const rows = planRows(r.snapshot());
    assert.equal(rows.length, 1);
    assert.deepEqual(rows[0]!.entries, [view("kept", "in_progress", "medium")]);
    const summaries = recorded.entries.filter((entry) => entry.line.includes("plan entries skipped"));
    assert.equal(summaries.length, 1, "one bounded summary line per update");
    assert.equal(summaries[0]!.level, "warn");
    assert.ok(summaries[0]!.line.includes("plan entries skipped: 5"), "the summary counts every skipped entry");
  });

  it("caps rendered entries at 100 with a single truncation log line", () => {
    const recorded = createRecordingLog();
    const r = make(recorded);
    const many = Array.from({ length: 150 }, (_, i) => entry(`step ${i}`));
    const env = r.apply(planUpdate(many));
    assert.ok(env?.op.kind === "append");
    const rows = planRows(r.snapshot());
    assert.equal(rows[0]!.entries.length, 100);
    const truncated = recorded.entries.filter((entry) => entry.line.includes("truncated"));
    assert.equal(truncated.length, 1);
    assert.equal(truncated[0]!.level, "warn");
  });

  it("starts a new plan item after echoUser (live turn boundary)", () => {
    const r = make();
    r.apply(planUpdate([entry("first")]));
    r.echoUser("next prompt");
    r.apply(planUpdate([entry("second")]));
    const rows = planRows(r.snapshot());
    assert.equal(rows.length, 2);
    assert.deepEqual(rows.map((row) => row.entries[0]!.content), ["first", "second"]);
  });

  it("starts a new plan item after restore()", () => {
    const r = make();
    r.apply(planUpdate([entry("first")]));
    const snap = r.snapshot();
    r.restore(snap);
    r.apply(planUpdate([entry("second")]));
    const rows = planRows(r.snapshot());
    assert.equal(rows.length, 2, "restore clears the plan pointer");
    assert.equal(rows[0]!.entries[0]!.content, "first");
    assert.equal(rows[1]!.entries[0]!.content, "second");
  });

  it("a continuation of the same explicit user message keeps one plan row across a plan boundary", () => {
    const r = make();
    r.apply({ sessionUpdate: "user_message_chunk", messageId: "u1", content: text("hello") });
    r.apply(planUpdate([entry("one")]));
    r.apply({ sessionUpdate: "user_message_chunk", messageId: "u1", content: text(" world") });
    const patched = r.apply(planUpdate([entry("two")]));

    const rows = planRows(r.snapshot());
    assert.equal(rows.length, 1, "one plan row for one user turn");
    assert.ok(patched?.op.kind === "patch", "the second plan update patches, never appends");
    assert.deepEqual(rows[0]!.entries.map((e) => e.content), ["two"]);
  });
});
