// "Find in this chat": the shared rules, and the terminal transcript that opens
// the rows whose folded part holds the text.

import assert from "node:assert/strict";
import { createTranscript } from "../src/client/transcript.js";
import { findPattern, findPlaceText, rowHolds } from "../src/presentation/findInChat.js";
import type { TimelineItem } from "../src/timeline/types.js";
import { createTheme } from "../src/tui/theme.js";
import { TranscriptView } from "../src/tui/views/transcriptView.js";
import { ViewPreferences } from "../src/webview/viewPreferences.js";

const holds = (item: object, query: string): boolean => rowHolds(item, findPattern(query)!);
const tool = (id: string, more: object = {}) => ({ type: "tool", id, toolCallId: id, title: `Tool ${id}`, kind: "execute", status: "done", content: "", html: "", ...more });

describe("find in this chat: what a row holds", () => {
  it("takes the text literally, in any case, over any blanks and line breaks", () => {
    assert.equal(findPattern("  \n "), undefined);
    assert.ok(holds({ type: "agent", text: "The Quick\n  brown fox" }, "quick brown"));
    assert.ok(holds({ type: "user", text: "call f(a.b) now" }, "F(A.B)"));
    assert.ok(!holds({ type: "user", text: "call f(axb) now" }, "f(a.b)"));
    assert.ok(!holds({ type: "user", text: "brown quick" }, "quick brown"));
  });

  it("looks into every part of a tool", () => {
    const item = tool("t", {
      content: "in content", rawInput: "in input", rawOutput: "in output", locations: [{ path: "/w/place.ts" }],
      blocks: [{ kind: "label", label: "in label" }], terminals: [{ command: "npm test", text: "in terminal" }],
    });
    for (const text of ["Tool t", "in content", "in input", "in output", "place.ts", "in label", "npm test", "in terminal"]) assert.ok(holds(item, text), text);
    assert.ok(!holds(item, "execute"));
  });

  it("finds only the lines a diff shows", () => {
    const lines = Array.from({ length: 60 }, (_, line) => `line ${line} end`);
    const oldText = lines.join("\n");
    const item = tool("t", { diffs: [{ path: "/w/a.ts", oldText, newText: oldText.replace("line 30 end", "changed") }] });
    assert.ok(holds(item, "changed"));
    assert.ok(holds(item, "line 30 end"));
    assert.ok(holds(item, "a.ts"));
    assert.ok(!holds(item, "line 2 end"));
  });

  it("reads the other rows, and survives rows it does not know", () => {
    assert.ok(holds({ type: "plan", entries: [{ content: "first step" }] }, "first step"));
    assert.ok(holds({ type: "notice", text: "a", subLine: "why" }, "why"));
    assert.ok(holds({ type: "user", text: "", attachments: [{ name: "photo.png" }] }, "photo"));
    assert.ok(!holds({ type: "later", text: 7, diffs: "x" }, "x"));
    assert.ok(!holds(tool("t", { diffs: [null, { path: 3 }], terminals: "x" }), "x"));
  });

  it("says where the search is", () => {
    const place = { row: 2, rows: 5, match: 1, matches: 1, hidden: 0 };
    assert.equal(findPlaceText(place), "2 of 5");
    assert.equal(findPlaceText({ ...place, matches: 3, hidden: 1 }), "2 of 5, place 1 of 3 (1 hidden)");
    assert.equal(findPlaceText({ ...place, row: 0, rows: 0 }), "Nothing found");
  });
});

describe("find in this chat: disclosures the search opened", () => {
  it("are decided by the display mode again after it", () => {
    const prefs = new ViewPreferences();
    const key = (itemId: string) => ({ chatId: "c", scope: "root", itemId, kind: "tool" as const });
    prefs.setExplicit(key("own"), false);
    const forget = prefs.remember(() => { prefs.setExplicit(key("own"), true); prefs.setExplicit(key("new"), true); });
    prefs.setExplicit(key("new"), false);
    forget();
    assert.deepEqual([prefs.hasExplicitChoice(key("new")), prefs.isOpen(key("new"))], [false, false]);
    assert.deepEqual([prefs.hasExplicitChoice(key("own")), prefs.isOpen(key("own"))], [true, false]);
  });
});

describe("terminal client: the search opens folded rows", () => {
  function view() {
    const transcript = createTranscript();
    transcript.replace({ items: [
      tool("a", { rawOutput: "needle one" }), { type: "thought", id: "th", text: "a needle in thought", html: "", endedAt: 2 },
      tool("b", { rawOutput: "hay" }), { type: "agent", id: "m", text: "the end", html: "" }, tool("c", { rawOutput: "needle two" }),
    ] as unknown as TimelineItem[] });
    let query = "";
    let shown = { from: 0, to: 0 };
    let moved: readonly (number | undefined)[] = [];
    let lines: readonly number[] = [0];
    const rows = new TranscriptView(transcript, { theme: createTheme({}), mode: () => "auto", copy: () => {} }, {
      query: () => query, lines: () => lines, shown: () => shown, moved: to => { moved = to; },
    });
    const draw = (): string => [...rows.render(60)].join("\n");
    return {
      rows, transcript, draw, moved: () => moved,
      search(next: string, on: { from: number; to: number } = shown, keep: readonly number[] = [0]) { query = next; shown = on; lines = keep; return draw(); },
    };
  }

  it("shows folded matches while it lasts, and leaves open what is on the screen at its end", () => {
    const { draw, search } = view();
    assert.doesNotMatch(draw(), /needle/);
    const open = search("needle");
    for (const text of ["needle one", "a needle in thought", "needle two"]) assert.ok(open.includes(text), text);
    assert.doesNotMatch(open, /hay/);
    const last = open.split("\n").findIndex(line => line.includes("needle two"));
    const after = search("", { from: last, to: last + 5 });
    assert.match(after, /needle two/);
    assert.doesNotMatch(after, /needle one|in thought/);
  });

  it("says where the lines went that must stay in place", () => {
    const { draw, search, moved } = view();
    const at = (text: string): number => text.split("\n").findIndex(line => line.includes("the end"));
    const before = at(draw());
    const after = at(search("needle", { from: 0, to: 0 }, [before]));
    assert.ok(after > before);
    assert.deepEqual(moved(), [after]);
  });

  it("opens a row that gets the text later", () => {
    const { rows, transcript, draw, search } = view();
    search("needle");
    rows.apply(transcript.apply({ kind: "patch", id: "b", patch: { rawOutput: "a late needle" } } as never));
    assert.match(draw(), /a late needle/);
    rows.apply(transcript.apply({ kind: "append", item: tool("d", { rawOutput: "needle new" }) } as never));
    assert.match(draw(), /needle new/);
  });
});
