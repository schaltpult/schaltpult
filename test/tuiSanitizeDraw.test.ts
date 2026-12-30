// Remote text reaches the terminal only through the sanitizer, also in the
// leaf renderers that take a problem or a heading.

import assert from "node:assert/strict";
import { stripVTControlCharacters } from "node:util";
import { historyPage } from "../src/tui/agentRows.js";
import { createTheme } from "../src/tui/theme.js";
import { PromptView } from "../src/tui/views/prompt.js";
import { SidebarView } from "../src/tui/views/sidebarView.js";
import { agentProjectsStub, menuHostStub, tuiClientStub } from "./support/tuiStubs.js";

const HOSTILE = "\x1b[2J\x1b]52;c;aGk=\x07problem";

describe("terminal leaf renderers clean remote text", () => {
  it("cleans a project problem in the saved sessions menu", () => {
    const theme = createTheme({ NO_COLOR: "1" });
    const client = tuiClientStub({
      project: { projectId: "p", canonicalDir: "/p" },
      history: () => ({ rev: 1, rows: [], focusedRowId: null }),
      agentProjects: agentProjectsStub({
        list: () => [{ projectId: "o", name: "Other", directory: "/o", expanded: true, problem: HOSTILE }],
        own: () => ({ unfolded: true, index: 0 }),
      }),
    });
    const page = historyPage(client, theme, menuHostStub());
    const note = page.entries().find(entry => entry.id === "project-note:o");
    assert.ok(note !== undefined);
    assert.equal(stripVTControlCharacters(note.label), "  problem");
    assert.doesNotMatch(note.label, /\x1b\[2J|\x1b\]52/);
  });

  it("cleans a problem shown above a prompt field", () => {
    const theme = createTheme({ NO_COLOR: "1" });
    const view = new PromptView(theme);
    view.ask({ intro: ["Sign in"], label: "Login link", problem: HOSTILE, answer: () => {} });
    const drawn = view.render(80).join("\n");
    assert.match(drawn, /problem/);
    assert.doesNotMatch(drawn, /\x1b\[2J|\x1b\]52/);
  });

  it("cleans a plan heading in the sidebar", () => {
    const theme = createTheme({ NO_COLOR: "1" });
    const view = new SidebarView({
      theme,
      content: () => ({
        title: "Chat",
        facts: [],
        plan: { rowId: "r", progress: `\x1b[2J${HOSTILE}`, entries: [] },
        running: [],
      }),
      height: () => 20,
      scrollbars: () => false,
      folded: () => new Set(),
      onToggleFold: () => {},
      onAction: () => {},
    });
    const drawn = view.render(80).join("\n");
    assert.match(drawn, /problem/);
    assert.doesNotMatch(drawn, /\x1b\[2J|\x1b\]52/);
  });
});
