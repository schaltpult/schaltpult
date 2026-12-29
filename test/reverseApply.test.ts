// V5 (D8): exact reverse application. The native Review diff is offered only
// when the hunks match the file on disk and the reconstructed old text
// forward-applies to the same file; every mismatch is a refusal.

import assert from "node:assert/strict";
import { parseGitPatch } from "../src/timeline/gitPatch.js";
import { reverseApplyFile } from "../src/timeline/reverseApply.js";

function fileOf(text: string) {
  const parsed = parseGitPatch(text);
  assert.ok(parsed.ok, "fixture parses");
  return parsed.files[0]!;
}

const modify = [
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

describe("reverse apply of a git_patch file (V5)", () => {
  it("reconstructs the old text byte-for-byte", () => {
    const out = reverseApplyFile(fileOf(modify), '{\n  "debug": true\n}\n');
    assert.deepEqual(out, { ok: true, oldText: '{\n  "debug": false\n}\n' });
  });

  it("keeps CRLF line endings and a no-newline-at-end file exact", () => {
    const crlfPatch = [
      "diff --git /w/c.txt /w/c.txt",
      "--- /w/c.txt",
      "+++ /w/c.txt",
      "@@ -1,3 +1,3 @@",
      " {\r",
      '-  "debug": false\r',
      '+  "debug": true\r',
      " }\r",
      "",
    ].join("\n");
    const crlfNew = '{\r\n  "debug": true\r\n}\r\n';
    const crlf = reverseApplyFile(fileOf(crlfPatch), crlfNew);
    assert.deepEqual(crlf, { ok: true, oldText: '{\r\n  "debug": false\r\n}\r\n' });

    const noNewlinePatch = [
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
    assert.deepEqual(reverseApplyFile(fileOf(noNewlinePatch), "new"), { ok: true, oldText: "old" });
  });

  it("reconstructs an unchanged tail after the last hunk", () => {
    const patch = [
      "diff --git /w/t.txt /w/t.txt",
      "--- /w/t.txt",
      "+++ /w/t.txt",
      "@@ -1,1 +1,1 @@",
      "-a",
      "+b",
      "",
    ].join("\n");
    const out = reverseApplyFile(fileOf(patch), "b\nc\nd\n");
    assert.deepEqual(out, { ok: true, oldText: "a\nc\nd\n" });
  });

  it("refuses a mismatch, an add/delete, and overlapping hunks", () => {
    const file = fileOf(modify);
    const mismatch = reverseApplyFile(file, 'X\n  "debug": true\n}\n');
    assert.equal(mismatch.ok, false);
    const changed = reverseApplyFile(file, '{\n  "debug": false\n}\n');
    assert.equal(changed.ok, false);
    const add = fileOf([
      "diff --git /w/new.txt /w/new.txt",
      "--- /dev/null",
      "+++ /w/new.txt",
      "@@ -0,0 +1,1 @@",
      "+x",
      "",
    ].join("\n"));
    assert.equal(reverseApplyFile(add, "x\n").ok, false);

    const overlap = fileOf([
      "diff --git /w/o.txt /w/o.txt",
      "--- /w/o.txt",
      "+++ /w/o.txt",
      "@@ -1,1 +2,1 @@",
      "-a",
      "+b",
      "@@ -1,1 +1,1 @@",
      "-c",
      "+d",
      "",
    ].join("\n"));
    assert.equal(reverseApplyFile(overlap, "d\nb\n").ok, false);
  });

  it("refuses a hunk that starts past the file", () => {
    const out = reverseApplyFile(fileOf(modify), "{\n");
    assert.equal(out.ok, false);
  });

  it("places zero-context hunks after the line their empty range names", () => {
    const head = ["diff --git /w/z.txt /w/z.txt", "--- /w/z.txt", "+++ /w/z.txt"];
    const removal = fileOf([...head, "@@ -2 +1,0 @@", "-b", ""].join("\n"));
    assert.deepEqual(reverseApplyFile(removal, "a\nc\n"), { ok: true, oldText: "a\nb\nc\n" });
    const insertion = fileOf([...head, "@@ -1,0 +2 @@", "+b", ""].join("\n"));
    assert.deepEqual(reverseApplyFile(insertion, "a\nb\nc\n"), { ok: true, oldText: "a\nc\n" });
    const emptied = fileOf([...head, "@@ -1,2 +0,0 @@", "-a", "-b", ""].join("\n"));
    assert.deepEqual(reverseApplyFile(emptied, ""), { ok: true, oldText: "a\nb\n" });
  });

  it("keeps the old text when a zero-count new range deletes the last no-newline line", () => {
    const head = ["diff --git /w/e.txt /w/e.txt", "--- /w/e.txt", "+++ /w/e.txt"];
    const deleted = fileOf([...head, "@@ -3 +2,0 @@", "-c", "\\ No newline at end of file", ""].join("\n"));
    assert.deepEqual(reverseApplyFile(deleted, "a\nb\n"), { ok: true, oldText: "a\nb\nc" });
  });

  it("keeps the old trailing newline when a zero-count old range appends a no-newline line", () => {
    const head = ["diff --git /w/e.txt /w/e.txt", "--- /w/e.txt", "+++ /w/e.txt"];
    const appended = fileOf([...head, "@@ -3,0 +4 @@", "+d", "\\ No newline at end of file", ""].join("\n"));
    assert.deepEqual(reverseApplyFile(appended, "a\nb\nc\nd"), { ok: true, oldText: "a\nb\nc\n" });
  });

  it("handles zero-count hunks at EOF when a file becomes empty or starts empty", () => {
    const head = ["diff --git /w/e.txt /w/e.txt", "--- /w/e.txt", "+++ /w/e.txt"];
    const emptiedNoNewline = fileOf([...head, "@@ -1,3 +0,0 @@", "-a", "-b", "-c", "\\ No newline at end of file", ""].join("\n"));
    assert.deepEqual(reverseApplyFile(emptiedNoNewline, ""), { ok: true, oldText: "a\nb\nc" });
    const fromEmpty = fileOf([...head, "@@ -0,0 +1 @@", "+a", "\\ No newline at end of file", ""].join("\n"));
    assert.deepEqual(reverseApplyFile(fromEmpty, "a"), { ok: true, oldText: "" });
    const fromEmptyNewline = fileOf([...head, "@@ -0,0 +1 @@", "+a", ""].join("\n"));
    assert.deepEqual(reverseApplyFile(fromEmptyNewline, "a\n"), { ok: true, oldText: "" });
  });
});
