// The terminal transcript folds runs of finished tool calls into one line.

import assert from "node:assert/strict";
import type { TuiMouseEvent } from "@earendil-works/pi-tui";
import { createTranscript } from "../src/client/transcript.js";
import type { AgentItem, ThoughtItem, TimelineItem, ToolItem } from "../src/timeline/types.js";
import type { VisibilityMode } from "../src/wire/visibilityMode.js";
import { createTheme } from "../src/tui/theme.js";
import { TranscriptView } from "../src/tui/views/transcriptView.js";

const tool = (id: string, over: Partial<ToolItem> = {}): ToolItem => ({ type: "tool", id, toolCallId: id, title: `Tool ${id}`, kind: "read", status: "done", content: `inside ${id}`, html: "", ...over });
const agent = (id: string): AgentItem => ({ type: "agent", id, text: `text ${id}`, html: "" });
const thought = (id: string): ThoughtItem => ({ type: "thought", id, text: `idea ${id}`, html: "", createdAt: 1, endedAt: 2 });

function setUp(items: readonly TimelineItem[], modes: { tool?: VisibilityMode; reasoning?: VisibilityMode } = {}) {
  const transcript = createTranscript();
  transcript.replace({ items: [...items] });
  let query = "";
  const chosen = { tool: "auto" as VisibilityMode, reasoning: "auto" as VisibilityMode, ...modes };
  const view = new TranscriptView(transcript, { theme: createTheme({ NO_COLOR: "1" }), mode: kind => chosen[kind], copy: () => {} },
    { query: () => query, lines: () => [], moved: () => {}, shown: () => ({ from: 0, to: 1000 }) });
  const draw = (): string[] => view.render(80).map(line => line.replace(/\x1b\[[\d;]*m/g, ""));
  const rows = (): string[] => draw().filter(line => line !== "");
  return {
    view, draw, rows,
    find: (text: string) => { query = text; },
    set: (kind: "tool" | "reasoning", mode: VisibilityMode) => { chosen[kind] = mode; view.modesChanged(); },
    /** Click the line that shows `text`. */
    click(text: string) {
      const y = draw().findIndex(line => line.includes(text));
      assert.notEqual(y, -1, `"${text}" is drawn`);
      const place = view.anchorAt(y)!;
      let top = 0;
      const row = view.children.find(child => { const { length } = child.render(80); if (y < top + length) return true; top += length; return false; })!;
      assert.ok(place);
      row.handleMouse!({ type: "click", button: "left", x: 0, y: y - top } as TuiMouseEvent);
    },
  };
}

describe("terminal client: runs of tool calls", () => {
  it("fold in Auto-collapse and Collapsed, and not in Show and Hide", () => {
    const { rows, set } = setUp([tool("a"), tool("b"), agent("x"), tool("c")]);
    const folded = ["+ ✓ 2 tool calls, 2 reads", "Agent  Copy", "text x", "+ ✓ done: Tool c"];
    const drawn = rows();
    assert.equal(drawn.length, folded.length);
    assert.equal(drawn[0], folded[0]);
    assert.equal(drawn[3], folded[3]);
    set("tool", "collapsed");
    assert.equal(rows()[0], folded[0]);
    set("tool", "show");
    assert.ok(rows().some(line => line.includes("inside b")));
    assert.ok(!rows().some(line => line.includes("2 tool calls")));
    set("tool", "hide");
    assert.ok(!rows().some(line => line.includes("tool calls") || line.includes("Tool ")));
  });

  it("say cancelled for a call that ended so, cancelling before that, and keep both in sight", () => {
    const { rows } = setUp([tool("a"), tool("b", { status: "cancelled" }), tool("c", { status: "cancel-requested" }), tool("d")]);
    assert.deepEqual(rows(), ["+ ✓ done: Tool a", "+ ⊘ cancelled: Tool b", "+ … cancelling: Tool c", "+ ✓ done: Tool d"]);
  });

  it("open and close with a click, and their rows open on their own", () => {
    const { rows, click } = setUp([tool("a"), tool("b")]);
    click("2 tool calls");
    assert.deepEqual(rows(), ["- ✓ 2 tool calls, 2 reads", "+ ✓ done: Tool a", "+ ✓ done: Tool b"]);
    click("Tool a");
    assert.ok(rows().some(line => line.includes("inside a")));
    click("2 tool calls");
    assert.deepEqual(rows(), ["+ ✓ 2 tool calls, 2 reads"]);
  });

  it("end at a failed or running call and at a thought, but not at a hidden one", () => {
    const failed = setUp([tool("a"), tool("b", { status: "failed" }), tool("c"), tool("d", { status: "running" })]);
    assert.ok(!failed.rows().some(line => line.includes("tool calls")));
    const { rows, set } = setUp([tool("a"), thought("t"), tool("b")]);
    assert.ok(!rows().some(line => line.includes("tool calls")));
    set("reasoning", "hide");
    assert.deepEqual(rows(), ["+ ✓ 2 tool calls, 2 reads"]);
  });

  it("keep the end of the turn and the line of new text in sight", () => {
    const { view, rows } = setUp([tool("a"), tool("b"), tool("c"), tool("d")]);
    view.setReceipts([{ rowId: "d", nextIndex: undefined, text: "3 s, 4 tool calls" }]);
    view.setUnread("c");
    const drawn = rows();
    assert.equal(drawn[0], "+ ✓ 2 tool calls, 2 reads");
    assert.match(drawn[1]!, /New since you left/);
    assert.deepEqual(drawn.slice(2), ["+ ✓ 2 tool calls, 2 reads", "3 s, 4 tool calls"]);
  });

  it("open for a text that is found in them, and for a row the user goes to", () => {
    const { view, rows, find, draw } = setUp([agent("x"), tool("a"), tool("b")]);
    assert.equal(draw()[view.lineOf({ id: "b", offset: 0 })! + 1], "+ ✓ 2 tool calls, 2 reads", "a folded row is where its run is");
    find("inside b");
    assert.ok(rows().some(line => line.includes("inside b")));
    find("");
    assert.ok(rows().some(line => line.includes("inside b")), "what was on the screen stays open");
    view.modesChanged();
    assert.ok(!rows().some(line => line.includes("Tool b")));
    assert.equal(view.reveal("b"), true);
    assert.equal(draw()[view.lineOf({ id: "b", offset: 0 })! + 1], "+ ✓ done: Tool b");
    assert.equal(view.reveal("b"), false);
  });
});
