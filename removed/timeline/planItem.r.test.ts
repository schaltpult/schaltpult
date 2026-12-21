// Extracted from ./planItem.test.ts by scripts/extract-r-tests.mjs — R-bucket tests only.
// Review, then: node scripts/test-tiers.mjs archive --bucket R
// 25-02 (FIX-01): a user turn owns at most one plan item. The first plan
// update appends it; later updates patch the same id with a freshly allocated,
// complete entry list. Turn identity resets at echoUser, the echo claim, a
// fresh replayed user chunk and restore().

import assert from "node:assert/strict";
import { createTimelineReducer, type TimelineItem } from "../../src/timeline/reducer.js";
import { formatCreatedAt } from "../../src/timeline/createdAt.js";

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
const make = (logs: string[] = []) =>
  createTimelineReducer("c", { now: () => FIXED_NOW, log: (line) => logs.push(line) });
const planRows = (items: TimelineItem[]): PlanRow[] =>
  items.filter((item): item is PlanRow => item.type === "plan");

describe("25-02 plan item: one per turn, complete replacement (FIX-01)", () => {

  it("starts a new plan item after the echo claim", () => {
    const r = make();
    r.apply(planUpdate([entry("first")]));
    r.echoUser("prompt");
    r.apply({ sessionUpdate: "user_message_chunk", messageId: "u1", content: text("prompt") });
    r.apply(planUpdate([entry("second")]));
    assert.equal(planRows(r.snapshot()).length, 2);
  });

  it("starts a new plan item after a fresh replayed user chunk", () => {
    const r = make();
    r.apply(planUpdate([entry("first")]));
    r.apply({ sessionUpdate: "user_message_chunk", messageId: "u2", content: text("replayed") });
    r.apply(planUpdate([entry("second")]));
    assert.equal(planRows(r.snapshot()).length, 2);
  });

  it("a plan update after restore() appends a second row (restore resets turn identity)", () => {
    const r = make();
    r.apply(planUpdate([entry("first")]));
    const snap = r.snapshot();
    r.restore(snap);
    const env = r.apply(planUpdate([entry("second")]));
    assert.ok(env?.op.kind === "append");
  });
});
