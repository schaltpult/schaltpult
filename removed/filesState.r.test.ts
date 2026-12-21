// Extracted from ./filesState.test.ts by scripts/extract-r-tests.mjs — R-bucket tests only.
// Review, then: node scripts/test-tiers.mjs archive --bucket R
// 53-03 (FILE-01/FILE-04): pure Files navigation state — untrusted hint decode,
// geometry clamps, tree ordering/filtering, expansion toggles and line slicing.
// No DOM, no storage, no transport: every input is data and every output is a value.

import assert from "node:assert/strict";
import { decodeFilesHint, lineSlice, type FilesHint } from "../src/webapp/filesState.js";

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

  it("caps an oversized expanded list back to the defaults", () => {
    const expandedDirs = Array.from({ length: 201 }, (_, index) => `dir-${index}`);
    assert.deepEqual(decodeFilesHint(JSON.stringify({ ...DEFAULT_HINT, expandedDirs }), "project-1"), DEFAULT_HINT);
  });
});

describe("line slice (53-03)", () => {

  it("treats an empty file as one empty line", () => {
    assert.deepEqual(lineSlice("", 1), { before: "", mark: "", after: "", lineCount: 1 });
    assert.deepEqual(lineSlice("", 2), { before: "", mark: null, after: "", lineCount: 1 });
  });
});
