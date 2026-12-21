// 53-03 (FILE-01/FILE-04): pure Files navigation state — untrusted hint decode,
// geometry clamps, tree ordering/filtering, expansion toggles and line slicing.
// No DOM, no storage, no transport: every input is data and every output is a value.

import assert from "node:assert/strict";
import {
  clampFilesWidth, decodeFilesHint, encodeFilesHint, filesLayoutMode, lineSlice,
  sortEntries, stepFiles, toggleExpanded, visibleEntries,
  type FilesHint,
} from "../src/webapp/filesState.js";
import type { FilesEntryView } from "../src/files/contract.js";

const DEFAULT_HINT: FilesHint = {
  v: 1,
  projectId: "project-1",
  selectedPath: null,
  expandedDirs: [],
  wrap: false,
  hidden: false,
  scroll: { treeTop: 0, contentTop: 0, contentLeft: 0 },
  filesWidth: 360,
};

describe("files hint (53-03)", () => {
  it("falls back to every default for absent, unparsable and foreign hints", () => {
    assert.deepEqual(decodeFilesHint(null, "project-1"), DEFAULT_HINT);
    assert.deepEqual(decodeFilesHint("", "project-1"), DEFAULT_HINT);
    assert.deepEqual(decodeFilesHint("{not json", "project-1"), DEFAULT_HINT);
    assert.deepEqual(decodeFilesHint("[]", "project-1"), DEFAULT_HINT);
    assert.deepEqual(decodeFilesHint(JSON.stringify({ ...DEFAULT_HINT, v: 2 }), "project-1"), DEFAULT_HINT);
    assert.deepEqual(decodeFilesHint(JSON.stringify({ ...DEFAULT_HINT, v: "1" }), "project-1"), DEFAULT_HINT);
    assert.deepEqual(decodeFilesHint(JSON.stringify({ ...DEFAULT_HINT, projectId: "project-2" }), "project-1"), DEFAULT_HINT);
    assert.deepEqual(decodeFilesHint(JSON.stringify({ ...DEFAULT_HINT, selectedPath: 7 }), "project-1"), DEFAULT_HINT);
    assert.deepEqual(decodeFilesHint(JSON.stringify({ ...DEFAULT_HINT, expandedDirs: "src" }), "project-1"), DEFAULT_HINT);
    assert.deepEqual(decodeFilesHint(JSON.stringify({ ...DEFAULT_HINT, wrap: "yes" }), "project-1"), DEFAULT_HINT);
    assert.deepEqual(decodeFilesHint(JSON.stringify({ ...DEFAULT_HINT, filesWidth: "wide" }), "project-1"), DEFAULT_HINT);
    assert.deepEqual(decodeFilesHint(JSON.stringify({ ...DEFAULT_HINT, filesWidth: 99_999 }), "project-1"), DEFAULT_HINT);
  });

  it("drops absolute, traversing and foreign-shaped paths instead of trusting them", () => {
    for (const bad of ["/etc/passwd", "\\server\\share", "C:\\windows", "C:/windows", "a/../b", "..", ".", "a\\..\\b", "bad\u0000name"]) {
      const decoded = decodeFilesHint(JSON.stringify({
        ...DEFAULT_HINT,
        selectedPath: bad,
        expandedDirs: [bad, "src"],
      }), "project-1");
      assert.equal(decoded.selectedPath, null, `selectedPath ${JSON.stringify(bad)} is rejected`);
      assert.deepEqual(decoded.expandedDirs, ["src"], `expandedDirs entry ${JSON.stringify(bad)} is dropped`);
    }
  });

  it("decodes a stored hint and round-trips through encodeFilesHint", () => {
    const stored: FilesHint = {
      v: 1,
      projectId: "project-1",
      selectedPath: "src/app/main.ts",
      expandedDirs: ["src", "src/app"],
      wrap: true,
      hidden: true,
      scroll: { treeTop: 12, contentTop: 240, contentLeft: 8 },
      filesWidth: 420,
    };
    const decoded = decodeFilesHint(encodeFilesHint(stored), "project-1");
    assert.deepEqual(decoded, stored);
    assert.deepEqual(JSON.parse(encodeFilesHint(stored)), {
      v: 1,
      projectId: "project-1",
      selectedPath: "src/app/main.ts",
      expandedDirs: ["src", "src/app"],
      wrap: true,
      hidden: true,
      scroll: { treeTop: 12, contentTop: 240, contentLeft: 8 },
      filesWidth: 420,
    });
  });

  it("never encodes file content or an absolute path", () => {
    const raw = encodeFilesHint({
      ...DEFAULT_HINT,
      selectedPath: "/etc/passwd",
      expandedDirs: ["/root", "src"],
      // A caller cannot smuggle an extra field through: encode owns the key set.
      ...({ text: "secret file body" } as object),
    });
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    assert.deepEqual(Object.keys(parsed).sort(), ["expandedDirs", "filesWidth", "hidden", "projectId", "scroll", "selectedPath", "v", "wrap"]);
    assert.equal(parsed.selectedPath, null);
    assert.deepEqual(parsed.expandedDirs, ["src"]);
    assert.equal(raw.includes("secret file body"), false);
  });
});

describe("files geometry (53-03)", () => {
  it("clamps the files column against the viewport at the UI-SPEC numbers", () => {
    assert.equal(clampFilesWidth(360, 1440, 300), 360);
    assert.equal(clampFilesWidth(9_999, 1440, 300), 884, "1440/300 leaves Chat its 240px");
    assert.equal(clampFilesWidth(9_999, 4000, 300), 1600, "a very wide viewport hits the hard cap");
    assert.equal(clampFilesWidth(360, 900, 300), 344, "900/300 yields 344");
    assert.equal(clampFilesWidth(100, 900, 300), 240);
    assert.equal(clampFilesWidth(Number.NaN, 1440, 300), 360, "non-finite falls back to the default");
    assert.equal(clampFilesWidth(Number.NaN, 900, 300), 344, "the default is itself clamped");
  });

  it("derives closed, column and takeover from one rule", () => {
    assert.equal(filesLayoutMode(false, 1440, 300), "closed");
    assert.equal(filesLayoutMode(true, 1440, 300), "column");
    assert.equal(filesLayoutMode(true, 900, 300), "column");
    assert.equal(filesLayoutMode(true, 700, 300), "takeover");
    assert.equal(filesLayoutMode(true, 735, 240), "takeover", "one pixel short of 240 + 240 + 8 + 8 + 240");
    assert.equal(filesLayoutMode(true, 736, 240), "column", "exactly 240 + 240 + 8 + 8 + 240 still fits");
  });

  it("steps the files width by 8px and 32px and resets to 360", () => {
    assert.equal(stepFiles(300, "ArrowLeft", false), 308, "ArrowLeft grows Files");
    assert.equal(stepFiles(300, "ArrowRight", false), 292);
    assert.equal(stepFiles(300, "ArrowLeft", true), 332);
    assert.equal(stepFiles(1590, "ArrowLeft", true), 1600);
    assert.equal(stepFiles(250, "ArrowRight", true), 240);
    for (const key of ["Home", "End", "Enter", " "]) assert.equal(stepFiles(420, key, false), 360);
    assert.equal(stepFiles(420, "Tab", false), 420);
  });
});

describe("files tree ordering (53-03)", () => {
  const entry = (name: string, kind: "dir" | "file", extra: Partial<FilesEntryView> = {}): FilesEntryView => ({ name, kind, symlink: false, ...extra });

  it("sorts directories before files, case-insensitively, with a raw-name tiebreak", () => {
    const sorted = sortEntries([
      entry("b.txt", "file"),
      entry("A", "dir"),
      entry("a.txt", "file"),
      entry("C", "dir"),
      entry("a", "dir"),
    ]);
    assert.deepEqual(sorted.map((row) => row.name), ["A", "a", "C", "a.txt", "b.txt"]);
    assert.deepEqual(sorted.map((row) => row.kind), ["dir", "dir", "dir", "file", "file"]);
  });

  it("leaves the input array untouched", () => {
    const input = [entry("z", "file"), entry("a", "dir")];
    const sorted = sortEntries(input);
    assert.deepEqual(input.map((row) => row.name), ["z", "a"]);
    assert.notEqual(sorted, input);
  });

  it("filters hidden names at render time only", () => {
    const entries = [entry(".git", "dir"), entry("src", "dir"), entry(".env", "file")];
    assert.deepEqual(visibleEntries(entries, false).map((row) => row.name), ["src"]);
    assert.deepEqual(visibleEntries(entries, true).map((row) => row.name), [".git", "src", ".env"]);
    assert.deepEqual(entries.map((row) => row.name), [".git", "src", ".env"], "the listed set is unchanged");
  });

  it("toggles exactly one expanded path and caps the set at 200", () => {
    assert.deepEqual(toggleExpanded([], "src"), ["src"]);
    assert.deepEqual(toggleExpanded(["src"], "src"), []);
    assert.deepEqual(toggleExpanded(["a"], "b"), ["a", "b"]);
    const full = Array.from({ length: 200 }, (_, index) => `dir-${index}`);
    assert.deepEqual(toggleExpanded(full, "extra"), full, "the cap refuses a 201st path");
    assert.deepEqual(toggleExpanded(full, "dir-3"), full.filter((path) => path !== "dir-3"), "collapsing still works at the cap");
  });
});

describe("line slice (53-03)", () => {
  it("splits a body around the requested line", () => {
    assert.deepEqual(lineSlice("a\nb\nc", 2), { before: "a\n", mark: "b", after: "\nc", lineCount: 3 });
    assert.deepEqual(lineSlice("a\nb", 1), { before: "", mark: "a", after: "\nb", lineCount: 2 });
    assert.deepEqual(lineSlice("a\nb", 2), { before: "a\n", mark: "b", after: "", lineCount: 2 });
  });

  it("reports a line past the end with no mark", () => {
    assert.deepEqual(lineSlice("a\nb", 3), { before: "a\nb", mark: null, after: "", lineCount: 2 });
    assert.deepEqual(lineSlice("a", 0), { before: "a", mark: null, after: "", lineCount: 1 });
  });

  it("counts a trailing newline as a final empty line", () => {
    assert.deepEqual(lineSlice("a\n", 2), { before: "a\n", mark: "", after: "", lineCount: 2 });
  });
});
