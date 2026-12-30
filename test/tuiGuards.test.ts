// Small rules of the terminal client that need no server.

import assert from "node:assert/strict";
import { stripVTControlCharacters } from "node:util";
import { existsSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TuiMouseEvent } from "@earendil-works/pi-tui";
import { historyPage } from "../src/tui/agentRows.js";
import { createCompletion } from "../src/tui/completion.js";
import { readDesktopImage } from "../src/tui/desktopClipboard.js";
import { createFailedWork } from "../src/tui/failedWork.js";
import { chatMenu, settingPage } from "../src/tui/chatMenu.js";
import { createChatFeed } from "../src/client/chatFeed.js";
import { START_LOCK_FILE, takeStartLock } from "../src/tui/startLock.js";
import { createTheme } from "../src/tui/theme.js";
import { PromptPanel } from "../src/tui/views/promptPanel.js";
import { createFileView } from "../src/tui/views/fileView.js";
import { LinesView, type Pickable } from "../src/tui/views/linesView.js";
import { createChatScreen } from "../src/tui/views/chatScreen.js";
import { shownFile } from "../src/tui/changesPage.js";
import { createReviewNotes } from "../src/presentation/reviewNotes.js";
import { createKeymap } from "../src/tui/keymap.js";
import { validateFormAnswer } from "../src/presentation/elicitationForm.js";
import { quitQuestion } from "../src/tui/runningWork.js";
import type { AgentGroupsModel } from "../src/agentOverview/agentGroups.js";
import type { HostMessage } from "../src/wire/protocol.js";
import {
  failedWorkFrame,
  failedWorkOutcomeFrame,
  interactionsFrame,
  snapshotFrame,
  turnFrame,
  viewFrame,
  type FailedWorkFrame,
} from "./support/frames.js";
import { agentProjectsStub, menuHostStub, tuiClientStub } from "./support/tuiStubs.js";
import type { ToolItem } from "../src/timeline/types.js";

const NO_GROUPS: AgentGroupsModel = { groups: [], showHeaders: false, waiting: 0, waitingElsewhere: 0, current: true };

describe("terminal client guards", () => {
  it("a click cannot answer a question that has just appeared, also without the focus", () => {
    let now = 1000;
    let answered = 0;
    let key = "first";
    const panel = new PromptPanel({
      theme: createTheme({}), now: () => now, maxHeight: () => 10,
      model: () => ({ key, title: "Permission", rows: [{ kind: "choice", label: "Allow", run: () => { answered++; } }] }),
    });
    const click = (): void => { panel.handleMouse({ type: "click", button: "left", x: 0, y: 1 } as TuiMouseEvent); };
    panel.render(80);
    click();
    assert.equal(answered, 0);
    now += 400;
    click();
    assert.equal(answered, 1);
    key = "second";
    panel.render(80);
    click();
    assert.equal(answered, 1);
  });

  it("only one client has the start lock, and one left behind does not block", () => {
    const directory = mkdtempSync(join(tmpdir(), "schaltpult-lock-"));
    const path = join(directory, START_LOCK_FILE);
    try {
      const unlock = takeStartLock(directory);
      assert.ok(unlock);
      assert.equal(takeStartLock(directory), undefined);
      unlock();
      assert.equal(existsSync(path), false);
      for (const [content, old] of [["2147483647 dead", false], [`${process.pid} old`, true]] as const) {
        writeFileSync(path, content);
        if (old) utimesSync(path, new Date(0), new Date(0));
        assert.equal(takeStartLock(directory), undefined);
        const next = takeStartLock(directory);
        assert.ok(next, content);
        next();
      }
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });
  it("scrolls a file of one very long line to its end", () => {
    const view = createFileView({ theme: createTheme({ NO_COLOR: "1" }), text: `start${"x".repeat(9000)}finish`, height: () => 10, scrollbars: () => false, onKey() {} });
    const shown = (): string => stripVTControlCharacters(view.render(80).join("\n"));
    assert.match(shown(), /^1 start/);
    view.handleInput("\x1b[F");
    assert.match(shown(), /finish/);
    view.handleInput("\x1b[H");
    view.handleInput("\x1b[B");
    assert.doesNotMatch(shown(), /start/, "one step is one row");
  });
});

describe("the question before quitting", () => {
  const ask = (own: boolean, running: number, scheduled: number, multipleProjects: boolean): string =>
    quitQuestion({ own, running, scheduled, multipleProjects, again: "Ctrl+C" });
  const hint = "The menu can keep the server running.";

  it("names running chats and scheduled messages, and keeps the keep-server hint", () => {
    assert.equal(ask(false, 0, 0, false), "Press Ctrl+C again to quit.");
    assert.equal(ask(true, 0, 0, false), "Press Ctrl+C again to quit.");
    assert.equal(ask(true, 1, 0, false), `1 running chat will stop. Press Ctrl+C again to quit. ${hint}`);
    assert.equal(ask(true, 2, 1, false), `2 running chats will stop, and 1 scheduled message will not be sent on time. Press Ctrl+C again to quit. ${hint}`);
    assert.equal(ask(true, 0, 2, false), `2 scheduled messages will not be sent on time. Press Ctrl+C again to quit. ${hint}`);
    assert.equal(ask(false, 0, 2, false), "Press Ctrl+C again to quit.");
  });

  it("keeps the several-projects sentence and adds the scheduled part", () => {
    assert.equal(ask(true, 0, 0, true), `Chats in all projects will stop. Press Ctrl+C again to quit. ${hint}`);
    assert.equal(ask(true, 0, 2, true), `Chats in all projects will stop, and 2 scheduled messages will not be sent on time. Press Ctrl+C again to quit. ${hint}`);
    assert.equal(ask(true, 1, 2, true), `1 running chat will stop, and 2 scheduled messages will not be sent on time. Press Ctrl+C again to quit. ${hint}`);
  });
});

describe("the terminal draws remote text cleaned", () => {
  const blank = { render: () => [], invalidate() {} };
  const clientWithFeed = (feed: ReturnType<typeof createChatFeed>) => tuiClientStub({
    feed,
    openChat: () => true,
    openChild: () => true,
  });

  it("draws a usage limit name cleaned in the queue line and the menu detail", () => {
    const theme = createTheme({ NO_COLOR: "1" });
    const feed = createChatFeed();
    feed.apply(viewFrame("c", { sessionOptions: { source: "none" } }));
    feed.apply({
      t: "queued-prompts", chatId: "c", count: 0, items: [],
      limit: { name: "\x1b]52;c;aGk=\x07pro", resetsAt: Date.now() + 7_200_000, continueAt: Date.now() + 7_200_000 },
    });
    const client = clientWithFeed(feed);
    const host = menuHostStub({
      view: () => ({ agentsHidden: false, menuLayout: "hierarchical" }),
    });
    const write = chatMenu(client, theme, host).entries().find(entry => entry.id === "group:write");
    const detail = write?.open?.().entries().find(entry => entry.id === "limit-continue")?.detail;
    assert.ok(detail !== undefined, "the usage limit entry is there");
    assert.doesNotMatch(detail, /\x1b\]52/);
    assert.match(detail, /\(pro\)/);

    const screen = createChatScreen({
      theme, keys: createKeymap(), client,
      timers: { now: () => Date.now(), schedule: () => 0, cancel: () => {} },
      listDocked: () => false, listHeight: () => 10, columns: () => 80, sizes: () => ({}),
      folded: () => new Set(), onToggleFold: () => {}, onResize: () => {},
      sidebarFits: () => false, sidebarWanted: () => false, sidebarHeight: () => 10, onSidebar: () => {},
      agentsShown: () => false, agentRows: () => [], onAgentRow: () => {}, onAgentMenu: () => {}, onChatMenu: () => {},
      rows: () => 20, scrollbars: () => false, dense: () => false, displayMode: () => "auto", onCopy: () => {}, onOpenSession: () => {},
      onOpen: () => {}, groups: () => NO_GROUPS, onOpenOther: () => {}, onCollapse: () => {}, onNewChat: () => {},
      leaving: () => false, onProjects: () => {}, onHint: () => {}, search: { findQuery: () => "", findFrom: undefined },
      composer: blank, settings: blank, panel: blank, requestRender: () => {},
    });
    const line = screen.queue.render(80).join("\n");
    assert.doesNotMatch(line, /\x1b\]52/);
    assert.match(line, /\(pro\)/);
  });

  it("draws a change kind cleaned in the review title", () => {
    const theme = createTheme({ NO_COLOR: "1" });
    const feed = createChatFeed();
    feed.apply(viewFrame("c"));
    const item: ToolItem = {
      type: "tool", id: "t1", toolCallId: "tc", title: "Patch", kind: "edit", status: "done", content: "", html: "",
      diffs: [{
        path: "a.txt", oldText: null, newText: "", oldTruncated: false, newTruncated: false,
        oldHtml: null, newHtml: "", previewHtml: "",
        changes: [{ path: "a.txt", operation: "\x1b[2JModified", label: "\x1b[2JModified" }],
        files: [],
      }],
    };
    feed.apply(snapshotFrame("c", [item]));
    const client = tuiClientStub({ feed });
    const file = shownFile(client, theme, "a.txt", createReviewNotes());
    assert.ok(file !== undefined);
    assert.equal(file.title, "1/1 a.txt  Modified");
  });

  it("draws a project problem cleaned in the saved sessions menu", () => {
    const theme = createTheme({ NO_COLOR: "1" });
    const client = tuiClientStub({
      project: { projectId: "p", canonicalDir: "/p" },
      history: () => ({ rev: 1, rows: [], focusedRowId: null }),
      agentProjects: agentProjectsStub({
        list: () => [{ projectId: "o", name: "Other", directory: "/o", expanded: true, problem: "\x1b[2Jbroken" }],
        own: () => ({ unfolded: true, index: 0 }),
      }),
    });
    const page = historyPage(client, theme, menuHostStub());
    const note = page.entries().find(entry => entry.id === "project-note:o");
    assert.ok(note !== undefined);
    assert.equal(stripVTControlCharacters(note.label), "  broken");
    assert.doesNotMatch(note.label, /\x1b\[2J/);
  });
});

describe("the lines view mouse", () => {
  it("takes a click on the bottom visible line without overflow, and not on the more line", () => {
    const theme = createTheme({ NO_COLOR: "1" });
    const picked: [number, number][] = [];
    const picks = (): readonly Pickable[] => Array.from({ length: 5 }, (_, pick) => ({ pick, group: 0 }));
    const view = (height: number, lines: readonly string[]) => new LinesView({
      theme, scrollbars: () => false, height: () => height, onKey() {},
      lines: () => [...lines],
      picker: { picks, onPick: (first, last) => { picked.push([first, last]); } },
    });
    const click = (target: LinesView, y: number): void => {
      target.handleMouse({ type: "click", button: "left", x: 1, y } as TuiMouseEvent);
    };
    const exact = view(5, ["0", "1", "2", "3", "4"]);
    exact.render(80);
    click(exact, 4);
    exact.handleInput("\r");
    assert.deepEqual(picked, [[4, 4]]);
    const overflow = view(4, ["0", "1", "2", "3", "4"]);
    overflow.render(80);
    click(overflow, 3);
    overflow.handleInput("\r");
    assert.deepEqual(picked, [[4, 4]], "the more indicator is not a line");
  });
});
