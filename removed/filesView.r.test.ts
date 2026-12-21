// Extracted from ./filesView.test.ts by scripts/extract-r-tests.mjs — R-bucket tests only.
// Review, then: node scripts/test-tiers.mjs archive --bucket R
// 53-03 (FILE-01/FILE-04): the inert Files tree and viewer, driven through the
// shared fake DOM. Every host string is textContent; no innerHTML, no href/src,
// no document surface — the tests assert node shape, exact copy and one marker.

import assert from "node:assert/strict";
import { FILES_HINT_KEY, FILES_HINT_VERSION, type FilesRefusal } from "../src/files/contract.js";
import { encodeFilesHint } from "../src/webapp/filesState.js";
import { createFilesView, type FilesFrame, type FilesView, type FilesViewHandlers } from "../src/webapp/filesView.js";
import { minimalContext, type Element as FakeElement } from "./support/fakeDom.js";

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
    storage.set(FILES_HINT_KEY, encodeFilesHint({
      v: FILES_HINT_VERSION,
      projectId,
      selectedPath: null,
      expandedDirs: [],
      wrap: false,
      hidden: false,
      scroll: { treeTop: 0, contentTop: 0, contentLeft: 0 },
      filesWidth: 360,
      ...options.hint,
    }));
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

function listing(entries: Array<{ name: string; kind: "dir" | "file"; symlink?: boolean; linkTarget?: "inside" | "outside" | "missing" }>, path = ""): FilesFrame {
  return { t: "files/listing", projectId: "project-1", path, entries: entries.map((entry) => ({ symlink: false, ...entry })) };
}

function content(text: string, path = "a.txt"): FilesFrame {
  return { t: "files/content", projectId: "project-1", path, text, lineCount: text.split("\n").length };
}

describe("files view tree (53-03)", () => {

  it("renders the documented empty, hidden-only and no-project tree states", () => {
    const h = mount();
    assert.equal(treeState(h.root).querySelector(".files-state-body")!.textContent, "Loading folder…", "the first listing is in flight");
    h.view.update(listing([]));
    assert.equal(treeState(h.root).hidden, false);
    assert.equal(treeState(h.root).querySelector(".files-state-heading")!.textContent, "Empty folder");
    assert.equal(treeState(h.root).querySelector(".files-state-body")!.textContent, "This folder has no entries.");

    h.view.update(listing([{ name: ".git", kind: "dir" }]));
    assert.equal(treeState(h.root).querySelector(".files-state-heading")!.textContent, "No visible entries");
    assert.equal(treeState(h.root).querySelector(".files-state-body")!.textContent, "This folder contains only hidden entries. Choose Show hidden to include them.");
  });
});

describe("files view content (53-03)", () => {

  it("renders an empty file as one empty line with gutter Line 1", () => {
    const h = mount();
    h.view.update(content("", "empty.txt"));
    assert.equal(byId(h.root, "files-content")!.querySelector(".files-gutter")!.textContent, "1");
    assert.equal(contentBody(h.root).textContent, "");
    assert.equal(contentBody(h.root).children.length, 0);
  });

  it("renders every documented refusal heading and body with its machine outcome", () => {
    const cases: Array<[FilesRefusal, string, string]> = [
      ["missing", "File not found", "gone.txt is no longer in this project."],
      ["unreadable", "Cannot read this file", "The file could not be read. It may have been removed or its permissions changed."],
      ["binary", "Binary file", "This file is not shown because it contains binary data."],
      ["unsupported-encoding", "Unsupported encoding", "This file is not valid UTF-8 text, so it is not shown."],
      ["too-large", "File too large", "This file is larger than 1 MiB and is not shown."],
      ["too-many-lines", "File too long", "This file has more than 20,000 lines and is not shown."],
      ["outside-project", "Outside project", "This location is outside the selected project and cannot be opened."],
      ["unavailable", "Files unavailable", "The server did not answer the file request. Try Refresh files."],
    ];
    for (const [reason, heading, body] of cases) {
      const h = mount();
      h.view.update({ t: "files/refused", projectId: "project-1", request: "read", path: "gone.txt", reason });
      const state = stateOf(h.root)!;
      assert.equal(state.querySelector(".files-state-heading")!.textContent, heading, reason);
      assert.equal(state.querySelector(".files-state-body")!.textContent, body, reason);
      assert.equal(byId(h.root, "files-content")!.dataset.outcome, reason);
    }
  });
});

describe("files view controls (53-03)", () => {

  it("focuses the opened row, else the first row, else Refresh files", () => {
    const h = mount();
    h.view.update(listing([{ name: "a.txt", kind: "file" }, { name: "b.txt", kind: "file" }]));
    rowNamed(h.root, "b.txt")!.click();
    h.view.focus();
    assert.equal(h.doc.activeElement, rowNamed(h.root, "b.txt"));
  });
});
