// V5: v2 timeline content. Message upserts/chunks, tool content chunks and
// keyed plans are all reached through normalized updates (the v2 seam), so
// every assertion here is v2-only; the v1 golden file guards the other path.

import assert from "node:assert/strict";
import { createTimelineReducer } from "../src/timeline/reducer.js";
import type { Envelope, PlanItem, TimelineItem, ToolItem } from "../src/timeline/types.js";
import { CLEAR, KEEP, set, type NormalizedContentBlock, type NormalizedUpdate, type Patch } from "../src/protocol/normalized.js";
import { normalizeV2Update } from "../src/protocol/v2/normalize.js";

const FIXED_NOW = 1_760_000_000_000;
const make = (render?: (text: string) => string) =>
  createTimelineReducer("v2-content", { now: () => FIXED_NOW, ...(render !== undefined ? { render } : {}) });
const text = (value: string) => ({ type: "text", text: value });
const chunk = (role: "user" | "agent" | "thought", value: string, messageId: string): NormalizedUpdate => ({
  kind: "messageChunk", role, messageId, append: text(value),
});
const message = (
  role: "user" | "agent" | "thought",
  messageId: string,
  content: Patch<readonly NormalizedContentBlock[]>,
): NormalizedUpdate => ({ kind: "message", role, messageId, content });
const rows = (items: TimelineItem[]) => items;
const textsOf = (items: TimelineItem[], type: "user" | "agent" | "thought") =>
  items.filter((item): item is TimelineItem & { text: string; type: typeof type } => item.type === type)
    .map((item) => item.text);
const tools = (items: TimelineItem[]) => items.filter((item): item is ToolItem => item.type === "tool");
const plans = (items: TimelineItem[]) => items.filter((item): item is PlanItem => item.type === "plan");

describe("v2 timeline messages (V5)", () => {
  it("ends each thought run when a new v2 row starts", () => {
    const r = make();
    r.apply(chunk("thought", "first", "t1"));
    r.apply(chunk("agent", "A", "m1"));
    r.apply(chunk("thought", "second", "t2"));
    r.apply(message("agent", "m2", set([text("B")])));
    const thoughts = r.snapshot().filter((item) => item.type === "thought");
    assert.deepEqual(thoughts.map((item) => (item as { endedAt?: number }).endedAt), [FIXED_NOW, FIXED_NOW]);
  });

  it("keys chunks by role and keeps each entity at its first-seen position", () => {
    const r = make();
    r.apply(chunk("agent", "A", "m1"));
    r.apply(chunk("agent", "B", "m2"));
    const late = r.apply(chunk("agent", "C", "m1"));
    assert.ok(late && late.op.kind === "patch", "a later chunk patches its own entity");
    assert.deepEqual(textsOf(r.snapshot(), "agent"), ["AC", "B"]);
    // The same opaque id under another role is a different entity.
    r.apply(chunk("user", "U", "m1"));
    assert.deepEqual(textsOf(r.snapshot(), "user"), ["U"]);
    assert.deepEqual(textsOf(r.snapshot(), "agent"), ["AC", "B"]);
  });

  it("replaces content after chunks, clears the row, and leaves it on keep", () => {
    const r = make();
    r.apply(chunk("agent", "one", "m1"));
    r.apply(chunk("agent", " two", "m1"));
    const replaced = r.apply(message("agent", "m1", set([text("replacement")])));
    assert.ok(replaced && replaced.op.kind === "patch");
    assert.deepEqual(textsOf(r.snapshot(), "agent"), ["replacement"]);

    const cleared = r.apply(message("agent", "m1", CLEAR));
    assert.ok(cleared && cleared.op.kind === "patch");
    const clearedRows = textsOf(r.snapshot(), "agent");
    assert.deepEqual(clearedRows, [""], "the row stays, shown empty");
    assert.equal(r.snapshot().filter((item) => item.type === "agent").length, 1);

    const kept = r.apply(message("agent", "m1", KEEP));
    assert.equal(kept, null, "keep changes no content");
    assert.deepEqual(textsOf(r.snapshot(), "agent"), [""]);
  });

  it("creates a row on an empty-content primer and appends later chunks to it", () => {
    const r = make();
    const primer = r.apply(message("user", "u1", CLEAR));
    assert.ok(primer && primer.op.kind === "append", "the primer fixates the position");
    assert.deepEqual(textsOf(r.snapshot(), "user"), [""]);
    r.apply(chunk("user", "hello", "u1"));
    r.apply(chunk("user", " there", "u1"));
    assert.deepEqual(textsOf(r.snapshot(), "user"), ["hello there"]);
  });

  it("replaces an entity in place without moving it past later rows", () => {
    const r = make();
    r.apply(chunk("agent", "first", "m1"));
    r.apply(chunk("agent", "second", "m2"));
    r.apply(message("agent", "m1", set([text("first (corrected)")])));
    assert.deepEqual(textsOf(r.snapshot(), "agent"), ["first (corrected)", "second"]);
  });

  it("renders non-text whole-message blocks as visible labels, never drops them", () => {
    const r = make();
    r.apply(message("agent", "m1", set([text("see "), { type: "audio" }])));
    assert.deepEqual(textsOf(r.snapshot(), "agent"), ["see [audio]"]);
  });
});

describe("v2 tool content chunks (V5)", () => {
  const tool = (fields: Partial<Record<string, unknown>>, create = true): NormalizedUpdate => ({
    kind: "tool",
    toolCallId: "t1",
    create,
    upsert: true,
    fields: {
      title: KEEP, kind: KEEP, status: KEEP, content: KEEP, locations: KEEP, rawInput: KEEP, rawOutput: KEEP,
      ...fields,
    },
  });

  it("appends chunk items and lets a later upsert replace the whole content", () => {
    const r = make();
    r.apply(tool({ title: set("Run") }));
    r.apply({ kind: "toolContentChunk", toolCallId: "t1", append: { type: "content", content: text("one ") } });
    r.apply({ kind: "toolContentChunk", toolCallId: "t1", append: { type: "content", content: text("two") } });
    assert.equal(tools(r.snapshot())[0]!.content, "one two");
    r.apply(tool({ content: set([{ type: "content", content: text("replacement") }]) }, false));
    assert.equal(tools(r.snapshot())[0]!.content, "replacement");
  });

  it("creates an unseen tool call from its first content chunk", () => {
    const r = make();
    const env = r.apply({ kind: "toolContentChunk", toolCallId: "t9", append: { type: "content", content: text("born") } });
    assert.ok(env && env.op.kind === "append");
    assert.equal(tools(r.snapshot())[0]!.content, "born");
  });

  it("appends a diff content chunk to the tool's blocks", () => {
    const r = make();
    r.apply(tool({ title: set("Edit") }));
    r.apply({
      kind: "toolContentChunk",
      toolCallId: "t1",
      append: {
        type: "diff",
        diff: {
          kind: "structured",
          changes: [{ operation: "modify", path: "/w/a.txt", fileType: "text" }],
          patch: {
            format: "git_patch",
            text: [
              "diff --git /w/a.txt /w/a.txt",
              "--- /w/a.txt",
              "+++ /w/a.txt",
              "@@ -1 +1 @@",
              "-a",
              "+b",
              "",
            ].join("\n"),
          },
        },
      },
    });
    const item = tools(r.snapshot())[0]!;
    assert.equal(item.diffs?.length, 1);
    assert.equal(item.diffs?.[0]?.changes?.[0]?.label, "Modified");
    assert.equal(item.diffs?.[0]?.files?.[0]?.hunks[0]?.lines[1]?.text, "b");
    assert.deepEqual(item.blocks, [{ kind: "diff", index: 0 }]);
  });
});

describe("v2 plans (V5)", () => {
  const entry = (content: string, status = "pending", priority = "high") => ({ content, status, priority });
  /** Route through the real normaliser: v2 flags and clean entries are its job. */
  const plan = (planId: string, entries: unknown[]): NormalizedUpdate => {
    const updates = normalizeV2Update({
      sessionUpdate: "plan_update",
      plan: { type: "items", planId, entries },
    });
    assert.equal(updates.length, 1, "the plan fixture normalizes to one update");
    return updates[0]!;
  };
  const markdownPlan = (planId: string, content: string): NormalizedUpdate => ({
    kind: "plan",
    plan: { planId, type: "markdown", entries: CLEAR, markdown: set(content) },
  });

  it("keeps multiple plans keyed by planId and replaces only the named one", () => {
    const r = make();
    const first = r.apply(plan("a", [entry("a1")]));
    assert.ok(first && first.op.kind === "append");
    r.apply(plan("b", [entry("b1")]));
    const patched = r.apply(plan("a", [entry("a2", "completed")]));
    assert.ok(patched && patched.op.kind === "patch");
    assert.deepEqual(plans(r.snapshot()).map((row) => row.entries.map((e) => e.content)), [["a2"], ["b1"]]);
    // An empty list keeps the row and shows the existing empty label.
    const empty = r.apply(plan("a", []));
    assert.ok(empty && empty.op.kind === "patch");
    assert.deepEqual(plans(r.snapshot())[0]!.entries, []);
    assert.equal(plans(r.snapshot())[0]!.emptyLabel, "No plan items");
  });

  it("removes one plan row with the existing remove op", () => {
    const r = make();
    const first = r.apply(plan("a", [entry("a1")]));
    const firstId = first?.op.kind === "append" ? (first.op.item as PlanItem).id : "";
    const second = r.apply(plan("b", [entry("b1")]));
    const secondId = second?.op.kind === "append" ? (second.op.item as PlanItem).id : "";
    const removed = r.apply({ kind: "planRemoved", planId: "a" });
    assert.deepEqual(removed?.op, { kind: "remove", id: firstId });
    assert.deepEqual(plans(r.snapshot()).map((row) => row.id), [secondId]);
    assert.equal(r.apply({ kind: "planRemoved", planId: "missing" }), null);
  });

  it("renders a markdown plan through the same sanitizer as agent text", () => {
    const seen: string[] = [];
    const r = make((value) => { seen.push(value); return "<safe>"; });
    const env = r.apply(markdownPlan("md", "# Plan\n\n- one"));
    assert.ok(env && env.op.kind === "append");
    assert.equal(plans(r.snapshot())[0]!.markdownHtml, "<safe>");
    assert.deepEqual(seen, ["# Plan\n\n- one"]);
    // The previous items disappear when the same planId switches type.
    r.apply(plan("md", [entry("old")]));
    assert.equal(plans(r.snapshot())[0]!.markdownHtml, undefined);
    assert.deepEqual(plans(r.snapshot())[0]!.entries.map((e) => e.content), ["old"]);
  });

  it("keeps unknown statuses/priorities as raw text and labels cancelled", () => {
    const r = make();
    r.apply(plan("p", [
      entry("odd", "_com.example/queued", "_custom/urgent"),
      entry("stopped", "cancelled", "low"),
    ]));
    const [odd, stopped] = plans(r.snapshot())[0]!.entries;
    assert.equal(odd!.statusKnown, false);
    assert.equal(odd!.priorityKnown, false);
    assert.equal(odd!.statusLabel, "_com.example/queued");
    assert.equal(odd!.glyph, "○");
    assert.equal(odd!.priorityLabel, "Priority: _custom/urgent");
    assert.equal(stopped!.statusKnown, true);
    assert.equal(stopped!.statusLabel, "cancelled");
    assert.equal(stopped!.glyph, "⊘");
  });
});

describe("v2 structured diff blocks (V5)", () => {
  const diffTool = (diff: unknown): NormalizedUpdate => ({
    kind: "tool",
    toolCallId: "t1",
    create: true,
    upsert: true,
    fields: {
      title: set("Edit"), kind: set("edit"), status: set("completed"),
      content: set([{ type: "diff", ...(diff as object) }]),
      locations: KEEP, rawInput: KEEP, rawOutput: KEEP,
    },
  });

  it("stores change rows and parsed hunks, and caps an oversized patch", () => {
    const r = make();
    r.apply(diffTool({
      diff: {
        kind: "structured",
        changes: [{ operation: "modify", path: "/w/a.txt", fileType: "text" }],
        patch: {
          format: "git_patch",
          text: "diff --git /w/a.txt /w/a.txt\n--- /w/a.txt\n+++ /w/a.txt\n@@ -1 +1 @@\n-a\n+b\n",
        },
      },
    }));
    const block = tools(r.snapshot())[0]!.diffs![0]!;
    assert.equal(block.changes?.[0]?.label, "Modified");
    assert.equal(block.files?.[0]?.hunks[0]?.lines.length, 2);
    assert.equal(block.patchInvalid, undefined);

    const huge = make();
    const textValue = "diff --git /w/a.txt /w/a.txt\n--- /w/a.txt\n+++ /w/a.txt\n@@ -1 +1 @@\n-a\n+" + "x".repeat(100_001) + "\n";
    huge.apply(diffTool({
      diff: {
        kind: "structured",
        changes: [{ operation: "modify", path: "/w/a.txt" }],
        patch: { format: "git_patch", text: textValue },
      },
    }));
    const capped = tools(huge.snapshot())[0]!.diffs![0]!;
    assert.equal(capped.patchTruncated, true);
    assert.equal(capped.patchInvalid, true, "a truncated patch is not parsed");
    assert.equal(typeof capped.patchHtml, "string");
  });

  it("falls back to escaped raw text for a malformed patch", () => {
    const r = make();
    r.apply(diffTool({
      diff: {
        kind: "structured",
        changes: [{ operation: "modify", path: "/w/a.txt" }],
        patch: { format: "git_patch", text: "<script>alert(1)</script>" },
      },
    }));
    const block = tools(r.snapshot())[0]!.diffs![0]!;
    assert.equal(block.patchInvalid, true);
    assert.ok(block.patchHtml!.includes("&lt;script&gt;"), "raw patch is escaped text");
  });

  it("shows only the change rows when the patch is absent", () => {
    const r = make();
    r.apply(diffTool({
      diff: { kind: "structured", changes: [{ operation: "delete", path: "/w/old.txt", fileType: "text" }] },
    }));
    const block = tools(r.snapshot())[0]!.diffs![0]!;
    assert.equal(block.files, undefined);
    assert.equal(block.changes?.[0]?.label, "Deleted");
    assert.equal(block.changes?.[0]?.path, "/w/old.txt");
    assert.equal(block.patchText, undefined, "no patch text is invented");
  });

  it("treats an unrecognized patch format as omitted", () => {
    const r = make();
    r.apply(diffTool({
      diff: {
        kind: "structured",
        changes: [{ operation: "modify", path: "/w/a.txt", fileType: "text" }],
        patch: { format: "_com.example/patch", text: "opaque" },
      },
    }));
    const block = tools(r.snapshot())[0]!.diffs![0]!;
    assert.equal(block.files, undefined);
    assert.equal(block.patchInvalid, undefined);
    assert.equal(block.patchHtml, undefined);
    assert.equal(block.patchText, undefined);
    assert.equal(block.changes?.[0]?.path, "/w/a.txt");
  });
});
