// The terminal client's dense layout: fewer lines, and clicks that still hit.

import assert from "node:assert/strict";
import { visibleWidth, type TuiMouseEvent } from "@earendil-works/pi-tui";
import { createTranscript } from "../src/client/transcript.js";
import type { TimelineItem, ToolItem } from "../src/timeline/types.js";
import { createTheme } from "../src/tui/theme.js";
import { ListView, type ListRow } from "../src/tui/views/listView.js";
import { TranscriptView } from "../src/tui/views/transcriptView.js";

const theme = createTheme({ NO_COLOR: "1" });
const plain = (line: string): string => line.replace(/\x1b\[[\d;]*m/g, "").trimEnd();
const user = (id: string, text: string, over: object = {}): TimelineItem => ({ type: "user", id, text, html: "", ...over }) as TimelineItem;
const agent = (id: string, text: string): TimelineItem => ({ type: "agent", id, text, html: "" });
const thought: TimelineItem = { type: "thought", id: "t", text: "idea", html: "", createdAt: 1, endedAt: 2 };
const tool = (id: string, over: Partial<ToolItem> = {}): ToolItem => ({ type: "tool", id, toolCallId: id, title: `Tool ${id}`, kind: "read", status: "done", content: `inside ${id}`, html: "", ...over });

function transcriptOf(items: readonly TimelineItem[], width = 40) {
  const transcript = createTranscript();
  transcript.replace({ items: [...items] });
  const copied: string[] = [];
  let dense = true;
  const view = new TranscriptView(transcript, { theme, mode: () => "auto", dense: () => dense, copy: text => copied.push(text) });
  const draw = (): string[] => view.render(width).map(plain);
  const click = (x: number, y: number): void => {
    let top = 0;
    for (const child of view.children) {
      const { length } = child.render(width);
      if (y < top + length) { child.handleMouse!({ type: "click", button: "left", x, y: y - top } as TuiMouseEvent); return; }
      top += length;
    }
  };
  return { view, draw, click, copied, setDense(next: boolean) { dense = next; view.invalidate(); } };
}

describe("terminal client: dense chat", () => {
  const turn = [user("u", "fix it"), thought, tool("a"), tool("b"), agent("x", "Fixed.")];

  it("has an empty line only above the user's message and no line for the speaker", () => {
    const { draw, setDense } = transcriptOf(turn);
    assert.deepEqual(draw(), ["", "> fix it  copy", "+ Thought", "+ ✓ 2 tool calls, 2 reads", "Fixed.  copy"]);
    setDense(false);
    assert.equal(draw().length, 10);
    assert.equal(draw()[1], "You  copy");
  });

  it("copies, folds and unfolds where the words stand", () => {
    const { draw, click, copied } = transcriptOf(turn);
    const at = (text: string): number => draw().findIndex(line => line.includes(text));
    click(draw()[1]!.indexOf("copy"), 1);
    click(draw()[4]!.indexOf("copy") + 3, 4);
    assert.deepEqual(copied, ["fix it", "Fixed."]);
    click(0, 1);
    assert.equal(copied.length, 2, "beside the word nothing is copied");
    click(0, at("Thought"));
    assert.deepEqual(draw().slice(2, 4), ["- Thought", "idea"]);
    click(0, at("2 tool calls"));
    assert.deepEqual(draw().slice(4, 7), ["- ✓ 2 tool calls, 2 reads", "+ ✓ done: Tool a", "+ ✓ done: Tool b"]);
    click(0, at("Tool a"));
    assert.ok(at("inside a") > at("Tool a"));
    click(0, at("Tool b"));
    assert.ok(at("inside b") > at("Tool b"));
    click(0, at("2 tool calls"));
    assert.equal(at("Tool a"), -1);
  });

  it("puts Copy below a last line that is full, and wraps beside the prompt sign", () => {
    const text = "word ".repeat(12).trim();
    const { draw, click, copied } = transcriptOf([user("u", text), agent("x", "y".repeat(40))]);
    const lines = draw();
    assert.ok(lines.every(line => visibleWidth(line) <= 40));
    assert.ok(lines[1]!.startsWith("> word") && lines[2]!.startsWith("  word"));
    assert.deepEqual(lines.slice(-2), ["y".repeat(40), "copy"]);
    click(0, lines.length - 1);
    assert.deepEqual(copied, ["y".repeat(40)]);
  });

  it("keeps attachments, joined messages, notes and the mark of new text", () => {
    const { view, draw, click } = transcriptOf([
      user("u", "", { attachments: [{ kind: "file", name: "a.txt" }], joined: true }),
      { type: "notice", id: "n", tone: "warning", text: "Careful" } as TimelineItem,
      tool("a"),
    ], 60);
    view.setUnread("a");
    const lines = draw();
    assert.equal(lines[1], "> [file: a.txt]");
    assert.equal(lines[3], "Warning: Careful");
    assert.match(lines[4]!, /New since you left/);
    assert.equal(lines[5], "+ ✓ done: Tool a");
    click(0, 5);
    assert.equal(draw()[5], "- ✓ done: Tool a");
    assert.equal(view.lineOf(view.anchorAt(5)!), 5);
  });
});

describe("terminal client: dense lists", () => {
  const rows: ListRow[] = [
    { id: "a", label: "First", detail: "Pinned", mark: "Ready" },
    { id: "b", label: "A chat with a longer title", detail: "possibly stalled", mark: "Ready", gap: true },
    { id: "c", label: "Third", mark: "Ready", gap: true },
  ];

  it("have no empty lines, and a second line only for what does not fit", () => {
    let dense = true;
    const opened: string[] = [];
    const list = new ListView({ theme, title: "Chats", empty: "", height: () => 20, scrollbars: () => false, dense: () => dense, onOpen: id => opened.push(id) });
    list.setRows(rows);
    const draw = (): string[] => list.render(40).map(plain);
    const lines = draw();
    assert.equal(lines.length, 5);
    assert.match(lines[1]!, /^ {2}First {2}Pinned +Ready$/);
    assert.match(lines[2]!, /A chat with a longer title +Ready$/);
    assert.match(lines[3]!, /possibly stalled/);
    assert.match(lines[4]!, /Third +Ready$/);
    for (const y of [1, 3, 4]) list.handleMouse({ type: "press", button: "left", x: 4, y } as TuiMouseEvent);
    for (const y of [1, 3, 4]) list.handleMouse({ type: "click", button: "left", x: 4, y } as TuiMouseEvent);
    assert.deepEqual([...new Set(opened)], ["a", "b", "c"]);
    dense = false;
    assert.equal(draw().length, 8);
  });
});
