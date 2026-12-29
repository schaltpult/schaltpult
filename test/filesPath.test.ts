import assert from "node:assert/strict";
import path from "node:path";

import { isContained, validateRelPath } from "../src/files/filesPath.js";
import { isWirePath, MAX_WIRE_PATH_LENGTH } from "../src/files/contract.js";

describe("filesPath.validateRelPath", () => {
  it("accepts the project root and normal relative segments", () => {
    assert.deepEqual(validateRelPath(""), { ok: true, segments: [] });
    assert.deepEqual(validateRelPath("."), { ok: true, segments: [] });
    assert.deepEqual(validateRelPath("./a//b/./c.txt"), { ok: true, segments: ["a", "b", "c.txt"] });
    assert.deepEqual(validateRelPath("a\\b\\c.txt"), { ok: true, segments: ["a", "b", "c.txt"] });
  });

  it("refuses traversal with zero filesystem calls", () => {
    assert.deepEqual(validateRelPath(".."), { ok: false, reason: "outside-project" });
    assert.deepEqual(validateRelPath("a/../b"), { ok: false, reason: "outside-project" });
    assert.deepEqual(validateRelPath("a/.."), { ok: false, reason: "outside-project" });
  });

  it("refuses absolute, drive, UNC, NUL, oversized and trailing forms as malformed", () => {
    for (const raw of ["/abs/path", "C:\\x", "c:/x", "\\\\srv\\share", "a\0b", "a/", "a\\", "x".repeat(1_025)]) {
      assert.deepEqual(validateRelPath(raw), { ok: false, reason: "malformed" }, raw);
    }
  });

  it("refuses non-strings", () => {
    for (const raw of [null, undefined, 42, {}, []]) {
      assert.deepEqual(validateRelPath(raw), { ok: false, reason: "malformed" });
    }
  });
});

describe("filesPath.isContained", () => {
  it("accepts a descendant and refuses the root, siblings and traversal", () => {
    assert.equal(isContained("/srv/project", "/srv/project/a/b.txt"), true);
    assert.equal(isContained("/srv/project", "/srv/project"), false);
    assert.equal(isContained("/srv/project", "/srv/project-other/a.txt"), false);
    assert.equal(isContained("/srv/project", "/srv/project/../secret.txt"), false);
    assert.equal(isContained("/srv/project", "/srv/projectx"), false);
    assert.equal(isContained("/srv/project", "/etc/passwd"), false);
  });

  it("compares Windows paths case-insensitively and rejects drive escapes", () => {
    assert.equal(isContained("C:\\Foo", "c:\\foo\\bar.txt", path.win32), true);
    assert.equal(isContained("C:\\Foo", "C:\\FooBar\\x.txt", path.win32), false);
    assert.equal(isContained("C:\\Foo", "D:\\Foo\\x.txt", path.win32), false);
    assert.equal(isContained("C:\\Foo", "C:\\Foo", path.win32), false);
  });
});

describe("contract.isWirePath", () => {
  it("table: only project-relative, forward-slash, traversal-free paths within the cap pass", () => {
    const max = "a".repeat(MAX_WIRE_PATH_LENGTH);
    const cases: { label: string; value: unknown; expected: boolean }[] = [
      { label: "empty", value: "", expected: false },
      { label: "non-string", value: 42, expected: false },
      { label: "NUL", value: "a\u0000b", expected: false },
      { label: "backslash", value: "a\\b", expected: false },
      { label: "drive", value: "C:/x", expected: false },
      { label: "POSIX absolute", value: "/a", expected: false },
      { label: "trailing slash", value: "a/", expected: false },
      { label: "empty segment", value: "a//b", expected: false },
      { label: "dot segment", value: "a/./b", expected: false },
      { label: "traversal", value: "a/../b", expected: false },
      { label: "at cap", value: max, expected: true },
      { label: "over cap", value: `${max}a`, expected: false },
      { label: "nested path", value: "src/http/client.ts", expected: true },
    ];
    for (const c of cases) assert.equal(isWirePath(c.value), c.expected, c.label);
  });
});
