// Item 16: pure path resolution over page-held tool data — project-relative
// paths for locations, diff blocks and changed-file marks. No DOM, no hosts.

import assert from "node:assert/strict";
import {
  changedPathsFromItems, permissionLocationsOf, resolveProjectPath, toolCwdOf, toolLocationsOf,
} from "../src/files/toolPaths.js";

describe("project path resolution (item 16)", () => {
  it("resolves absolute and relative paths inside the project to wire paths", () => {
    assert.deepEqual(resolveProjectPath("/work/proj/src/a.ts", "/work/proj"), { ok: true, path: "src/a.ts" });
    assert.deepEqual(resolveProjectPath("src/a.ts", "/work/proj"), { ok: true, path: "src/a.ts" });
    assert.deepEqual(resolveProjectPath("./src//a.ts", "/work/proj"), { ok: true, path: "src/a.ts" });
    assert.deepEqual(resolveProjectPath("/work/proj/src/../a.ts", "/work/proj"), { ok: true, path: "a.ts" });
    assert.deepEqual(resolveProjectPath("notes.txt", "/work/proj", "/work/proj/late"), { ok: true, path: "late/notes.txt" });
    assert.deepEqual(resolveProjectPath("/work/proj/a.ts", "/work/proj/"), { ok: true, path: "a.ts" });
  });

  it("refuses outside, root, escaping and malformed paths", () => {
    assert.deepEqual(resolveProjectPath("/etc/passwd", "/work/proj"), { ok: false, reason: "outside" });
    assert.deepEqual(resolveProjectPath("/work/proj-x/a.ts", "/work/proj"), { ok: false, reason: "outside" });
    assert.deepEqual(resolveProjectPath("/work/proj", "/work/proj"), { ok: false, reason: "outside" });
    assert.deepEqual(resolveProjectPath("../other/a.ts", "/work/proj"), { ok: false, reason: "outside" });
    assert.deepEqual(resolveProjectPath("~/a.ts", "/work/proj"), { ok: false, reason: "outside" });
    assert.deepEqual(resolveProjectPath("", "/work/proj"), { ok: false, reason: "invalid" });
    assert.deepEqual(resolveProjectPath("a\u0000b", "/work/proj"), { ok: false, reason: "invalid" });
    assert.deepEqual(resolveProjectPath("/work/proj/a.ts", ""), { ok: false, reason: "invalid" });
  });

  it("handles windows drive paths case-insensitively for containment", () => {
    assert.deepEqual(resolveProjectPath("C:\\Work\\Proj\\src\\a.ts", "c:/work/proj"), { ok: true, path: "src/a.ts" });
    assert.deepEqual(resolveProjectPath("D:\\other\\a.ts", "C:\\work\\proj"), { ok: false, reason: "outside" });
    assert.deepEqual(resolveProjectPath("src\\a.ts", "C:\\work\\proj"), { ok: true, path: "src/a.ts" });
  });

  it("resolves paths under a filesystem or drive root, keeping other drives outside", () => {
    assert.deepEqual(resolveProjectPath("/a.ts", "/"), { ok: true, path: "a.ts" });
    assert.deepEqual(resolveProjectPath("a.ts", "/"), { ok: true, path: "a.ts" });
    assert.deepEqual(resolveProjectPath("C:/a.ts", "C:/"), { ok: true, path: "a.ts" });
    assert.deepEqual(resolveProjectPath("a.ts", "C:/"), { ok: true, path: "a.ts" });
    assert.deepEqual(resolveProjectPath("D:/x", "C:/"), { ok: false, reason: "outside" });
    assert.deepEqual(resolveProjectPath("/a.ts", "C:/"), { ok: false, reason: "outside" });
    // Lowercasing "İ" makes the prefix longer; the relative path is cut from the original.
    assert.deepEqual(resolveProjectPath("C:/İ/abc.ts", "C:/İ"), { ok: true, path: "abc.ts" });
    assert.deepEqual(changedPathsFromItems([{ type: "tool", kind: "edit", locations: [{ path: "/a.ts" }] }], "/"), ["a.ts"]);
  });
});

describe("tool path extraction (item 16)", () => {
  it("reads bounded locations and drops malformed entries", () => {
    assert.deepEqual(toolLocationsOf({
      locations: [{ path: "a.ts", line: 2 }, { path: "b.ts", line: 0 }, { path: "" }, "nope"],
    }), [{ path: "a.ts", line: 2 }, { path: "b.ts" }]);
    assert.deepEqual(permissionLocationsOf({ locations: [{ path: "/ws/a.ts", line: 12 }] }), [{ path: "/ws/a.ts", line: 12 }]);
    assert.deepEqual(toolLocationsOf(null), []);
  });

  it("derives sorted unique project paths from edit-kind locations and diff paths", () => {
    const items = [
      {
        type: "tool", kind: "edit",
        locations: [{ path: "/work/proj/src/a.ts", line: 3 }, { path: "/outside/x.ts" }],
        diffs: [
          { path: "/work/proj/src/a.ts" },
          { path: "src/http/client.ts", files: [{ path: "src/extra.ts" }], changes: [{ path: "src/change.ts" }] },
        ],
      },
      { type: "tool", kind: "edit", diffs: [{ path: "b.ts" }] },
      { type: "tool", kind: "read", locations: [{ path: "ignored.ts" }], diffs: [{ path: "ignored2.ts" }] },
      { type: "agent", id: "a" },
    ];
    assert.deepEqual(changedPathsFromItems(items, "/work/proj"), [
      "b.ts", "src/a.ts", "src/change.ts", "src/extra.ts", "src/http/client.ts",
    ]);
  });

  it("reads bounded receipt cwds and resolves each edit row against its own base", () => {
    assert.equal(toolCwdOf({ receiptCwd: "/work/proj/a" }), "/work/proj/a");
    assert.equal(toolCwdOf({ receiptCwd: "" }), undefined);
    assert.equal(toolCwdOf({ receiptCwd: "x".repeat(4097) }), undefined);
    assert.equal(toolCwdOf({ receiptCwd: "/work/\u0000/x" }), undefined);
    assert.equal(toolCwdOf({ receiptCwd: 42 }), undefined);
    assert.equal(toolCwdOf(null), undefined);

    const items = [
      { type: "tool", kind: "edit", receiptCwd: "/work/proj/a", locations: [{ path: "x.ts" }], diffs: [{ path: "d.ts" }] },
      { type: "tool", kind: "edit", receiptCwd: "/work/proj/b", diffs: [{ path: "x.ts" }] },
      { type: "tool", kind: "edit", receiptCwd: "/other", diffs: [{ path: "x.ts" }] },
      { type: "tool", kind: "edit", diffs: [{ path: "root.ts" }] },
    ];
    assert.deepEqual(changedPathsFromItems(items, "/work/proj", item => toolCwdOf(item)), [
      "a/d.ts", "a/x.ts", "b/x.ts", "root.ts",
    ]);
    assert.deepEqual(changedPathsFromItems(items, "/work/proj", item => toolCwdOf(item) ?? "/work/proj/current"), [
      "a/d.ts", "a/x.ts", "b/x.ts", "current/root.ts",
    ]);
  });

  it("resolves relative diff paths against a child cwd and returns nothing without a root", () => {
    const items = [{ type: "tool", kind: "edit", diffs: [{ path: "notes.txt" }] }];
    assert.deepEqual(changedPathsFromItems(items, "/work/proj", "/work/proj/late"), ["late/notes.txt"]);
    assert.deepEqual(changedPathsFromItems(items, null), []);
    assert.deepEqual(changedPathsFromItems(items, ""), []);
  });
});
