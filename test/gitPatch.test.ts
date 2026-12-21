// V5 (D8): pure git_patch parser. Every header form the protocol allows is
// covered, plus quoted paths, no-newline markers and malformed input.

import assert from "node:assert/strict";
import { parseGitPatch } from "../src/timeline/gitPatch.js";

const modifyPatch = [
  "diff --git /w/a.txt /w/a.txt",
  "--- /w/a.txt",
  "+++ /w/a.txt",
  "@@ -1,3 +1,3 @@",
  " {",
  '-  "debug": false',
  '+  "debug": true',
  " }",
  "",
].join("\n");

describe("git_patch parser (V5)", () => {
  it("parses one modify section with absolute paths and numbered hunk lines", () => {
    const parsed = parseGitPatch(modifyPatch);
    assert.equal(parsed.ok, true);
    if (!parsed.ok) return;
    assert.equal(parsed.files.length, 1);
    const file = parsed.files[0]!;
    assert.equal(file.path, "/w/a.txt");
    assert.equal(file.operation, "modify");
    assert.equal(file.binary, false);
    assert.equal(file.hunks.length, 1);
    assert.deepEqual(file.hunks[0]!.lines.map((line) => [line.op, line.text]), [
      [" ", "{"],
      ["-", '  "debug": false'],
      ["+", '  "debug": true'],
      [" ", "}"],
    ]);
    assert.deepEqual(file.hunks[0]!.lines.map((line) => line.oldNo ?? null), [1, 2, null, 3]);
    assert.deepEqual(file.hunks[0]!.lines.map((line) => line.newNo ?? null), [1, null, 2, 3]);
  });

  it("parses add and delete sections via /dev/null", () => {
    const add = [
      "diff --git /w/new.txt /w/new.txt",
      "new file mode 100644",
      "--- /dev/null",
      "+++ /w/new.txt",
      "@@ -0,0 +1,2 @@",
      "+a",
      "+b",
      "",
    ].join("\n");
    const parsedAdd = parseGitPatch(add);
    assert.ok(parsedAdd.ok);
    if (parsedAdd.ok) {
      assert.equal(parsedAdd.files[0]!.operation, "add");
      assert.equal(parsedAdd.files[0]!.path, "/w/new.txt");
    }
    const del = [
      "diff --git /w/old.txt /w/old.txt",
      "deleted file mode 100644",
      "--- /w/old.txt",
      "+++ /dev/null",
      "@@ -1,1 +0,0 @@",
      "-gone",
      "",
    ].join("\n");
    const parsedDel = parseGitPatch(del);
    assert.ok(parsedDel.ok);
    if (parsedDel.ok) {
      assert.equal(parsedDel.files[0]!.operation, "delete");
      assert.equal(parsedDel.files[0]!.path, "/w/old.txt");
    }
  });

  it("parses rename and copy headers with absolute paths and no hunks", () => {
    const rename = [
      "diff --git /w/old.txt /w/new.txt",
      "similarity index 100%",
      "rename from /w/old.txt",
      "rename to /w/new.txt",
      "",
    ].join("\n");
    const parsed = parseGitPatch(rename);
    assert.ok(parsed.ok);
    if (parsed.ok) {
      assert.deepEqual(parsed.files[0]!.operation, "move");
      assert.equal(parsed.files[0]!.path, "/w/new.txt");
      assert.equal(parsed.files[0]!.oldPath, "/w/old.txt");
      assert.equal(parsed.files[0]!.hunks.length, 0);
    }
    const copy = [
      "diff --git /w/src.txt /w/copy.txt",
      "copy from /w/src.txt",
      "copy to /w/copy.txt",
      "",
    ].join("\n");
    const parsedCopy = parseGitPatch(copy);
    assert.ok(parsedCopy.ok);
    if (parsedCopy.ok) {
      assert.equal(parsedCopy.files[0]!.operation, "copy");
      assert.equal(parsedCopy.files[0]!.path, "/w/copy.txt");
      assert.equal(parsedCopy.files[0]!.oldPath, "/w/src.txt");
    }
  });

  it("parses multiple sections and binary sections", () => {
    const text = [
      modifyPatch.trimEnd(),
      "diff --git /w/logo.png /w/logo.png",
      "Binary files /w/logo.png and /w/logo.png differ",
      "",
    ].join("\n");
    const parsed = parseGitPatch(text);
    assert.ok(parsed.ok);
    if (!parsed.ok) return;
    assert.equal(parsed.files.length, 2);
    assert.equal(parsed.files[1]!.path, "/w/logo.png");
    assert.equal(parsed.files[1]!.binary, true);
  });

  it("unquotes Git C-style paths, including spaces and octal UTF-8", () => {
    const text = [
      'diff --git "/w/a b.txt" "/w/a c.txt"',
      '--- "/w/a b.txt"',
      '+++ "/w/a c.txt"',
      "@@ -1 +1 @@",
      "-x",
      '+x',
      "",
    ].join("\n");
    const parsed = parseGitPatch(text);
    assert.ok(parsed.ok);
    if (parsed.ok) {
      assert.equal(parsed.files[0]!.operation, "move");
      assert.equal(parsed.files[0]!.oldPath, "/w/a b.txt");
      assert.equal(parsed.files[0]!.path, "/w/a c.txt");
    }
    const octal = [
      'diff --git "/w/caf\\303\\251.txt" "/w/caf\\303\\251.txt"',
      '--- "/w/caf\\303\\251.txt"',
      '+++ "/w/caf\\303\\251.txt"',
      "@@ -1 +1 @@",
      "-a",
      "+b",
      "",
    ].join("\n");
    const parsedOctal = parseGitPatch(octal);
    assert.ok(parsedOctal.ok);
    if (parsedOctal.ok) assert.equal(parsedOctal.files[0]!.path, "/w/café.txt");
  });

  it("marks the no-newline line and preserves CRLF content", () => {
    const text = [
      "diff --git /w/n.txt /w/n.txt",
      "--- /w/n.txt",
      "+++ /w/n.txt",
      "@@ -1,1 +1,1 @@",
      "-old",
      "\\ No newline at end of file",
      "+new",
      "\\ No newline at end of file",
      "",
    ].join("\n");
    const parsed = parseGitPatch(text);
    assert.ok(parsed.ok);
    if (!parsed.ok) return;
    const lines = parsed.files[0]!.hunks[0]!.lines;
    assert.equal(lines[0]!.noNewline, true);
    assert.equal(lines[1]!.noNewline, true);

    const crlf = [
      "diff --git /w/c.txt /w/c.txt",
      "--- /w/c.txt",
      "+++ /w/c.txt",
      "@@ -1,2 +1,2 @@",
      " one\r",
      "-two\r",
      "+three\r",
      "",
    ].join("\n");
    const parsedCrlf = parseGitPatch(crlf);
    assert.ok(parsedCrlf.ok);
    if (parsedCrlf.ok) {
      assert.deepEqual(parsedCrlf.files[0]!.hunks[0]!.lines.map((line) => line.text), ["one\r", "two\r", "three\r"]);
    }
  });

  it("refuses malformed patches instead of rendering a plausible lie", () => {
    assert.equal(parseGitPatch("").ok, false);
    assert.equal(parseGitPatch("not a patch\n").ok, false);
    const wrongCount = [
      "diff --git /w/a.txt /w/a.txt",
      "--- /w/a.txt",
      "+++ /w/a.txt",
      "@@ -1,2 +1,2 @@",
      " same",
      "",
    ].join("\n");
    assert.equal(parseGitPatch(wrongCount).ok, false);
    const badLine = [
      "diff --git /w/a.txt /w/a.txt",
      "--- /w/a.txt",
      "+++ /w/a.txt",
      "@@ -1,1 +1,1 @@",
      "?nope",
      "",
    ].join("\n");
    assert.equal(parseGitPatch(badLine).ok, false);
    const badHeader = "diff --git /w/a.txt /w/a.txt\n@@ nope @@\n";
    assert.equal(parseGitPatch(badHeader).ok, false);
  });
});
