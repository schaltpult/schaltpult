// 4C/B4: a plan row carries the agent-owned `planId` only for v2. The stored
// field is what `restore()` uses to rebind keyed rows, so the v1 golden (no
// planId) and v2's patch-after-restore behaviour both depend on it.

import assert from "node:assert/strict";
import { createV1TimelineReducer } from "./support/v1Updates.js";
import type { PlanItem, TimelineItem } from "../src/timeline/types.js";
import { normalizeV2Update } from "../src/protocol/v2/normalize.js";

const FIXED_NOW = 1_760_000_000_000;
const entry = (content: string, status = "pending", priority = "high") => ({ content, status, priority });
const make = () => createV1TimelineReducer("plan-identity", { now: () => FIXED_NOW });
const planRows = (items: TimelineItem[]): PlanItem[] =>
  items.filter((item): item is PlanItem => item.type === "plan");
const planWire = (planId: string, entries: unknown[]) => ({
  sessionUpdate: "plan_update",
  plan: { type: "items", planId, entries },
});

/** Apply one v2 wire plan update through the real normalizer. */
function applyV2Plan(reducer: ReturnType<typeof createV1TimelineReducer>, planId: string, entries: unknown[]) {
  const updates = normalizeV2Update(planWire(planId, entries));
  assert.equal(updates.length, 1, "the plan fixture normalizes to one update");
  return reducer.apply(updates[0]);
}

describe("plan row identity (4C/B4)", () => {
  it("stores the agent's plan id on a v2 plan row", () => {
    const r = make();
    assert.ok(applyV2Plan(r, "plan-42", [entry("first")])?.op.kind === "append");
    const row = planRows(r.snapshot())[0]!;
    assert.equal(row.planId, "plan-42");
  });

  it("stores no planId on a v1 plan row", () => {
    const r = make();
    r.apply({ sessionUpdate: "plan", entries: [entry("first")] });
    const row = planRows(r.snapshot())[0]!;
    assert.equal("planId" in row, false);
  });

  it("rebinds a v2 plan row after restore and patches the same item id", () => {
    const r = make();
    const first = applyV2Plan(r, "plan-42", [entry("first")]);
    assert.ok(first?.op.kind === "append");
    const firstId = first.op.item.id;
    r.restore(r.snapshot());
    const patched = applyV2Plan(r, "plan-42", [entry("second", "completed")]);
    assert.ok(patched?.op.kind === "patch", "the restored planId rebinds the update");
    assert.equal(patched.op.id, firstId);
    const rows = planRows(r.snapshot());
    assert.equal(rows.length, 1, "no second plan row");
    assert.deepEqual(rows[0]!.entries.map((planEntry) => planEntry.content), ["second"]);
  });

  it("appends a new v1 plan row after restore", () => {
    const r = make();
    r.apply({ sessionUpdate: "plan", entries: [entry("first")] });
    r.restore(r.snapshot());
    const appended = r.apply({ sessionUpdate: "plan", entries: [entry("second")] });
    assert.ok(appended?.op.kind === "append", "v1 restore resets the synthetic plan identity");
    assert.equal(planRows(r.snapshot()).length, 2);
  });
});
