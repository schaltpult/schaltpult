// V5: v2 timeline content. Message upserts/chunks, tool content chunks and
// keyed plans are all reached through normalized updates (the v2 seam), so
// every assertion here is v2-only; the v1 golden file guards the other path.

import assert from "node:assert/strict";
import { createV1TimelineReducer } from "./support/v1Updates.js";
import type { Envelope, ImageItem, PlaceholderItem, PlanItem, TimelineBudget, TimelineItem, ToolItem } from "../src/timeline/types.js";
import { CLEAR, KEEP, set, type NormalizedContentBlock, type NormalizedUpdate, type Patch } from "../src/protocol/normalized.js";
import { normalizeV2Update } from "../src/protocol/v2/normalize.js";
import { IMAGE_REJECT_REASONS, MAX_CHAT_IMAGE_BYTES } from "../src/timeline/imageIngress.js";
import { createTranscript } from "../src/client/transcript.js";
import { pngWith } from "./support/png.js";

const FIXED_NOW = 1_760_000_000_000;
const make = (render?: (text: string) => string) =>
  createV1TimelineReducer("v2-content", { now: () => FIXED_NOW, ...(render !== undefined ? { render } : {}) });
const text = (value: string) => ({ type: "text", text: value });
const chunk = (role: "user" | "agent" | "thought", value: string, messageId: string): NormalizedUpdate => ({
  kind: "messageChunk", keyed: true, role, messageId, append: text(value),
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

  it("names a block type it does not know, from chunks and from whole messages", () => {
    const label = (r: ReturnType<typeof make>) => r.snapshot().flatMap((item) => item.type === "placeholder" ? [item.label] : []);
    const odd = { type: "_example.com/map" };
    const chunked = make();
    chunked.apply({ kind: "messageChunk", keyed: true, role: "agent", messageId: "m1", append: odd });
    assert.deepEqual(label(chunked), ["[_example.com/map]"]);
    assert.equal(chunked.apply(message("agent", "m1", set([odd]))), null, "the same message changes nothing");
    const whole = make();
    whole.apply(message("agent", "m1", set([text("see "), odd, { type: "x".repeat(500) }, { type: " " }])));
    assert.deepEqual(label(whole), ["[_example.com/map]", `[${"x".repeat(64)}]`]);
  });

  it("creates a row on an empty-content primer and appends later chunks to it", () => {
    for (const empty of [CLEAR, set([])]) {
      const r = make();
      const primer = r.apply(message("user", "u1", empty));
      assert.ok(primer && primer.op.kind === "append", "the primer fixates the position");
      assert.deepEqual(textsOf(r.snapshot(), "user"), [""]);
      r.apply(chunk("user", "hello", "u1"));
      r.apply(chunk("user", " there", "u1"));
      assert.deepEqual(textsOf(r.snapshot(), "user"), ["hello there"]);
    }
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
    assert.deepEqual(textsOf(r.snapshot(), "agent"), ["see "]);
    const placeholder = r.snapshot().find((item): item is PlaceholderItem => item.type === "placeholder");
    assert.equal(placeholder?.label, "[audio]", "the audio block is its own labelled row");
  });
});

describe("v2 whole-message rows with images and placeholders (K5)", () => {
  const PNG = pngWith(64, 48);
  const IMG_B64 = Buffer.from(PNG).toString("base64");
  const imageBlock = (): NormalizedContentBlock => ({ type: "image", data: IMG_B64, mimeType: "image/png" });
  const badImageBlock = (): NormalizedContentBlock => ({ type: "image", data: "not-base64", mimeType: "image/png" });
  const chunkContent = (content: NormalizedContentBlock): NormalizedUpdate => ({
    kind: "messageChunk", keyed: true, role: "agent", messageId: "m", append: content,
  });
  const shape = (items: TimelineItem[]) => items.map((item) => {
    if (item.type === "agent" || item.type === "user" || item.type === "thought") return `${item.type}:${item.text}`;
    if (item.type === "image") return "image";
    if (item.type === "placeholder") return `placeholder:${item.label}${item.reason === undefined ? "" : `:${item.reason}`}`;
    if (item.type === "tool") return `tool:${item.toolCallId}`;
    return item.type;
  });
  const imageOf = (items: TimelineItem[]) => items.find((item): item is ImageItem => item.type === "image");
  function makeFeed(budget?: TimelineBudget) {
    const presented: Envelope[] = [];
    const r = createV1TimelineReducer("v2-content", {
      now: () => FIXED_NOW,
      onPresent: (env) => { presented.push(env); },
      ...(budget !== undefined ? { budget } : {}),
    });
    const apply = (update: unknown) => {
      const env = r.apply(update);
      if (env !== null) presented.push(env);
      return env;
    };
    return { r, presented, apply };
  }
  function memoryBudget(initial = 0) {
    let used = initial;
    return {
      current: () => used,
      add: (delta: number) => { used += delta; },
      used: () => used,
    };
  }
  const toolUpdate: NormalizedUpdate = {
    kind: "tool", toolCallId: "t1", create: true, upsert: true,
    fields: {
      title: set("Run"), kind: set("execute"), status: set("in_progress"),
      content: KEEP, locations: KEEP, rawInput: KEEP, rawOutput: KEEP,
    },
  };

  it("whole [text, image, text] matches its chunked rows: text row then image row", () => {
    const whole = makeFeed();
    whole.apply(message("agent", "m", set([text("a"), imageBlock(), text("b")])));
    const chunked = makeFeed();
    chunked.apply(chunk("agent", "a", "m"));
    chunked.apply(chunkContent(imageBlock()));
    chunked.apply(chunk("agent", "b", "m"));
    assert.deepEqual(shape(whole.r.snapshot()), ["agent:ab", "image"]);
    assert.deepEqual(shape(chunked.r.snapshot()), shape(whole.r.snapshot()));
    assert.equal(imageOf(whole.r.snapshot())?.hash, imageOf(chunked.r.snapshot())?.hash);
  });

  it("the same whole message after chunks is a no-op (reuses rows, no patch)", () => {
    const f = makeFeed();
    f.apply(chunk("agent", "a", "m"));
    f.apply(chunkContent(imageBlock()));
    f.apply(chunk("agent", "b", "m"));
    const before = f.r.snapshot();
    f.presented.length = 0;
    const env = f.apply(message("agent", "m", set([text("a"), imageBlock(), text("b")])));
    assert.equal(env, null);
    assert.equal(f.presented.length, 0, "nothing changed, so no envelope at all");
    assert.deepEqual(f.r.snapshot(), before, "rows and ids are unchanged");
  });

  it("an image chunk first then the whole message reuses the image row and adds text after it", () => {
    const f = makeFeed();
    f.apply(chunkContent(imageBlock()));
    const imageId = imageOf(f.r.snapshot())!.id;
    f.presented.length = 0;
    f.apply(message("agent", "m", set([imageBlock(), text("b")])));
    const items = f.r.snapshot();
    assert.deepEqual(shape(items), ["image", "agent:b"]);
    assert.equal(imageOf(items)!.id, imageId, "the shown image row is reused");
    assert.deepEqual(f.presented.map((env) => env.op.kind), ["append"], "only the new text row is appended");
  });

  it("changed text around an unchanged image patches only the text row and keeps ids", () => {
    const f = makeFeed();
    f.apply(message("agent", "m", set([text("a"), imageBlock(), text("b")])));
    const [agentRow, imageRow] = f.r.snapshot();
    f.presented.length = 0;
    const env = f.apply(message("agent", "m", set([text("x"), imageBlock(), text("y")])));
    assert.ok(env && env.op.kind === "patch" && env.op.id === agentRow!.id);
    assert.deepEqual(f.presented.map((entry) => entry.op.kind), ["patch"], "the unchanged image is not patched");
    const items = f.r.snapshot();
    assert.equal(items[0]!.id, agentRow!.id);
    assert.equal(items[1]!.id, imageRow!.id);
    assert.equal(textsOf(items, "agent")[0], "xy");
    assert.deepEqual(shape(items), ["agent:xy", "image"]);
  });

  it("a removed image is removed with a remove op and refunds its bytes", () => {
    const budget = memoryBudget();
    const f = makeFeed(budget);
    f.apply(message("agent", "m", set([text("a"), imageBlock(), text("b")])));
    assert.equal(budget.used(), PNG.byteLength, "the shown image was charged");
    const imageId = imageOf(f.r.snapshot())!.id;
    f.presented.length = 0;
    const env = f.apply(message("agent", "m", set([text("a"), text("b")])));
    assert.ok(env && env.op.kind === "remove" && env.op.id === imageId);
    assert.equal(budget.used(), 0, "removed image bytes are given back");
    assert.deepEqual(shape(f.r.snapshot()), ["agent:ab"]);
  });

  it("a rejected image becomes a placeholder row, costs no budget, and repeats as a no-op", () => {
    const budget = memoryBudget();
    const f = makeFeed(budget);
    const update = message("agent", "m", set([text("see "), badImageBlock(), text("!")]));
    f.apply(update);
    const items = f.r.snapshot();
    assert.deepEqual(shape(items), [
      "agent:see !",
      `placeholder:${IMAGE_REJECT_REASONS["invalid-base64"]}:invalid-base64`,
    ]);
    const placeholder = items[1] as PlaceholderItem;
    assert.equal(placeholder.reason, "invalid-base64");
    assert.equal(budget.used(), 0, "a rejected image is never charged");
    f.presented.length = 0;
    assert.equal(f.apply(update), null, "the same rejected image is unchanged");
    assert.equal(f.presented.length, 0);
    assert.equal(f.r.snapshot()[1]!.id, placeholder.id, "the placeholder row is reused");
  });

  it("an image already shown at the budget cap is not double-counted or rejected", () => {
    const initial = MAX_CHAT_IMAGE_BYTES - PNG.byteLength;
    const budget = memoryBudget(initial);
    const f = makeFeed(budget);
    const update = message("agent", "m", set([text("a"), imageBlock(), text("b")]));
    f.apply(update);
    assert.equal(budget.used(), MAX_CHAT_IMAGE_BYTES, "the image fits exactly at the cap");
    const imageId = imageOf(f.r.snapshot())?.id;
    assert.ok(imageId, "the image is accepted, not rejected by its own bytes");
    f.presented.length = 0;
    assert.equal(f.apply(update), null, "same whole message is a no-op");
    assert.equal(budget.used(), MAX_CHAT_IMAGE_BYTES, "its own bytes are not counted twice");
    assert.equal(imageOf(f.r.snapshot())?.id, imageId);
    f.apply(message("agent", "m", set([text("a"), text("b")])));
    assert.equal(budget.used(), initial, "removal returns the budget to before the image");
  });

  it("a message followed by a tool row updates in place and leaves the tool row alone", () => {
    const f = makeFeed();
    f.apply(message("agent", "m", set([text("a"), imageBlock(), text("b")])));
    f.apply(toolUpdate);
    const before = f.r.snapshot();
    assert.deepEqual(shape(before), ["agent:ab", "image", "tool:t1"]);
    const toolIndex = before.findIndex((item) => item.type === "tool");
    const toolId = before[toolIndex]!.id;
    f.apply(message("agent", "m", set([text("x"), imageBlock(), text("y")])));
    const after = f.r.snapshot();
    assert.deepEqual(shape(after), ["agent:xy", "image", "tool:t1"]);
    assert.equal(after[toolIndex]!.id, toolId, "the tool row kept its position");
    // A row that cannot be inserted before the existing tool row appends at the end
    // in both host items and the client transcript; the tool row itself does not move.
    const g = makeFeed();
    g.apply(message("agent", "m", set([text("abc")])));
    g.apply(toolUpdate);
    const toolBefore = g.r.snapshot().findIndex((item) => item.type === "tool");
    g.apply(message("agent", "m", set([text("abc"), imageBlock()])));
    const appended = g.r.snapshot();
    assert.deepEqual(shape(appended), ["agent:abc", "tool:t1", "image"]);
    assert.equal(appended.findIndex((item) => item.type === "tool"), toolBefore);
  });

  it("keeps message anchors (row/first/last) and the open thought run right", () => {
    const f = makeFeed();
    f.apply(message("agent", "m", set([text("a"), imageBlock(), text("b")])));
    const items = f.r.snapshot();
    const textId = items.find((item) => item.type === "agent")!.id;
    const imageId = imageOf(items)!.id;
    assert.equal(f.r.rowOfEntity("agent_message", "m"), textId);
    assert.equal(f.r.firstRowOfEntity("agent_message", "m"), textId);
    assert.equal(f.r.lastRowOfEntity("agent_message", "m"), imageId);

    const t = makeFeed();
    t.apply(chunk("thought", "thinking", "t0"));
    t.apply(message("agent", "m", set([text("a"), imageBlock(), text("b")])));
    const thought = t.r.snapshot().find((item) => item.type === "thought") as { endedAt?: number };
    assert.equal(thought.endedAt, FIXED_NOW, "the new whole-message row closes the open thought run");
  });

  it("a client transcript fed by the emitted envelopes equals snapshot() with consecutive revisions", () => {
    const f = makeFeed();
    const transcript = createTranscript();
    let applied = 0;
    const sync = () => {
      while (applied < f.presented.length) {
        const envelope = f.presented[applied]!;
        assert.equal(envelope.rev, applied + 1, "consecutive revisions");
        assert.ok(envelope.op.kind === "append" || envelope.op.kind === "patch" || envelope.op.kind === "remove");
        transcript.apply(envelope.op);
        applied += 1;
      }
      assert.deepEqual(transcript.items(), f.r.snapshot());
    };
    const wire = (update: Record<string, unknown>) => {
      const normalized = normalizeV2Update(update);
      assert.equal(normalized.length, 1);
      f.apply(normalized[0]!);
    };
    wire({ sessionUpdate: "agent_message", messageId: "m", content: [text("a"), imageBlock(), text("b")] });
    sync();
    wire({ sessionUpdate: "agent_message", messageId: "m", content: [text("x"), imageBlock(), text("y")] });
    sync();
    wire({ sessionUpdate: "agent_message", messageId: "m", content: [text("x"), text("y")] });
    sync();
    wire({ sessionUpdate: "agent_message", messageId: "m", content: null });
    sync();
    wire({ sessionUpdate: "agent_message_chunk", messageId: "m2", content: imageBlock() });
    sync();
    wire({ sessionUpdate: "agent_message", messageId: "m2", content: [imageBlock(), text("tail")] });
    sync();
    wire({ sessionUpdate: "agent_message", messageId: "m3", content: [text("bad "), badImageBlock()] });
    sync();
    assert.ok(f.presented.length > 1, "multiple ops were emitted and replayed");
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

  it("keeps the markdown source beside markdownHtml and clears both when the plan becomes a list", () => {
    const r = make();
    r.apply(markdownPlan("md", "# Plan\n\n- one"));
    assert.equal(plans(r.snapshot())[0]!.markdown, "# Plan\n\n- one");
    const patched = r.apply(markdownPlan("md", "# Plan\n\n- two"));
    assert.ok(patched && patched.op.kind === "patch");
    assert.equal(plans(r.snapshot())[0]!.markdown, "# Plan\n\n- two", "a markdown patch replaces the source");
    r.apply(plan("md", [entry("old")]));
    const row = plans(r.snapshot())[0]!;
    assert.equal(row.markdownHtml, undefined);
    assert.equal("markdown" in row, false, "the source is removed with markdownHtml");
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
