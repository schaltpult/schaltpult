// Extracted from ./reducerKeyedEntities.test.ts by scripts/extract-r-tests.mjs — R-bucket tests only.
// Review, then: node scripts/test-tiers.mjs archive --bucket R
// V2 (D3): the reducer consumes NormalizedUpdate with keyed entities and
// explicit tri-state patches. v1 row behaviour must not change: anonymous
// chunks keep their run boundaries, and interleaved same-id chunks keep
// producing a new row instead of retargeting the earlier entity.

import assert from "node:assert/strict";
import { createTimelineReducer, type TimelineItem } from "../src/timeline/reducer.js";
import { KEEP, set, type NormalizedPlanEntry, type NormalizedUpdate } from "../src/protocol/normalized.js";

const FIXED_NOW = 1_760_000_000_000;
const make = () => createTimelineReducer("keyed", { now: () => FIXED_NOW });
const text = (value: string) => ({ type: "text", text: value });
const chunk = (role: "user" | "agent" | "thought", value: string, messageId?: string): NormalizedUpdate => ({
  kind: "messageChunk",
  role,
  ...(messageId !== undefined ? { messageId } : {}),
  append: text(value),
});
const agentTexts = (items: TimelineItem[]): string[] =>
  items.filter((item): item is TimelineItem & { type: "agent" } => item.type === "agent").map((item) => item.text);
const planRows = (items: TimelineItem[]) => items.filter((item) => item.type === "plan") as Array<TimelineItem & { type: "plan" }>;

describe("timeline reducer keyed entities (V2)", () => {

  it("keeps plans keyed by planId, each replacing its own entries", () => {
    const entry = (content: string) => ({ content, priority: "high", status: "pending" });
    const plan = (planId: string, entries: NormalizedPlanEntry[]): NormalizedUpdate => ({
      kind: "plan",
      plan: { planId, type: "items", entries: set(entries), markdown: KEEP },
    });
    const r = make();
    const first = r.apply(plan("a", [entry("a1")]));
    assert.ok(first && first.op.kind === "append");
    const firstId = (first.op.item as { id: string }).id;
    const second = r.apply(plan("b", [entry("b1")]));
    assert.ok(second && second.op.kind === "append");
    const secondId = (second.op.item as { id: string }).id;
    const patched = r.apply(plan("a", [entry("a2")]));
    assert.ok(patched && patched.op.kind === "patch");
    assert.equal(patched.op.id, firstId);

    const rows = planRows(r.snapshot());
    assert.deepEqual(rows.map((row) => row.id), [firstId, secondId], "entity position is first-seen order");
    assert.deepEqual(rows.map((row) => row.entries.map((e) => e.content)), [["a2"], ["b1"]], "entries replace per entity");
  });

  it("keys messages by role + messageId and merges an active run", () => {
    const r = make();
    r.apply(chunk("agent", "A", "m1"));
    const merged = r.apply(chunk("agent", "B", "m1"));
    assert.ok(merged && merged.op.kind === "patch");
    // Same opaque id under another role is a different entity.
    r.apply(chunk("user", "U", "m1"));
    const items = r.snapshot();
    assert.deepEqual(agentTexts(items), ["AB"]);
    assert.deepEqual(items.filter((item) => item.type === "user").map((item) => (item as { text: string }).text), ["U"]);
  });
});
