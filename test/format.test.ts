// D-3/D-5 (task 1E): shared path basename and compact relative time. The
// basename cases pin the both-separator split, including the backslash input
// that the old "/"-only copies in composer/filesView handled differently.

import assert from "node:assert/strict";
import { basename, formatSize, relativeTime } from "../src/util/format.js";
import { shortCwd } from "../src/sessionTree/model.js";

const NOW = 1_000_000_000_000;

describe("format: basename (D-3)", () => {
  it("splits on both separators and returns the final segment verbatim", () => {
    assert.equal(basename("/a/b.ts"), "b.ts");
    assert.equal(basename("C:\\a\\b.ts"), "b.ts");
    assert.equal(basename("a\\b/c"), "c");
    assert.equal(basename("plain"), "plain");
    assert.equal(basename(""), "");
    assert.equal(basename("/a/b/"), "");
    assert.equal(basename("file:///x/y.png"), "y.png");
  });
});

describe("format: shortCwd trailing-separator edge cases (D-3)", () => {
  it("tolerates trailing separators without changing the old results", () => {
    assert.equal(shortCwd("/x/y/"), "y");
    assert.equal(shortCwd("/"), "/");
    assert.equal(shortCwd(""), "");
    assert.equal(shortCwd("C:\\"), "C:");
    assert.equal(shortCwd("a//b"), "b");
  });
});

describe("format: relativeTime boundary table (D-5)", () => {
  it("floors seconds/minutes/hours and clamps future times to just now", () => {
    assert.equal(relativeTime(NOW - 59_000, NOW), "just now");
    assert.equal(relativeTime(NOW - 60_000, NOW), "1m ago");
    assert.equal(relativeTime(NOW - 59 * 60_000, NOW), "59m ago");
    assert.equal(relativeTime(NOW - 60 * 60_000, NOW), "1h ago");
    assert.equal(relativeTime(NOW - 23 * 3_600_000, NOW), "23h ago");
    assert.equal(relativeTime(NOW - 24 * 3_600_000, NOW), "1d ago");
    assert.equal(relativeTime(NOW + 1_000, NOW), "just now");
  });
});

describe("format: formatSize", () => {
  it("never shows 1000 of a unit", () => {
    assert.deepEqual([999, 1000, 999_499, 999_500, 999_999, 1_000_000, 999_999_999].map(formatSize),
      ["999 B", "1.0 kB", "999 kB", "1.0 MB", "1.0 MB", "1.0 MB", "1.0 GB"]);
  });
});
