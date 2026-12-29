// Item 16: Files panel DOM — directory chevrons and indentation alignment,
// breadcrumb preview header, tree/preview splitter keyboard + persistence and
// changed-file marks. Driven through the shared fake DOM.

import assert from "node:assert/strict";
import { FILES_TREE_HEIGHT_KEY } from "../src/webapp/filesState.js";
import { textOf } from "./support/fakeDom.js";
import {
  byId,
  filesContent,
  filesListing,
  mountFilesView,
  restoreFilesDocuments,
  rowAt,
  rowNamed,
  rowsOf,
} from "./support/filesViewHarness.js";

describe("files panel tree structure (item 16)", () => {
  afterEach(restoreFilesDocuments);

  it("renders the preview path as a breadcrumb with muted directory segments and a normal file name", () => {
    const h = mountFilesView();
    h.view.update(filesListing([{ name: "src", kind: "dir" }]));
    rowNamed(h.root, "src")!.click();
    h.view.update(filesListing([{ name: "http", kind: "dir" }], "src"));
    rowNamed(h.root, "http")!.click();
    h.view.update(filesListing([{ name: "client.ts", kind: "file" }], "src/http"));
    rowNamed(h.root, "client.ts")!.click();
    h.view.update(filesContent("export const x = 1;\n", "src/http/client.ts"));

    const path = byId(h.root, "files-content-path")!;
    assert.equal(textOf(path), "src/http/client.ts");
    assert.equal(path.title, "src/http/client.ts");
    assert.deepEqual(path.querySelectorAll(".files-crumb-dir").map((node) => node.textContent), ["src", "http"]);
    assert.deepEqual(path.querySelectorAll(".files-crumb-sep").map((node) => node.textContent), ["/", "/"]);
    const file = path.querySelector(".files-crumb-file")!;
    assert.equal(file.textContent, "client.ts");
    // The wrap action stays on the preview header's right side.
    const head = byId(h.root, "files-content-head")!;
    assert.equal(head.querySelector("#files-wrap-toggle") !== undefined, true);
    const actions = head.children.find((child) => child.className === "files-content-actions");
    assert.ok(actions !== undefined, "the preview actions live in their own right-side group");
    assert.equal(actions!.children.some((child) => child.id === "files-wrap-toggle"), true);
    // The line meta stays beside the path.
    assert.equal(byId(h.root, "files-content-line")!.textContent, "");
  });
});

describe("files tree/preview splitter (item 16)", () => {
  afterEach(restoreFilesDocuments);

  it("exposes a horizontal role=separator and resizes with arrows, reset keys and persistence", () => {
    const h = mountFilesView();
    const split = byId(h.root, "files-tree-split")!;
    const pane = byId(h.root, "files-tree-pane")!;
    assert.equal(split.getAttribute("role"), "separator");
    assert.equal(split.getAttribute("aria-orientation"), "horizontal");
    assert.equal(split.getAttribute("aria-label"), "Resize file tree");
    assert.equal(split.getAttribute("aria-valuemin"), "80");
    assert.equal(split.getAttribute("aria-valuenow"), "180");
    assert.equal(pane.style.height, "180px");

    assert.equal(split.dispatch("keydown", { key: "ArrowDown" }), true, "the key is consumed");
    assert.equal(split.getAttribute("aria-valuenow"), "188");
    assert.equal(pane.style.height, "188px");
    assert.equal(h.storage.get(FILES_TREE_HEIGHT_KEY), "188");

    split.dispatch("keydown", { key: "ArrowDown", shiftKey: true });
    assert.equal(split.getAttribute("aria-valuenow"), "220");
    split.dispatch("keydown", { key: "ArrowUp" });
    assert.equal(split.getAttribute("aria-valuenow"), "212");
    const restored = mountFilesView({ storage: h.storage });
    assert.equal(byId(restored.root, "files-tree-pane")!.style.height, "212px", "the persisted height restores on mount");

    split.dispatch("keydown", { key: "Home" });
    assert.equal(split.getAttribute("aria-valuenow"), "180", "reset keys restore the default");
    assert.equal(split.dispatch("keydown", { key: "ArrowLeft" }), false, "other keys are ignored");
  });

  it("drags the splitter with pointer events and persists on release", () => {
    const h = mountFilesView();
    const split = byId(h.root, "files-tree-split")!;
    const pane = byId(h.root, "files-tree-pane")!;
    split.dispatch("pointerdown", { clientY: 100, pointerId: 3 });
    split.dispatch("pointermove", { clientY: 140, pointerId: 3 });
    assert.equal(pane.style.height, "220px");
    assert.equal(split.getAttribute("aria-valuenow"), "220");
    split.dispatch("pointerup", { pointerId: 3 });
    assert.equal(h.storage.get(FILES_TREE_HEIGHT_KEY), "220");
    assert.equal(split.pointerCaptures.length, 0, "pointer capture is released");
  });
});

describe("files panel changed marks (item 16)", () => {
  afterEach(restoreFilesDocuments);

  it("marks changed files with an M badge and their parent directories with a dot", () => {
    const h = mountFilesView();
    h.view.update(filesListing([
      { name: "src", kind: "dir" },
      { name: "README.md", kind: "file" },
    ]));
    h.view.setChangedFiles(["src/http/client.ts", "README.md"]);

    const src = rowAt(h.root, "src")!;
    const dot = src.querySelector(".files-row-dot");
    assert.ok(dot !== undefined, "the parent directory gets a dot");
    assert.equal(dot!.title, "Contains changed files");
    assert.equal(src.getAttribute("aria-label")!.includes("contains changed files"), true);
    const readme = rowAt(h.root, "README.md")!;
    const badge = readme.querySelector(".files-row-badge")!;
    assert.equal(badge.textContent, "M");
    assert.equal(badge.title, "Changed in this conversation");
    assert.equal(readme.getAttribute("aria-label")!.includes("changed in this conversation"), true);

    rowAt(h.root, "src")!.click();
    h.view.update(filesListing([{ name: "http", kind: "dir" }], "src"));
    assert.equal(rowAt(h.root, "src/http")!.querySelector(".files-row-dot") !== undefined, true, "nested parent gets a dot");
    rowAt(h.root, "src/http")!.click();
    h.view.update(filesListing([{ name: "client.ts", kind: "file" }], "src/http"));
    const file = rowAt(h.root, "src/http/client.ts")!;
    assert.equal(file.querySelector(".files-row-badge")!.textContent, "M");
    assert.equal(rowAt(h.root, "README.md")!.querySelector(".files-row-badge")!.title, "Changed in this conversation");

    h.view.setChangedFiles([]);
    assert.equal(rowAt(h.root, "src")!.querySelector(".files-row-dot"), undefined);
    assert.equal(rowAt(h.root, "README.md")!.querySelector(".files-row-badge"), undefined);
    assert.equal(rowsOf(h.root).some((row) => row.querySelector(".files-row-badge") !== undefined), false);
    // Non-project paths are never marked.
    h.view.setChangedFiles(["/etc/passwd", "../outside.ts", "src/../escape.ts"]);
    assert.equal(rowsOf(h.root).some((row) => row.querySelector(".files-row-badge") !== undefined), false);
  });
});

describe("files view openFile (item 16)", () => {
  afterEach(restoreFilesDocuments);

  it("opens the region, expands ancestors, requests the listings and scrolls the requested line", () => {
    const h = mountFilesView();
    h.view.setOpen(false);
    h.view.openFile("src/http/client.ts", 2);
    assert.equal(h.root.hidden, false, "opening a location shows the region");
    assert.deepEqual(h.calls.lists, ["", "src", "src/http"]);
    assert.deepEqual(h.calls.reads, [["src/http/client.ts", 2]]);
    assert.equal(byId(h.root, "files-content-path")!.textContent, "");

    h.view.update(filesListing([{ name: "src", kind: "dir" }]));
    h.view.update(filesListing([{ name: "http", kind: "dir" }], "src"));
    h.view.update(filesListing([{ name: "client.ts", kind: "file" }], "src/http"));
    assert.equal(rowAt(h.root, "src")!.getAttribute("aria-expanded"), "true");
    assert.equal(rowAt(h.root, "src/http/client.ts")!.getAttribute("aria-selected"), "true");
    h.view.update(filesContent("a\nb\nc\n", "src/http/client.ts"));
    const marker = byId(h.root, "files-content")!.querySelectorAll(".files-line")
      .filter((node) => node.dataset.requested === "true");
    assert.equal(marker.length, 1);
    assert.equal(marker[0]!.textContent, "b");
    assert.deepEqual(marker[0]!.scrollCalls, [{ block: "center" }]);
    assert.equal(byId(h.root, "files-content-line")!.textContent, "Line 2");
    assert.equal(byId(h.root, "files-announcer")!.textContent, "Opened client.ts at line 2.");
  });

  it("ignores a traversing or absolute path", () => {
    const h = mountFilesView();
    h.view.openFile("../escape.ts", 1);
    h.view.openFile("/etc/passwd", 1);
    assert.deepEqual(h.calls.reads, []);
    assert.deepEqual(h.calls.lists, [""]);
  });
});
