// 53-03 (FILE-01/FILE-04): the inert Files tree and viewer, driven through the
// shared fake DOM. Every host string is textContent; no innerHTML, no href/src,
// no document surface — the tests assert node shape, exact copy and one marker.

import assert from "node:assert/strict";
import { FILES_HINT_KEY, FILES_HINT_VERSION } from "../src/files/contract.js";
import { encodeFilesHint } from "../src/webapp/filesState.js";
import { createFilesView, type FilesFrame, type FilesView, type FilesViewHandlers } from "../src/webapp/filesView.js";
import { minimalContext, textOf, type Element as FakeElement } from "./support/fakeDom.js";

/** The storage keeps one hint per project; these tests store one. */
function onlyHint(storage: { get(key: string): string | undefined }): unknown {
  const hints = JSON.parse(storage.get(FILES_HINT_KEY)!) as unknown[];
  assert.equal(hints.length, 1);
  return hints[0];
}

type Storage = { getItem(key: string): string | null; setItem(key: string, value: string): void };

type Calls = {
  lists: string[];
  reads: Array<[string, number | undefined]>;
  hidden: boolean[];
  wrap: boolean[];
  refresh: number;
  close: number;
  projects: number;
};

type Harness = {
  ctx: ReturnType<typeof minimalContext>;
  root: FakeElement;
  view: FilesView;
  calls: Calls;
  storage: Map<string, string>;
  doc: { activeElement: FakeElement | null; createElement(tag: string): FakeElement };
};

const byId = (root: FakeElement, id: string): FakeElement | undefined => root.find((node) => node.id === id);

// Renderer modules create nodes from the ambient document (see
// pendingRequestsStrip.test.ts); install the harness document for each mount.
const GLOBAL = globalThis as { document?: unknown };
const ORIGINAL_DOCUMENT = GLOBAL.document;
afterEach(() => { GLOBAL.document = ORIGINAL_DOCUMENT; });

function mount(options: {
  projectId?: string | null;
  hint?: Partial<Parameters<typeof encodeFilesHint>[0]>;
  storage?: Map<string, string>;
  viewportWidth?: number;
  railWidth?: number;
} = {}): Harness {
  const ctx = minimalContext();
  const doc = ctx.context.document as unknown as Harness["doc"];
  GLOBAL.document = doc;
  const root = doc.createElement("section");
  ctx.root.append(root);
  const calls: Calls = { lists: [], reads: [], hidden: [], wrap: [], refresh: 0, close: 0, projects: 0 };
  const storage = options.storage ?? new Map<string, string>();
  const store: Storage = {
    getItem: (key) => storage.get(key) ?? null,
    setItem: (key, value) => { storage.set(key, value); },
  };
  const projectId = options.projectId === undefined ? "project-1" : options.projectId;
  if (options.hint !== undefined && projectId !== null) {
    storage.set(FILES_HINT_KEY, `[${encodeFilesHint({
      v: FILES_HINT_VERSION,
      projectId,
      selectedPath: null,
      expandedDirs: [],
      wrap: false,
      hidden: false,
      scroll: { treeTop: 0, contentTop: 0, contentLeft: 0 },
      filesWidth: 360,
      ...options.hint,
    })}]`);
  }
  const handlers: FilesViewHandlers = {
    onList: (path) => calls.lists.push(path),
    onRead: (path, line) => calls.reads.push([path, line]),
    onToggleHidden: (showHidden) => calls.hidden.push(showHidden),
    onToggleWrap: (wrap) => calls.wrap.push(wrap),
    onRefresh: () => { calls.refresh += 1; },
    onClose: () => { calls.close += 1; },
    onOpenProjects: () => { calls.projects += 1; },
  };
  const view = createFilesView({
    root: root as unknown as HTMLElement,
    on: handlers,
    projectId,
    storage: store,
    viewportWidth: options.viewportWidth ?? 1440,
    railWidth: options.railWidth ?? 300,
  });
  return { ctx, root, view, calls, storage, doc };
}

const rowsOf = (root: FakeElement): FakeElement[] => (byId(root, "files-tree")?.querySelectorAll('[role="treeitem"]') ?? []);
const rowNamed = (root: FakeElement, name: string): FakeElement | undefined =>
  rowsOf(root).find((row) => row.querySelector(".files-row-name")?.textContent === name);
const contentBody = (root: FakeElement): FakeElement => byId(root, "files-content")!.querySelector(".files-body")!;
const stateOf = (root: FakeElement): FakeElement | undefined => byId(root, "files-content")!.querySelector(".files-state") ?? undefined;
const treeState = (root: FakeElement): FakeElement => byId(root, "files-tree-state")!;
const announcer = (root: FakeElement): FakeElement => byId(root, "files-announcer")!;

function listing(entries: Array<{ name: string; kind: "dir" | "file"; symlink?: boolean; linkTarget?: "inside" | "outside" | "missing" }>, path = ""): FilesFrame {
  return { t: "files/listing", projectId: "project-1", path, entries: entries.map((entry) => ({ symlink: false, ...entry })) };
}

function content(text: string, path = "a.txt"): FilesFrame {
  return { t: "files/content", projectId: "project-1", path, text, lineCount: text.split("\n").length };
}

describe("files view tree (53-03)", () => {
  it("renders dirs-first treeitem rows with one roving tabindex and hidden rows absent", () => {
    const h = mount();
    h.view.update(listing([
      { name: "b.txt", kind: "file" },
      { name: ".secret", kind: "file" },
      { name: "A", kind: "dir" },
      { name: "a.txt", kind: "file" },
    ]));

    const rows = rowsOf(h.root);
    assert.deepEqual(rows.map((row) => row.querySelector(".files-row-name")!.textContent), ["A", "a.txt", "b.txt"]);
    assert.equal(rows.every((row) => row.getAttribute("role") === "treeitem"), true);
    assert.equal(rows[0]!.getAttribute("aria-level"), "1");
    assert.equal(rows[0]!.getAttribute("aria-expanded"), "false", "a collapsed directory announces expanded=false");
    assert.equal(rows[1]!.getAttribute("aria-expanded"), null, "file rows carry no aria-expanded");
    assert.equal(rows.filter((row) => row.getAttribute("tabindex") === "0").length, 1, "exactly one roving stop");
    assert.equal(rows.some((row) => row.dataset.path === ".secret"), false, "hidden rows are absent, not display:none");
  });

  it("marks symlink rows with the glyph and accessible words, and refuses an outside target", () => {
    const h = mount();
    h.view.update(listing([
      { name: "inside-link", kind: "file", symlink: true, linkTarget: "inside" },
      { name: "outside-link", kind: "file", symlink: true, linkTarget: "outside" },
    ]));

    const inside = rowNamed(h.root, "inside-link")!;
    assert.equal(inside.dataset.link, "true");
    assert.equal(inside.querySelector(".files-row-glyph")!.textContent, "↗");
    assert.equal(inside.getAttribute("aria-label")!.includes("symbolic link"), true);
    assert.equal(inside.title.includes("Symbolic link"), true);
    inside.click();
    assert.deepEqual(h.calls.reads, [["inside-link", undefined]], "a contained link opens normally");

    const outside = rowNamed(h.root, "outside-link")!;
    assert.equal(outside.dataset.outcome, "unsafe-link");
    assert.equal(outside.getAttribute("aria-disabled"), "true");
    assert.equal(outside.getAttribute("tabindex"), "-1", "an unsafe row is outside the roving order");
    outside.click();
    assert.equal(h.calls.reads.length, 1, "an outside link is not selectable");
  });

  it("expands a directory with one lazy list request and keeps children on collapse", () => {
    const h = mount();
    h.view.update(listing([{ name: "src", kind: "dir" }]));
    assert.deepEqual(h.calls.lists, [""], "creation requests the root listing");
    rowNamed(h.root, "src")!.click();
    assert.deepEqual(h.calls.lists, ["", "src"]);
    assert.equal(rowNamed(h.root, "src")!.getAttribute("aria-expanded"), "true");

    h.view.update(listing([{ name: "main.ts", kind: "file" }], "src"));
    assert.deepEqual(rowsOf(h.root).map((row) => row.dataset.path), ["src", "src/main.ts"]);
    assert.equal(rowNamed(h.root, "main.ts")!.getAttribute("aria-level"), "2");

    rowNamed(h.root, "src")!.click();
    assert.deepEqual(rowsOf(h.root).map((row) => row.dataset.path), ["src"], "collapse hides descendants");
    rowNamed(h.root, "src")!.click();
    assert.deepEqual(h.calls.lists, ["", "src"], "a loaded directory is not re-requested");
  });

  it("expands a nested directory without the bubbled click also collapsing its parent", () => {
    const h = mount();
    h.view.update(listing([{ name: "src", kind: "dir" }]));
    rowNamed(h.root, "src")!.click();
    h.view.update(listing([{ name: "lib", kind: "dir" }, { name: "main.ts", kind: "file" }], "src"));

    // Real DOM: the nested row lives inside the parent row's <li>, so its
    // click bubbles through the ancestor row's listener unless stopped.
    rowNamed(h.root, "lib")!.dispatchBubbling("click");

    assert.deepEqual(h.calls.lists, ["", "src", "src/lib"], "the nested row requests its own listing once");
    assert.deepEqual(
      rowsOf(h.root).map((row) => row.dataset.path),
      ["src", "src/lib", "src/main.ts"],
      "the parent stays expanded and the clicked subfolder expands",
    );
    assert.equal(rowNamed(h.root, "src")!.getAttribute("aria-expanded"), "true");
  });

  it("handles a nested row's key only once, never the ancestor row's too", () => {
    const h = mount();
    h.view.update(listing([{ name: "src", kind: "dir" }]));
    rowNamed(h.root, "src")!.click();
    h.view.update(listing([{ name: "main.ts", kind: "file" }], "src"));

    rowNamed(h.root, "main.ts")!.dispatchBubbling("keydown", { key: "Enter" });

    assert.deepEqual(h.calls.reads, [["src/main.ts", undefined]], "Enter opens the file once");
    assert.equal(rowNamed(h.root, "src")!.getAttribute("aria-expanded"), "true", "the parent is not toggled");
    assert.deepEqual(rowsOf(h.root).map((row) => row.dataset.path), ["src", "src/main.ts"]);
  });

  it("keeps the parent expanded when an unsafe-link row is clicked", () => {
    const h = mount();
    h.view.update(listing([{ name: "src", kind: "dir" }]));
    rowNamed(h.root, "src")!.click();
    h.view.update(listing([{ name: "escape", kind: "dir", symlink: true, linkTarget: "outside" }], "src"));

    rowNamed(h.root, "escape")!.dispatchBubbling("click");

    assert.deepEqual(h.calls.lists, ["", "src"], "an unselectable row requests nothing");
    assert.equal(rowNamed(h.root, "src")!.getAttribute("aria-expanded"), "true", "the parent is not toggled");
  });

  it("shows the no-project state in both panes", () => {
    const h = mount({ projectId: null });
    assert.deepEqual(h.calls.lists, [], "no project issues no request");
    assert.equal(treeState(h.root).querySelector(".files-state-heading")!.textContent, "No project selected");
    assert.equal(stateOf(h.root)!.querySelector(".files-state-heading")!.textContent, "No project selected");
    assert.equal(byId(h.root, "files-root-label")!.textContent, "No project");
  });

  it("renders the bound project path as the root label, not the opaque id (53 gap 3)", () => {
    const h = mount();
    assert.equal(byId(h.root, "files-root-label")!.textContent, "project-1", "falls back to the id when no label is given");

    const listsBefore = h.calls.lists.length;
    h.view.setProject("project-1", "/workspace/demo");
    assert.equal(byId(h.root, "files-root-label")!.textContent, "/workspace/demo");
    assert.equal(byId(h.root, "files-root-label")!.title, "/workspace/demo");
    assert.equal(h.calls.lists.length, listsBefore, "a same-project label refresh resets nothing");
  });
});

describe("files view content (53-03)", () => {
  it("renders file text as inert nodes, never markup", () => {
    const h = mount();
    const payload = "<script>alert(1)</script><svg onload=\"alert(2)\"></svg>";
    h.view.update(content(payload, "<b>x</b>"));

    const body = contentBody(h.root);
    assert.equal(body.children.length, 0, "the whole one-line body is one text node");
    assert.equal(body.textContent, payload);
    assert.equal(textOf(byId(h.root, "files-content-path")!), "<b>x</b>");
    assert.equal(byId(h.root, "files-content")!.dataset.outcome, "ok");
    assert.equal(byId(h.root, "files-content-scroll")!.children.some((child) => ["script", "svg", "iframe", "object"].includes(child.tag)), false);
  });

  it("labels a loading file by its trailing segment when the name contains a backslash (1E basename)", () => {
    const h = mount();
    h.view.update(listing([{ name: "a\\b.ts", kind: "file" }]));
    rowNamed(h.root, "a\\b.ts")!.click();
    assert.deepEqual(h.calls.reads, [["a\\b.ts", undefined]]);
    assert.equal(byId(h.root, "files-content")!.querySelector(".files-state-body")!.textContent, "Loading b.ts…");
  });

  it("renders a tabular gutter and one marker for a stored line, then scrolls it into view", () => {
    const h = mount();
    h.view.update({ t: "files/open", projectId: "project-1", path: "a.txt", line: 2 });
    assert.deepEqual(h.calls.reads, [["a.txt", 2]]);
    h.view.update(content("a\nb\nc"));

    const markers = byId(h.root, "files-content")!.querySelectorAll(".files-line").filter((node) => node.dataset.requested === "true");
    assert.equal(markers.length, 1);
    assert.equal(markers[0]!.textContent, "b");
    assert.deepEqual(markers[0]!.scrollCalls, [{ block: "center" }]);
    assert.deepEqual(markers[0]!.scrollConnected, [true], "the marker is attached before it is scrolled");
    assert.equal(byId(h.root, "files-content-line")!.textContent, "Line 2");
    assert.equal(announcer(h.root).textContent, "Opened a.txt at line 2.");
    assert.equal(byId(h.root, "files-content")!.querySelector(".files-gutter")!.getAttribute("aria-hidden"), "true");
    assert.equal(byId(h.root, "files-content")!.querySelector(".files-gutter")!.textContent, "1\n2\n3");
  });

  it("opens a file with no marker and the past-end announcement when the stored line is gone", () => {
    const h = mount();
    h.view.update({ t: "files/open", projectId: "project-1", path: "a.txt", line: 50 });
    h.view.update(content("a\nb\nc"));

    assert.equal(byId(h.root, "files-content")!.querySelectorAll(".files-line").length, 0);
    assert.equal(byId(h.root, "files-content-line")!.textContent, "");
    assert.equal(announcer(h.root).textContent, "Opened a.txt. The stored line is past the end of the file.");
  });

  it("keeps the asked line when the same file is read twice (narrow open + refresh)", () => {
    const h = mount();
    h.view.setOpen(true);
    h.view.openFile("src/a.ts", 7);
    h.view.refresh();
    h.view.update(content(Array.from({ length: 10 }, (_, index) => `line ${index + 1}`).join("\n"), "src/a.ts"));
    h.view.update(content(Array.from({ length: 10 }, (_, index) => `line ${index + 1}`).join("\n"), "src/a.ts"));

    const markers = byId(h.root, "files-content")!.querySelectorAll(".files-line").filter((node) => node.dataset.requested === "true");
    assert.equal(markers.length, 1, "the second answer kept the line mark");
    assert.equal(markers[0]!.textContent, "line 7");
    assert.equal(byId(h.root, "files-content-line")!.textContent, "Line 7");
  });

  it("keeps the line mark on a plain refresh of an open marked file", () => {
    const h = mount();
    h.view.setOpen(true);
    h.view.openFile("src/a.ts", 7);
    h.view.update(content("one\ntwo\nthree\nfour\nfive\nsix\nseven\neight", "src/a.ts"));
    assert.equal(byId(h.root, "files-content-line")!.textContent, "Line 7");

    h.view.refresh();
    assert.deepEqual(h.calls.reads.at(-1), ["src/a.ts", 7]);
    h.view.update(content("one\ntwo\nthree\nfour\nfive\nsix\nseven\neight", "src/a.ts"));
    assert.equal(byId(h.root, "files-content")!.querySelector(".files-line")?.textContent, "seven");
    assert.deepEqual(byId(h.root, "files-content")!.querySelector(".files-line")?.scrollCalls, [], "the reader stays where they are");
    assert.equal(byId(h.root, "files-content-line")!.textContent, "Line 7");
  });

  it("removes the line mark when the file is chosen again without a line or another file is opened", () => {
    const h = mount();
    h.view.setOpen(true);
    h.view.openFile("a.ts", 2);
    h.view.update(content("one\ntwo\nthree", "a.ts"));
    assert.equal(byId(h.root, "files-content-line")!.textContent, "Line 2");

    h.view.openFile("a.ts");
    h.view.update(content("one\ntwo\nthree", "a.ts"));
    assert.equal(byId(h.root, "files-content-line")!.textContent, "");

    h.view.openFile("a.ts", 2);
    h.view.update(content("one\ntwo\nthree", "a.ts"));
    h.view.update(listing([{ name: "a.ts", kind: "file" }, { name: "b.ts", kind: "file" }]));
    rowNamed(h.root, "b.ts")!.click();
    h.view.update(content("alpha\nbeta", "b.ts"));
    assert.equal(byId(h.root, "files-content-line")!.textContent, "");

    h.view.openFile("a.ts", 2);
    h.view.update(content("one\ntwo\nthree", "a.ts"));
    rowNamed(h.root, "a.ts")!.click();
    h.view.update(content("one\ntwo\nthree", "a.ts"));
    assert.equal(byId(h.root, "files-content-line")!.textContent, "", "choosing the open file again without a line removes the mark");
  });

  it("keeps valid root rows and renders a refused nested folder under its row (53-WR-01)", () => {
    const h = mount();
    h.view.update(listing([{ name: "src", kind: "dir" }, { name: "a.txt", kind: "file" }]));
    rowNamed(h.root, "src")!.click();

    h.view.update({ t: "files/refused", projectId: "project-1", request: "list", path: "src", reason: "missing" });
    assert.deepEqual(rowsOf(h.root).map((row) => row.dataset.path), ["src", "a.txt"], "the valid root rows survive");
    const srcRow = rowNamed(h.root, "src")!;
    const note = srcRow.querySelector(".files-tree-note")!;
    assert.equal(note.textContent, "Folder not found. This folder is no longer in the project.");
    assert.equal(note.dataset.outcome, "missing");
    assert.equal(treeState(h.root).hidden, true, "a nested refusal is not a whole-tree state");
    assert.equal(srcRow.getAttribute("aria-expanded"), "true", "the failing row keeps the user's expansion");
  });

  it("renders the whole-tree state only for a refused root listing", () => {
    const h = mount();
    h.view.update(listing([{ name: "src", kind: "dir" }]));
    h.view.update({ t: "files/refused", projectId: "project-1", request: "list", path: "", reason: "unreadable" });
    assert.equal(treeState(h.root).querySelector(".files-state-heading")!.textContent, "Folder not found");
    assert.equal(treeState(h.root).querySelector(".files-state-body")!.textContent, "This folder is no longer in the project.");
  });

  it("clears the previous selection on an unspecified-path read refusal (IN-06)", () => {
    const h = mount();
    h.view.update(listing([{ name: "a.txt", kind: "file" }]));
    rowNamed(h.root, "a.txt")!.click();
    h.view.update(content("body", "a.txt"));
    assert.equal(rowNamed(h.root, "a.txt")!.getAttribute("aria-selected"), "true");

    h.view.update({ t: "files/refused", projectId: "project-1", request: "read", reason: "outside-project" });
    assert.equal(rowNamed(h.root, "a.txt")!.getAttribute("aria-selected"), null, "the tree no longer claims a selected file");

    const readsBefore = h.calls.reads.length;
    h.view.refresh();
    assert.equal(h.calls.reads.length, readsBefore, "a cleared selection is not re-read on refresh");
  });

  it("does not issue a second read when the open file is selected again", () => {
    const h = mount();
    h.view.update(listing([{ name: "a.txt", kind: "file" }]));
    const row = rowNamed(h.root, "a.txt")!;
    row.click();
    h.view.update(content("hello"));
    rowNamed(h.root, "a.txt")!.click();
    assert.deepEqual(h.calls.reads, [["a.txt", undefined]]);
  });

  it("drops a stale files/content for a superseded selection (53-WR-03)", () => {
    const h = mount();
    h.view.update(listing([{ name: "a.txt", kind: "file" }, { name: "b.txt", kind: "file" }]));
    rowNamed(h.root, "a.txt")!.click();
    rowNamed(h.root, "b.txt")!.click();
    assert.deepEqual(h.calls.reads, [["a.txt", undefined], ["b.txt", undefined]]);

    h.view.update(content("A body", "a.txt"));
    assert.equal(byId(h.root, "files-content")!.dataset.outcome, "loading", "the late A answer is dropped");
    assert.equal(textOf(byId(h.root, "files-content-path")!), "b.txt");

    h.view.update(content("B body", "b.txt"));
    assert.equal(contentBody(h.root).textContent, "B body");
    assert.equal(rowNamed(h.root, "b.txt")!.getAttribute("aria-selected"), "true");
    assert.equal(rowNamed(h.root, "a.txt")!.getAttribute("aria-selected"), null);
  });
});

describe("files view controls (53-03)", () => {
  it("toggles hidden rows and announces the change", () => {
    const h = mount();
    h.view.update(listing([{ name: ".git", kind: "dir" }, { name: "src", kind: "dir" }]));
    const toggle = byId(h.root, "files-hidden-toggle")!;
    assert.equal(toggle.getAttribute("aria-pressed"), "false");
    assert.equal(toggle.getAttribute("aria-label"), "Show hidden");
    toggle.click();
    assert.deepEqual(h.calls.hidden, [true]);
    assert.equal(toggle.getAttribute("aria-pressed"), "true");
    assert.equal(rowsOf(h.root).some((row) => row.dataset.path === ".git"), true);
    assert.equal(announcer(h.root).textContent, "Hidden files shown.");
    toggle.click();
    assert.deepEqual(h.calls.hidden, [true, false]);
    assert.equal(rowsOf(h.root).some((row) => row.dataset.path === ".git"), false);
    assert.equal(announcer(h.root).textContent, "Hidden files hidden.");
  });

  it("toggles wrap without re-reading and announces the axis", () => {
    const h = mount();
    const scroll = byId(h.root, "files-content-scroll")!;
    const toggle = byId(h.root, "files-wrap-toggle")!;
    assert.equal(scroll.dataset.wrap, "false", "first load is wrap off");
    assert.equal(toggle.getAttribute("aria-pressed"), "false");
    toggle.click();
    assert.deepEqual(h.calls.wrap, [true]);
    assert.equal(scroll.dataset.wrap, "true");
    assert.equal(announcer(h.root).textContent, "Long lines wrap.");
    toggle.click();
    assert.equal(scroll.dataset.wrap, "false");
    assert.equal(announcer(h.root).textContent, "Long lines scroll horizontally.");
    assert.deepEqual(h.calls.reads, []);
  });

  it("invokes refresh, close and project actions exactly once per gesture", () => {
    const h = mount({ projectId: null });
    byId(h.root, "files-refresh")!.click();
    assert.equal(h.calls.refresh, 1);
    byId(h.root, "files-close")!.click();
    assert.equal(h.calls.close, 1);
    stateOf(h.root)!.querySelector(".files-state-action")!.click();
    assert.equal(h.calls.projects, 1);
  });

  it("re-lists every open folder and re-reads the open file on refresh (53-WR-02)", () => {
    const h = mount();
    h.view.update(listing([{ name: "src", kind: "dir" }]));
    rowNamed(h.root, "src")!.click();
    h.view.update(listing([{ name: "a.txt", kind: "file" }], "src"));
    rowNamed(h.root, "a.txt")!.click();
    h.view.update(content("hello", "src/a.txt"));

    const listsBefore = h.calls.lists.length;
    const readsBefore = h.calls.reads.length;
    h.view.refresh();
    assert.deepEqual(h.calls.lists.slice(listsBefore), ["", "src"], "the root and the open folder are re-listed");
    assert.deepEqual(h.calls.reads.slice(readsBefore), [["src/a.txt", undefined]], "the open file is re-read once");
  });

  it("handles tree keys and never an Escape listener", () => {
    const h = mount();
    h.view.update(listing([{ name: "a.txt", kind: "file" }, { name: "b.txt", kind: "file" }]));
    const first = rowNamed(h.root, "a.txt")!;
    first.dispatch("keydown", { key: "ArrowDown" });
    assert.equal(h.doc.activeElement, rowNamed(h.root, "b.txt"), "ArrowDown moves to the next visible row");
    rowNamed(h.root, "b.txt")!.dispatch("keydown", { key: "Home" });
    assert.equal(h.doc.activeElement, rowNamed(h.root, "a.txt"));
    rowNamed(h.root, "a.txt")!.dispatch("keydown", { key: "Enter" });
    assert.deepEqual(h.calls.reads, [["a.txt", undefined]], "Enter opens a file");
    rowNamed(h.root, "b.txt")!.dispatch("keydown", { key: "Escape" });
    assert.deepEqual(h.calls.reads, [["a.txt", undefined]], "Escape does nothing here");
  });

  it("Space moves the selection without opening a second file (53-WR-05)", () => {
    const h = mount();
    h.view.update(listing([{ name: "a.txt", kind: "file" }, { name: "b.txt", kind: "file" }]));
    rowNamed(h.root, "a.txt")!.click();
    h.view.update(content("A body", "a.txt"));

    rowNamed(h.root, "b.txt")!.dispatch("keydown", { key: " " });
    assert.equal(rowNamed(h.root, "b.txt")!.getAttribute("aria-selected"), "true", "the highlight moves");
    assert.equal(rowNamed(h.root, "a.txt")!.getAttribute("aria-selected"), null);
    assert.deepEqual(h.calls.reads, [["a.txt", undefined]], "Space never opens a file");
    assert.equal((onlyHint(h.storage) as { selectedPath: string }).selectedPath, "b.txt");
  });

  it("keeps the focused row across a tree re-render (53-WR-04)", () => {
    const h = mount();
    h.view.update(listing([{ name: "a.txt", kind: "file" }, { name: "b.txt", kind: "file" }]));
    rowNamed(h.root, "a.txt")!.dispatch("keydown", { key: "ArrowDown" });
    assert.equal(h.doc.activeElement, rowNamed(h.root, "b.txt"));

    h.view.update(content("hello", "a.txt"));
    assert.equal(h.doc.activeElement, rowNamed(h.root, "b.txt"), "focus survives the content-driven re-render");
  });
});

describe("files view hint (53-03)", () => {
  it("never clobbers a stored hint before a project is bound (53-CR-01)", () => {
    const storage = new Map<string, string>();
    storage.set(FILES_HINT_KEY, `[${encodeFilesHint({
      v: FILES_HINT_VERSION,
      projectId: "project-1",
      selectedPath: "src/main.ts",
      expandedDirs: ["src"],
      wrap: true,
      hidden: true,
      scroll: { treeTop: 0, contentTop: 0, contentLeft: 0 },
      filesWidth: 420,
    })}]`);
    const h = mount({ projectId: null, storage });
    assert.equal(
      (onlyHint(storage) as { projectId: string | null }).projectId,
      "project-1",
      "mounting unbound must not write a default hint over the tab's real one",
    );

    h.view.setProject("project-1");
    const stored = onlyHint(storage) as { projectId: string; wrap: boolean; filesWidth: number };
    assert.equal(stored.projectId, "project-1");
    assert.equal(stored.wrap, true);
    assert.equal(stored.filesWidth, 420);
  });

  it("restores toggles before paint and seeds list plus read requests only", () => {
    const h = mount({
      hint: { selectedPath: "src/main.ts", expandedDirs: ["src"], wrap: true, hidden: true },
    });
    assert.deepEqual(h.calls.lists, ["", "src"], "root and the selected path's ancestor are requested");
    assert.deepEqual(h.calls.reads, [["src/main.ts", undefined]]);
    assert.equal(byId(h.root, "files-wrap-toggle")!.getAttribute("aria-pressed"), "true");
    assert.equal(byId(h.root, "files-hidden-toggle")!.getAttribute("aria-pressed"), "true");
    assert.equal(byId(h.root, "files-content-scroll")!.dataset.wrap, "true");
    assert.equal(byId(h.root, "files-content")!.dataset.outcome, "none", "nothing is populated from the hint");
  });

  it("falls back to a root listing only for a foreign-project hint", () => {
    const h = mount({
      projectId: "project-1",
      hint: { projectId: "project-2", selectedPath: "src/main.ts", expandedDirs: ["src"], wrap: true },
    });
    assert.deepEqual(h.calls.lists, [""]);
    assert.deepEqual(h.calls.reads, []);
    assert.equal(byId(h.root, "files-wrap-toggle")!.getAttribute("aria-pressed"), "false");
  });

  it("drops a stored path whose restore is refused, on both panes", () => {
    const h = mount({ hint: { selectedPath: "gone.ts", expandedDirs: ["gone"] } });
    h.view.update({ t: "files/refused", projectId: "project-1", request: "read", path: "gone.ts", reason: "missing" });
    h.view.update({ t: "files/refused", projectId: "project-1", request: "list", path: "gone", reason: "missing" });
    const stored = onlyHint(h.storage) as { selectedPath: string | null; expandedDirs: string[] };
    assert.equal(stored.selectedPath, null);
    assert.deepEqual(stored.expandedDirs, []);
  });

  it("persists on close and clamps a stored width through the geometry helper", () => {
    const h = mount({ hint: { filesWidth: 480 }, viewportWidth: 900, railWidth: 300 });
    h.view.setOpen(false);
    assert.equal(h.storage.has(FILES_HINT_KEY), true);
    assert.equal((onlyHint(h.storage) as { filesWidth: number }).filesWidth, 344);
  });

  it("renders nothing from the hint until the answers arrive", () => {
    const h = mount({ hint: { selectedPath: "src/main.ts", expandedDirs: ["src"] } });
    assert.deepEqual(rowsOf(h.root), [], "seeded paths are requests, not DOM");
    assert.equal(byId(h.root, "files-content")!.dataset.outcome, "none");
    h.view.update(listing([{ name: "src", kind: "dir" }]));
    assert.equal(rowNamed(h.root, "src")!.getAttribute("aria-expanded"), "true", "the seeded ancestor expands when listed");
  });

  it("writes one hint per gesture, including scroll end and a width change", () => {
    const h = mount();
    h.view.update(listing([{ name: "a.txt", kind: "file" }]));
    byId(h.root, "files-tree")!.scrollTop = 42;
    byId(h.root, "files-content-scroll")!.scrollTop = 120;
    byId(h.root, "files-content-scroll")!.scrollLeft = 7;
    byId(h.root, "files-tree")!.dispatch("scrollend", {});
    assert.deepEqual((onlyHint(h.storage) as { scroll: unknown }).scroll,
      { treeTop: 42, contentTop: 120, contentLeft: 7 });

    assert.equal(h.view.setWidth(9_999, 1440, 300), 884);
    assert.equal((onlyHint(h.storage) as { filesWidth: number }).filesWidth, 884);
  });

  it("restores the hint's scroll offsets after the first render (53-WR-12)", () => {
    const h = mount({ hint: { scroll: { treeTop: 42, contentTop: 120, contentLeft: 7 } } });
    h.view.update(listing([{ name: "a.txt", kind: "file" }]));
    assert.equal(byId(h.root, "files-tree")!.scrollTop, 42);
    assert.equal(byId(h.root, "files-tree")!.scrollLeft, 0, "only the tree top is stored");

    h.view.update(content("a\nb", "a.txt"));
    assert.equal(byId(h.root, "files-content-scroll")!.scrollTop, 120);
    assert.equal(byId(h.root, "files-content-scroll")!.scrollLeft, 7);
  });

  it("keeps a hint's selection while closed and re-reads it on refresh (53-WR-12)", () => {
    const storage = new Map<string, string>();
    storage.set(FILES_HINT_KEY, `[${encodeFilesHint({
      v: FILES_HINT_VERSION,
      projectId: "project-2",
      selectedPath: "a.txt",
      expandedDirs: [],
      wrap: false,
      hidden: false,
      scroll: { treeTop: 0, contentTop: 0, contentLeft: 0 },
      filesWidth: 360,
    })}]`);
    const h = mount({ projectId: null, storage });
    h.view.setProject("project-2");
    assert.equal((onlyHint(storage) as { selectedPath: string | null }).selectedPath, "a.txt");
    assert.deepEqual(h.calls.reads, [], "a closed region issues no read");

    h.view.refresh();
    assert.deepEqual(h.calls.reads, [["a.txt", undefined]], "the first open re-reads the seeded selection");
  });
});


describe("files view project switch (53-05)", () => {
  it("resets tree, content, selection and hint when the project changes", () => {
    const h = mount({ projectId: "project-1" });
    h.view.setOpen(true);
    h.view.update(listing([{ name: "a-only.txt", kind: "file" }]));
    h.view.update(content("alpha", "a-only.txt"));
    assert.notEqual(rowNamed(h.root, "a-only.txt"), undefined);

    const listsBefore = h.calls.lists.length;
    h.view.setProject("project-2");
    assert.deepEqual(rowsOf(h.root), [], "old rows are discarded");
    assert.equal(byId(h.root, "files-content")!.dataset.outcome, "none");
    assert.equal(h.calls.lists.length, listsBefore + 1, "the new project is re-listed once");
    const hints = JSON.parse(h.storage.get(FILES_HINT_KEY)!) as Array<{ projectId: string; selectedPath: string | null }>;
    assert.equal(hints.find(hint => hint.projectId === "project-2")?.selectedPath, null, "the old selection is not taken over");
    assert.equal(hints.find(hint => hint.projectId === "project-1")?.selectedPath, "a-only.txt", "the old project keeps its own");

    h.view.update(listing([{ name: "b-only.txt", kind: "file" }]));
    assert.notEqual(rowNamed(h.root, "b-only.txt"), undefined);
    assert.equal(rowNamed(h.root, "a-only.txt"), undefined);
  });

  it("lists the new project's expanded folders and the selected file's ancestors once", () => {
    const h = mount({ projectId: "project-1" });
    h.view.setOpen(true);
    h.calls.lists.length = 0;
    h.storage.set(FILES_HINT_KEY, `[${encodeFilesHint({
      v: FILES_HINT_VERSION,
      projectId: "project-2",
      selectedPath: "lib/a.ts",
      expandedDirs: ["src", "src/nested", "lib", "src"],
      wrap: false,
      hidden: false,
      scroll: { treeTop: 0, contentTop: 0, contentLeft: 0 },
      filesWidth: 360,
    })}]`);
    h.view.setProject("project-2");
    assert.deepEqual(h.calls.lists, ["", "src", "src/nested", "lib"], "every expanded folder and ancestor exactly once");
    assert.deepEqual(h.calls.reads, [["lib/a.ts", undefined]]);
  });

  it("requests nothing on a project switch while the region is closed", () => {
    const h = mount({ projectId: "project-1" });
    h.calls.lists.length = 0;
    h.storage.set(FILES_HINT_KEY, `[${encodeFilesHint({
      v: FILES_HINT_VERSION,
      projectId: "project-2",
      selectedPath: "lib/a.ts",
      expandedDirs: ["src"],
      wrap: false,
      hidden: false,
      scroll: { treeTop: 0, contentTop: 0, contentLeft: 0 },
      filesWidth: 360,
    })}]`);
    h.view.setProject("project-2");
    assert.deepEqual(h.calls.lists, [], "a closed region lists nothing");
    assert.deepEqual(h.calls.reads, [], "a closed region reads nothing");
  });
});


describe("files view connection loss (F18)", () => {
  it("retries a folder listing lost with the connection after the reconnect", () => {
    const h = mount();
    h.view.update(listing([{ name: "src", kind: "dir" }]));
    assert.deepEqual(h.calls.lists, [""]);

    rowNamed(h.root, "src")!.click();
    assert.deepEqual(h.calls.lists, ["", "src"], "expanding requests the folder once");
    assert.equal(byId(h.root, "files-tree")!.querySelector(".files-tree-note")?.textContent, "Loading folder…");

    h.view.connectionLost();
    h.view.connectionRestored();
    assert.deepEqual(h.calls.lists, ["", "src", "src"], "the lost folder listing is retried on reconnect");

    h.view.update(listing([{ name: "lib", kind: "dir" }], "src"));
    assert.notEqual(rowNamed(h.root, "lib"), undefined, "the folder loads again");
  });

  it("retries a lost root listing after the reconnect", () => {
    const h = mount({ projectId: "project-1" });
    assert.deepEqual(h.calls.lists, [""], "mounting requests the root once");

    h.view.connectionLost();
    h.view.connectionRestored();
    assert.deepEqual(h.calls.lists, ["", ""], "the lost root listing is retried on reconnect");

    h.view.update(listing([{ name: "a.txt", kind: "file" }]));
    assert.notEqual(rowNamed(h.root, "a.txt"), undefined);
  });

  it("does not retry a lost folder listing after the user collapsed that folder", () => {
    const h = mount();
    h.view.update(listing([{ name: "src", kind: "dir" }]));
    rowNamed(h.root, "src")!.click();
    h.view.connectionLost();
    rowNamed(h.root, "src")!.click();
    h.view.connectionRestored();
    assert.deepEqual(h.calls.lists, ["", "src"], "the collapsed folder is not retried");
    rowNamed(h.root, "src")!.click();
    assert.deepEqual(h.calls.lists, ["", "src", "src"], "expanding it again requests it fresh");
  });

  it("retries a file read lost with the connection at the same line exactly once", () => {
    const h = mount();
    h.view.setOpen(true);
    h.view.openFile("src/a.ts", 7);
    assert.deepEqual(h.calls.reads, [["src/a.ts", 7]]);
    assert.equal(textOf(stateOf(h.root)!), "Loading a.ts…");

    h.view.connectionLost();
    h.view.connectionRestored();
    assert.deepEqual(h.calls.reads, [["src/a.ts", 7], ["src/a.ts", 7]], "the lost read is retried with its line");

    h.view.update(content("body", "src/a.ts"));
    h.view.connectionLost();
    h.view.connectionRestored();
    assert.deepEqual(h.calls.reads, [["src/a.ts", 7], ["src/a.ts", 7]], "a shown file is not re-read");
  });

  it("retries only the file asked for last, also when it was asked for offline", () => {
    const h = mount();
    h.view.setOpen(true);
    h.view.openFile("a.ts", 3);
    h.view.connectionLost();
    h.view.openFile("b.ts");
    h.view.connectionRestored();
    assert.deepEqual(h.calls.reads, [["a.ts", 3], ["b.ts", undefined], ["b.ts", undefined]], "the offline request never left the browser");
  });
});
