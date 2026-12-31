// "This chat" in the terminal: foldable headings, facts, warnings, and the
// selection that stays on the heading while its body goes.

import assert from "node:assert/strict";
import { stripVTControlCharacters } from "node:util";
import { visibleWidth, type TuiMouseEvent } from "@earendil-works/pi-tui";
import type { ChatSidebar } from "../src/client/chatSidebar.js";
import { toggleFold } from "../src/client/folds.js";
import { createTheme } from "../src/tui/theme.js";
import { SidebarView, type SidebarAction } from "../src/tui/views/sidebarView.js";

const theme = createTheme({ NO_COLOR: "1" });
const ENTER = "\r";
const DOWN = "\x1b[B";
const UP = "\x1b[A";

const content = (more: Partial<ChatSidebar> = {}): ChatSidebar => ({
  title: "Fix it",
  facts: ["Agent", "main"],
  context: { tokens: "160k/200k", cost: "", full: true, share: 0.8 },
  quota: [
    { label: "Weekly limit", percent: "12%", share: 0.12, about: "", warn: false },
    { label: "5-hour limit", percent: "85%", share: 0.85, about: "Resets soon", warn: true },
  ],
  queue: {
    total: "2 queued",
    actions: [{ label: "Clear all", run: { command: "chat/queue-clear" } }],
    rows: [{
      id: "q1", text: "later-message", truncated: false, state: "Not sent. The time has passed.", held: true,
      actions: [{ label: "Remove", run: { command: "chat/queue-remove", id: "q1" } }],
    }],
  },
  plan: { rowId: "p1", progress: "1 of 2", entries: [{ content: "First step", status: "completed", glyph: "✓", statusLabel: "Completed" }] },
  running: [{ key: "child:one", label: "Researcher", about: "Subagent · Needs input", needsInput: true, depth: 0, target: { kind: "child", childId: "one" } }],
  ...more,
});

function setup(initial: ChatSidebar = content(), folded: Iterable<string> = [], height = 40) {
  let state = new Set(folded);
  const toggles: string[] = [];
  const actions: SidebarAction[] = [];
  const view = new SidebarView({
    theme, content: () => initial, height: () => height, scrollbars: () => false,
    folded: () => state,
    onToggleFold: id => {
      toggles.push(id);
      state = toggleFold(state, id);
      view.render(100);
    },
    onAction: action => { actions.push(action); },
  });
  const draw = (width = 100): string[] => view.render(width).map(line => stripVTControlCharacters(line));
  const mouse = (type: TuiMouseEvent["type"], y: number, x = 2, width = 100): void => {
    view.handleMouse({ type, button: "left", x, y, width, height: 40 } as TuiMouseEvent);
  };
  return { view, draw, mouse, toggles, actions, folded: () => state };
}

const lineWith = (lines: readonly string[], text: string): string => {
  const line = lines.find(candidate => candidate.includes(text));
  assert.ok(line !== undefined, `a line with ${text} exists in:\n${lines.join("\n")}`);
  return line;
};

describe("terminal sidebar headings", () => {
  it("uses the shared headings and facts, with only folded warnings beside the heading", () => {
    const open = setup();
    const expanded = open.draw();
    assert.ok(expanded.some(line => /▾ Context\s+80%/.test(line)), expanded.join("\n"));
    assert.ok(expanded.some(line => /▾ Plan usage\s+85%/.test(line)));
    assert.ok(expanded.some(line => /▾ Queued\s+2 queued/.test(line)));
    assert.ok(expanded.some(line => /▾ Plan\s+1 of 2/.test(line)));
    assert.ok(expanded.some(line => /▾ Running\s+1/.test(line)));
    assert.equal(expanded.filter(line => line.includes("Nearly full")).length, 1, "the body shows it");
    assert.ok(expanded.some(line => line.includes("160k/200k")));

    const shut = setup(content(), ["context", "quota", "queue", "plan", "running"]);
    const folded = shut.draw();
    const has = (label: string, fact: string, warning: string) => folded.some(line => line.includes(`▸ ${label}`) && line.includes(fact) && line.includes(warning));
    assert.ok(has("Context", "80%", "Nearly full"));
    assert.ok(has("Plan usage", "85%", "Near limit"));
    assert.ok(has("Queued", "2 queued", "Held"));
    assert.ok(has("Running", "1", "Needs input"));
    const text = folded.join("\n");
    for (const body of ["160k/200k", "Resets soon", "later-message", "First step", "Researcher"]) {
      assert.ok(!text.includes(body), `${body} is gone with its body`);
    }
    assert.ok(folded.some(line => line.includes("▸ Plan") && line.includes("1 of 2")));
  });

  it("warns without a percentage and gives a warning its own line when it does not fit", () => {
    const quotaNoPercent = setup(content({ quota: [{ label: "Cap", percent: "", about: "1 USD of 5 USD", warn: true }] }), ["quota"]);
    assert.ok(quotaNoPercent.draw().some(line => /▸ Plan usage\s+Near limit/.test(line)));

    const narrow = setup(content(), ["context"]);
    const lines = narrow.draw(22);
    for (const line of lines) assert.ok(visibleWidth(line) <= 22, `fits: ${line}`);
    const heading = lineWith(lines, "▸ Context");
    assert.ok(heading.includes("80%"));
    assert.ok(!heading.includes("Nearly full"));
    const warning = lineWith(lines, "Nearly full");
    assert.ok(!warning.includes("Context"), "the warning stands on its own line");
  });

  it("reaches headings with Up/Down; Enter toggles and keeps the selection on the heading", () => {
    const plan = { rowId: "p1", progress: "1 of 2", entries: [] as NonNullable<ChatSidebar["plan"]>["entries"] };
    const t = setup(content({ plan, running: [], queue: undefined, quota: undefined, context: undefined }));
    t.draw();
    t.view.handleInput(DOWN);
    t.view.handleInput(ENTER);
    assert.deepEqual(t.toggles, ["plan"]);
    t.view.handleInput(ENTER);
    assert.deepEqual(t.toggles, ["plan", "plan"], "the removed body did not move the selection elsewhere");
    assert.deepEqual(t.actions, []);
    t.view.handleInput(UP);
    t.view.handleInput(DOWN);
    t.view.handleInput(ENTER);
    assert.deepEqual(t.toggles, ["plan", "plan", "plan"]);
  });

  it("toggles from a click on the heading; body lines still open the plan", () => {
    const t = setup(content({ queue: undefined, quota: undefined, context: undefined, running: [] }));
    const lines = t.draw();
    const headingY = lines.findIndex(line => line.includes("▾ Plan"));
    assert.ok(headingY > 0);
    t.mouse("click", headingY);
    assert.deepEqual(t.toggles, ["plan"]);
    const folded = t.draw();
    t.mouse("click", folded.findIndex(line => line.includes("▸ Plan")));
    assert.deepEqual(t.toggles, ["plan", "plan"]);
    const opened = t.draw();
    t.mouse("click", opened.findIndex(line => line.includes("First step")));
    assert.deepEqual(t.actions, [{ kind: "row", rowId: "p1" }]);
  });

  it("selects the clicked heading explicitly, never another section's entry", () => {
    const t = setup(content({ queue: undefined, quota: undefined, context: undefined }));
    t.draw();
    // Plan heading, plan body, running heading, running entry.
    for (let i = 0; i < 4; i++) t.view.handleInput(DOWN);
    const lines = t.draw();
    t.mouse("click", lines.findIndex(line => line.includes("▾ Running")));
    assert.deepEqual(t.toggles, ["running"]);
    t.view.handleInput(ENTER);
    assert.deepEqual(t.toggles, ["running", "running"], "Enter acts on the heading, not the fallback index");
    assert.deepEqual(t.actions, [], "the plan body was not opened");
  });

  it("lists changed files, cleaned and cut, and opens one or all", () => {
    const changes = { fact: "3 changed", more: 2, files: [{ path: "src/a\x1b[2J.ts", name: "a\x1b[2J.ts", about: "src/a/very/long/folder/name", letter: "M", kind: "Modified" }] };
    const t = setup({ title: "Fix it", facts: [], running: [], changes });
    t.view.focused = true;
    const lines = t.draw(34);
    assert.match(lineWith(lines, "▾ Uncommitted changes"), /3 changed$/);
    assert.ok(lines.every(line => visibleWidth(line) <= 34));
    assert.ok(!t.view.render(34).join("").includes("\x1b[2J"));
    for (const key of [DOWN, DOWN, ENTER, DOWN, ENTER]) t.view.handleInput(key);
    assert.deepEqual(t.actions, [{ kind: "changes", path: changes.files[0]!.path }, { kind: "changes" }]);
  });

  it("says that nothing is uncommitted in one line that cannot be chosen", () => {
    const t = setup({ title: "Fix it", facts: [], running: [], changes: { fact: "none", more: 0, files: [] } });
    assert.match(lineWith(t.draw(34), "Uncommitted changes"), /^ {2}Uncommitted changes +none$/);
    for (const key of [DOWN, ENTER]) t.view.handleInput(key);
    assert.deepEqual([t.toggles, t.actions], [[], []]);
  });
});
