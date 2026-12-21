// 4C Step 0: one logical session, driven once through the raw v1 wire and
// once through `normalizeV2Update` + the normalized seam, must yield the same
// timeline on every field that is not deliberately version-only.
//
// Deliberately EXCLUDED from the comparison: row ids (allocation is
// internal), `messageId` (v2 rows only), `planId` (v2 rows only; v1 keys are
// synthetic per-turn ids), `terminalRefs` / `terminals` / `canCancel` (v2
// terminal model), and `statusKnown` / `priorityKnown` (v2 open enums).
// `test/reducerPlanIdentity.test.ts` pins planId; the per-version suites pin
// the rest.

import assert from "node:assert/strict";
import { createTimelineReducer } from "../src/timeline/reducer.js";
import type { AgentItem, PlanItem, ThoughtItem, TimelineItem, ToolItem } from "../src/timeline/types.js";
import { normalizeV2Update } from "../src/protocol/v2/normalize.js";

const FIXED_NOW = 1_760_000_000_000;
const text = (value: string) => ({ type: "text", text: value });
const entry = (content: string, status: string, priority: string) => ({ content, status, priority });

/** Raw v1 `session/update` payloads, applied through `reducer.apply`. */
const V1_STREAM: unknown[] = [
  { sessionUpdate: "agent_message_chunk", messageId: "m1", content: text("The answer") },
  { sessionUpdate: "agent_message_chunk", messageId: "m1", content: text(" is 42.") },
  { sessionUpdate: "agent_thought_chunk", content: text("Considering...") },
  { sessionUpdate: "tool_call", toolCallId: "t1", title: "Search", kind: "search", status: "pending" },
  {
    sessionUpdate: "tool_call_update",
    toolCallId: "t1",
    status: "completed",
    content: [{ type: "content", content: text("found") }],
  },
  {
    sessionUpdate: "plan",
    entries: [entry("step one", "in_progress", "high"), entry("step two", "completed", "low")],
  },
];

/** The same session on the v2 wire; each payload is normalized before apply. */
const V2_WIRE_STREAM: unknown[] = [
  { sessionUpdate: "agent_message_chunk", messageId: "m1", content: text("The answer") },
  { sessionUpdate: "agent_message_chunk", messageId: "m1", content: text(" is 42.") },
  { sessionUpdate: "agent_thought_chunk", messageId: "th-1", content: text("Considering...") },
  { sessionUpdate: "tool_call_update", toolCallId: "t1", title: "Search", kind: "search", status: "pending" },
  {
    sessionUpdate: "tool_call_update",
    toolCallId: "t1",
    status: "completed",
    content: [{ type: "content", content: text("found") }],
  },
  {
    sessionUpdate: "plan_update",
    plan: {
      type: "items",
      planId: "plan-1",
      entries: [entry("step one", "in_progress", "high"), entry("step two", "completed", "low")],
    },
  },
];

const make = () => createTimelineReducer("cross-version", { now: () => FIXED_NOW });

function reduceV1(): TimelineItem[] {
  const reducer = make();
  for (const update of V1_STREAM) reducer.apply(update);
  return reducer.snapshot();
}

function reduceV2(): TimelineItem[] {
  const reducer = make();
  for (const wire of V2_WIRE_STREAM) {
    const updates = normalizeV2Update(wire);
    assert.equal(updates.length, 1, `expected one normalized update for ${JSON.stringify(wire)}`);
    reducer.apply(updates[0]);
  }
  return reducer.snapshot();
}

const messagesOf = (items: TimelineItem[]) =>
  items
    .filter((item): item is AgentItem | ThoughtItem => item.type === "agent" || item.type === "thought")
    .map((item) => ({ type: item.type, text: item.text, html: item.html }));

const toolsOf = (items: TimelineItem[]) =>
  items
    .filter((item): item is ToolItem => item.type === "tool")
    .map((item) => ({ title: item.title, kind: item.kind, status: item.status, content: item.content }));

const plansOf = (items: TimelineItem[]) =>
  items
    .filter((item): item is PlanItem => item.type === "plan")
    .map((item) => item.entries.map((planEntry) => ({
      content: planEntry.content,
      glyph: planEntry.glyph,
      statusLabel: planEntry.statusLabel,
      priorityLabel: planEntry.priorityLabel,
    })));

type ParityCase = {
  name: string;
  project: (items: TimelineItem[]) => unknown[];
  expected?: unknown[];
};

const CASES: readonly ParityCase[] = [
  {
    name: "row order and types",
    project: (items) => items.map((item) => item.type),
    expected: ["agent", "thought", "tool", "plan"],
  },
  { name: "message text and html", project: messagesOf },
  { name: "tool title, kind, status and content", project: toolsOf },
  { name: "plan entry content, glyph, status label and priority label", project: plansOf },
];

describe("timeline reducer cross-version parity (4C)", () => {
  for (const testCase of CASES) {
    it(`matches the v1 wire and the v2 normalized stream: ${testCase.name}`, () => {
      const v1 = testCase.project(reduceV1());
      const v2 = testCase.project(reduceV2());
      assert.ok(v1.length > 0, "the logical session yields comparable rows");
      if (testCase.expected !== undefined) assert.deepEqual(v1, testCase.expected);
      assert.deepEqual(v2, v1);
    });
  }
});
