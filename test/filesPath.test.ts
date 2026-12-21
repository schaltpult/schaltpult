import assert from "node:assert/strict";
import path from "node:path";

import { isContained, validateRelPath } from "../src/server/filesPath.js";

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
