// The terminal client's list: what the wheel and the keys move.

import assert from "node:assert/strict";
import { stripVTControlCharacters } from "node:util";
import { visibleWidth, type TuiMouseEvent } from "@earendil-works/pi-tui";
import { createTheme } from "../src/tui/theme.js";
import { chatLabel, spaced } from "../src/tui/views/groupRows.js";
import { ListView, type ListRow } from "../src/tui/views/listView.js";

describe("the list of the terminal client", () => {
  const rows = Array.from({ length: 40 }, (_, at) => ({ id: `r${at}`, label: `row ${at}` }));
  let bars = false;
  const list = (): ListView => new ListView({ theme: createTheme({ NO_COLOR: "1" }), title: "Rows", empty: "", height: () => 11, scrollbars: () => bars, onOpen() {} });
  const first = (view: ListView): string => view.render(20)[1]!.replace("┃", "").trim();
  const mouse = (view: ListView, event: Partial<TuiMouseEvent>): void => { view.handleMouse({ x: 3, y: 0, width: 20, height: 11, ...event } as TuiMouseEvent); };
  const wheel = (view: ListView, delta: number, times = 1): void => { for (let at = 0; at < times; at++) mouse(view, { type: "wheel", wheelDelta: delta }); };

  it("scrolls with the wheel at once, wherever the selection is, and keys come back to it", () => {
    const view = list();
    view.setRows(rows);
    assert.equal(first(view), "row 0");
    mouse(view, { type: "click", button: "left", y: 6 });
    assert.equal(view.selectedId(), "r5");
    wheel(view, 1);
    assert.equal(first(view), "row 2");
    wheel(view, -1);
    assert.equal(first(view), "row 0");
    wheel(view, 1, 50);
    assert.equal(first(view), "row 30", "not past the end");
    assert.equal(view.selectedId(), "r5", "the wheel selects nothing");
    view.setRows([...rows]);
    assert.equal(first(view), "row 30", "new facts leave the view where it is");
    view.handleInput("\x1b[B");
    assert.equal(view.selectedId(), "r6");
    assert.equal(first(view), "row 6");
  });

  it("cuts a long mark before it hides the name of its row", () => {
    const view = list();
    const mark = "Claude Opus 4.5 (recommended) · Accept edits · High · Default permissions";
    view.setRows([{ id: "options", label: "Session options…", mark }, { id: "short", label: "A name that is longer than the row has room for", mark: "off" }]);
    for (const width of [40, 60, 86]) {
      const [, options, short] = view.render(width);
      assert.match(options!, /Session options… Claude/);
      assert.ok(visibleWidth(options!) <= width);
      assert.ok(short!.endsWith(" off"), "a short mark stays whole");
    }
    assert.ok(view.render(120)[1]!.includes(mark), "nothing is cut when there is room");
  });

  it("a right click selects a row and asks for its menu, and opens nothing", () => {
    const asked: unknown[] = [];
    const view = new ListView({ theme: createTheme({ NO_COLOR: "1" }), title: "Rows", empty: "", height: () => 11, scrollbars: () => false, onOpen: id => asked.push(`open ${id}`), onMenu: (id, at) => asked.push([id, at]) });
    view.setRows(rows);
    view.render(20);
    mouse(view, { type: "press", button: "right", y: 3, screenX: 7, screenY: 9 });
    mouse(view, { type: "release", button: "right", y: 3, screenX: 7, screenY: 9 });
    mouse(view, { type: "press", button: "right", y: 0, screenX: 7, screenY: 6 });
    assert.deepEqual(asked, [["r2", { x: 7, y: 9 }]]);
    assert.equal(view.selectedId(), "r2");
    view.openRowMenu();
    assert.deepEqual(asked[1], ["r2", undefined]);
  });

  it("goes to another open entry, and a list that takes its place starts at the same place", () => {
    const view = list();
    view.setRows(rows, "r0");
    first(view);
    wheel(view, 1, 8);
    assert.equal(first(view), "row 16");
    const next = list();
    next.restore(view.place());
    next.render(20); // drawn before the first rows arrive
    next.setRows(rows);
    assert.equal(first(next), "row 16");
    view.setRows(rows, "r38");
    assert.equal(first(view), "row 29");
  });

  it("has a scrollbar while it is longer than its place, to click and to drag", () => {
    bars = true;
    try {
      const view = list();
      view.setRows(rows.slice(0, 10));
      assert.ok(!view.render(20).join("").includes("┃"), "everything fits");
      view.setRows(rows);
      const thumb = (): number[] => view.render(20).flatMap((line, at) => line.endsWith("┃") ? [at] : []);
      assert.deepEqual(thumb(), [1, 2, 3]);
      assert.ok(view.render(20).every(line => visibleWidth(line) <= 20));
      const at = (type: TuiMouseEvent["type"], y: number): void => mouse(view, { type, button: "left", x: 19, y });
      at("press", 2);
      assert.equal(first(view), "row 0", "taking hold of it moves nothing");
      at("drag", 30);
      assert.equal(first(view), "row 30");
      assert.deepEqual(thumb(), [8, 9, 10]);
      at("drag", 2);
      assert.equal(first(view), "row 0");
      at("release", 2);
      at("drag", 9);
      assert.deepEqual(thumb(), [1, 2, 3], "let go");
      at("press", 10);
      at("release", 10);
      at("click", 10);
      assert.equal(first(view), "row 30", "a click below it goes there and opens nothing");
      assert.equal(view.selectedId(), "r0");
    } finally { bars = false; }
  });

  it("gives a row only the lines it needs, and a gap belongs to no row", () => {
    const opened: string[] = [];
    let height = 20;
    const view = new ListView({ theme: createTheme({ NO_COLOR: "1" }), title: "Rows", empty: "", height: () => height, scrollbars: () => false, onOpen: id => opened.push(id) });
    const shown = (): string[] => view.render(20).slice(1).map(line => stripVTControlCharacters(line).trim());
    view.setRows([{ id: "a", label: "a", gap: true, detail: "pinned" }, { id: "a1", label: "a1" }, { id: "b", label: "b", gap: true, detail: "" }, { id: "c", label: "c", gap: true }]);
    assert.deepEqual(shown(), ["a", "pinned", "a1", "", "b", "", "c"]);
    for (const y of [2, 4, 5]) mouse(view, { type: "click", button: "left", y });
    assert.deepEqual(opened, ["a", "b"]);
    height = 4;
    shown();
    view.handleInput("\x1b[B");
    assert.deepEqual(shown(), ["b", "", "c"], "the selected row is in view");
    view.handleInput("\x1b[H");
    assert.deepEqual(shown(), ["a", "pinned", "a1"]);
    view.handleInput("\x1b[6~");
    assert.equal(view.selectedId(), "a1", "a page is counted in lines");
  });

  it("names the agent before the title and parts the chats, not their subagents", () => {
    const theme = createTheme({ NO_COLOR: "1" });
    assert.equal(stripVTControlCharacters(chatLabel("nobs", "Fix it", theme)), "[nobs] Fix it");
    assert.equal(stripVTControlCharacters(chatLabel("A very long agent", "Fix it", theme)), "[A very long…] Fix it");
    const row = (id: string): ListRow => ({ id, label: id });
    const rows = spaced(["group:p", "chat1", "child", "chat2", "group:q", "group:r"].map(row), id => id !== "child");
    assert.deepEqual(rows.filter(({ gap }) => gap === true).map(({ id }) => id), ["chat2", "group:q"]);
  });

  it("filters a tree by the words of a row and of the rows above it", () => {
    const tree = (): ListView => new ListView({ theme: createTheme({}), title: "Tree", empty: "", filter: "tree", height: () => 20, scrollbars: () => false, onOpen() {} });
    const view = tree();
    const row = (id: string, level: number, more = {}): ListRow => ({ id, label: `\x1b[1m${id}\x1b[22m`, level, ...more });
    const all = [
      row("web", 0), row("echo", 1), row("fix login", 2), row("write docs", 2), row("more", 2, { unlisted: true }), row("smoke", 1),
      row("api", 0), row("echo two", 1), row("login page", 2),
    ];
    view.setRows(all);
    const type = (text: string): void => { for (const letter of text) view.handleInput(letter); };
    const shown = (of = view): string[] => of.render(40).slice(1).map(line => stripVTControlCharacters(line).trim()).filter(line => !line.startsWith("Filter:"));
    type("login");
    assert.deepEqual(shown(), ["web", "echo", "fix login", "more", "api", "echo two", "login page"]);
    assert.equal(view.selectedId(), "fix login", "the first entry that has the word, not its project");
    type(" api");
    assert.deepEqual(shown(), ["web", "echo", "more", "api", "echo two", "login page"]);
    assert.equal(view.selectedId(), "login page");
    const next = tree();
    next.restore(view.place());
    next.setRows(all);
    assert.deepEqual(shown(next), shown(), "goes along to another project");
    assert.equal(view.clearFilter(), true);
    assert.equal(shown().length, all.length);
    assert.equal(view.selectedId(), "login page", "what was found stays selected");
    assert.equal(view.clearFilter(), false);
    type("1m");
    assert.deepEqual(shown(), ["web", "echo", "more"], "a colour is no word");
  });
});
