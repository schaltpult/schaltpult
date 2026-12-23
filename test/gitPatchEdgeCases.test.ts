// F13: valid git patches that the parser used to drop to raw text, plus
// malformed patches that must keep falling back.

import assert from "node:assert/strict";
import { parseGitPatch } from "../src/timeline/gitPatch.js";

const modify = [
  "diff --git /w/x.ts /w/x.ts",
  "--- /w/x.ts",
  "+++ /w/x.ts",
  "@@ -1,2 +1,2 @@",
  "-a",
  "+b",
  " c",
  "",
].join("\n");

describe("git_patch parser edge cases (F13)", () => {
  it("accepts a trailing blank line after a completed hunk", () => {
    const parsed = parseGitPatch(`${modify}\n`);
    assert.ok(parsed.ok, parsed.ok ? "" : parsed.reason);
    assert.equal(parsed.files.length, 1);
    assert.equal(parsed.files[0]!.hunks[0]!.lines.length, 3);
  });

  it("accepts a `-- ` format-patch signature after a completed hunk", () => {
    const parsed = parseGitPatch(`${modify}-- \n2.40\n`);
    assert.ok(parsed.ok, parsed.ok ? "" : parsed.reason);
    assert.equal(parsed.files.length, 1);
    assert.equal(parsed.files[0]!.hunks[0]!.lines.length, 3);
  });

  it("splits unquoted equal-name diff --git headers with spaces", () => {
    const chmod = [
      "diff --git /w/my s.sh /w/my s.sh",
      "old mode 100644",
      "new mode 100755",
      "",
    ].join("\n");
    const parsedChmod = parseGitPatch(chmod);
    assert.ok(parsedChmod.ok, parsedChmod.ok ? "" : parsedChmod.reason);
    assert.equal(parsedChmod.files[0]!.path, "/w/my s.sh");

    const added = [
      "diff --git /w/my file.ts /w/my file.ts",
      "new file mode 100644",
      "index 0000000..e69de29",
      "",
    ].join("\n");
    const parsedAdd = parseGitPatch(added);
    assert.ok(parsedAdd.ok, parsedAdd.ok ? "" : parsedAdd.reason);
    assert.equal(parsedAdd.files[0]!.operation, "add");
    assert.equal(parsedAdd.files[0]!.path, "/w/my file.ts");

    const prefixed = [
      "diff --git a/my file.ts b/my file.ts",
      "old mode 100644",
      "new mode 100755",
      "",
    ].join("\n");
    const parsedPrefixed = parseGitPatch(prefixed);
    assert.ok(parsedPrefixed.ok, parsedPrefixed.ok ? "" : parsedPrefixed.reason);
    assert.equal(parsedPrefixed.files.length, 1);
  });

  it("parses multiple hunks in one file", () => {
    const two = [
      "diff --git /w/x.ts /w/x.ts",
      "--- /w/x.ts",
      "+++ /w/x.ts",
      "@@ -1 +1 @@",
      "-a",
      "+b",
      "@@ -5 +5 @@",
      "-c",
      "+d",
      "",
    ].join("\n");
    const parsed = parseGitPatch(two);
    assert.ok(parsed.ok, parsed.ok ? "" : parsed.reason);
    assert.equal(parsed.files[0]!.hunks.length, 2);
    assert.deepEqual(parsed.files[0]!.hunks[1]!.lines.map((line) => line.text), ["c", "d"]);
  });

  it("still rejects malformed patches instead of truncating them", () => {
    const extraLine = `${modify}+extra\n`;
    assert.equal(parseGitPatch(extraLine).ok, false, "extra hunk line after met counts must reject");

    const unequalSpaceHeader = [
      "diff --git /w/a b /w/a c",
      "old mode 100644",
      "new mode 100755",
      "",
    ].join("\n");
    assert.equal(parseGitPatch(unequalSpaceHeader).ok, false, "unequal names with spaces must reject");

    const shortHunkWithSignature = [
      "diff --git /w/x.ts /w/x.ts",
      "--- /w/x.ts",
      "+++ /w/x.ts",
      "@@ -1,2 +1,2 @@",
      " same",
      "-- ",
      "2.40",
      "",
    ].join("\n");
    assert.equal(parseGitPatch(shortHunkWithSignature).ok, false, "unmet counts still reject");
  });
});
