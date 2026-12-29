// Pure lexical path primitives shared by agent path resolution and tool path
// resolution; table tests over UNC, drive, mixed separators and floor behavior.

import assert from "node:assert/strict";
import { driveOf, isDrivePath, isUncPath, splitSegments } from "../src/util/pathLexical.js";
import { detectPathFamily, resolveAgentPath } from "../src/util/pathFamily.js";
import { resolveProjectPath } from "../src/files/toolPaths.js";

describe("path lexical primitives", () => {
  it("splitSegments drops empty and dot segments on either separator and keeps ..", () => {
    const cases: { label: string; input: string; expected: string[] }[] = [
      { label: "empty", input: "", expected: [] },
      { label: "mixed separators", input: "a\\b//c", expected: ["a", "b", "c"] },
      { label: "dots", input: "./a/./b", expected: ["a", "b"] },
      { label: "traversal kept", input: "a/../b", expected: ["a", "..", "b"] },
      { label: "trailing separator", input: "a/b/", expected: ["a", "b"] },
      { label: "leading separator", input: "/a//b", expected: ["a", "b"] },
    ];
    for (const c of cases) assert.deepEqual(splitSegments(c.input), c.expected, c.label);
  });

  it("driveOf and isDrivePath recognize drive prefixes only", () => {
    const cases: { label: string; input: string; drive: string | null; isDrive: boolean }[] = [
      { label: "posix", input: "/usr/bin", drive: null, isDrive: false },
      { label: "unc", input: "\\\\srv\\share", drive: null, isDrive: false },
      { label: "drive slash", input: "C:/x", drive: "C:", isDrive: true },
      { label: "drive backslash", input: "c:\\x", drive: "c:", isDrive: true },
      { label: "bare drive", input: "C:", drive: "C:", isDrive: true },
      { label: "drive relative", input: "C:x", drive: "C:", isDrive: true },
      { label: "not a drive", input: "1:/x", drive: null, isDrive: false },
      { label: "empty", input: "", drive: null, isDrive: false },
    ];
    for (const c of cases) {
      assert.equal(driveOf(c.input), c.drive, `${c.label}: driveOf`);
      assert.equal(isDrivePath(c.input), c.isDrive, `${c.label}: isDrivePath`);
    }
  });

  it("isUncPath recognizes a leading double backslash only", () => {
    const cases: { label: string; input: string; expected: boolean }[] = [
      { label: "UNC", input: "\\\\srv\\share", expected: true },
      { label: "single backslash", input: "\\srv\\share", expected: false },
      { label: "forward UNC", input: "//srv/share", expected: false },
      { label: "drive", input: "C:\\srv", expected: false },
      { label: "empty", input: "", expected: false },
    ];
    for (const c of cases) assert.equal(isUncPath(c.input), c.expected, c.label);
  });

  it("path family detects UNC and drives independent of the host platform", () => {
    const cases: { input: string; family: "windows" | "posix" }[] = [
      { input: "\\\\srv\\share", family: "windows" },
      { input: "C:/x", family: "windows" },
      { input: "C:", family: "windows" },
      { input: "/usr/bin", family: "posix" },
      { input: "relative/x", family: "posix" },
    ];
    for (const c of cases) assert.equal(detectPathFamily(c.input), c.family, c.input);
  });

  it("table: .. at the floor of UNC, drive and POSIX families", () => {
    const cases: { label: string; path: string; cwd: string; expected: string | undefined }[] = [
      { label: "posix floor", path: "/a/../../b", cwd: "/", expected: "/b" },
      { label: "drive floor", path: "C:\\a\\..\\..\\b", cwd: "C:\\", expected: "C:\\b" },
      { label: "UNC floor", path: "\\\\srv\\share\\a\\..\\..\\b", cwd: "\\\\srv\\share", expected: "\\\\srv\\share\\b" },
      { label: "relative floor", path: "../../b", cwd: "/w/proj", expected: "/b" },
      { label: "mixed separators", path: "a\\..\\b", cwd: "C:/work", expected: "C:/work/b" },
    ];
    for (const c of cases) assert.equal(resolveAgentPath(c.path, c.cwd), c.expected, c.label);
  });

  it("table: tool path resolution cleans .. lexically and refuses escapes", () => {
    const cases: { label: string; raw: string; root: string; expected: ReturnType<typeof resolveProjectPath> }[] = [
      { label: "traversal inside", raw: "/work/proj/a/../b", root: "/work/proj", expected: { ok: true, path: "b" } },
      { label: ".. at the filesystem floor escapes", raw: "/work/proj/a/../../b", root: "/work/proj", expected: { ok: false, reason: "outside" } },
      { label: "traversal above root", raw: "../../x", root: "/work/proj", expected: { ok: false, reason: "outside" } },
      { label: "mixed separators", raw: "src\\a\\..\\b.ts", root: "/work/proj", expected: { ok: true, path: "src/b.ts" } },
      { label: "drive UNC-less mixed", raw: "C:\\Work\\Proj\\src\\a.ts", root: "c:/work/proj", expected: { ok: true, path: "src/a.ts" } },
    ];
    for (const c of cases) assert.deepEqual(resolveProjectPath(c.raw, c.root), c.expected, c.label);
  });
});

describe("resolveAgentPath (pure host-side path resolver)", () => {

  it("joins a relative agent path onto the session cwd with POSIX normalize semantics", () => {
    assert.equal(resolveAgentPath("src/a.ts", "/repo"), "/repo/src/a.ts");
    assert.equal(resolveAgentPath("a/../b.ts", "/repo"), "/repo/b.ts");
    assert.equal(resolveAgentPath("./a.ts", "/repo/"), "/repo/a.ts");
    assert.equal(resolveAgentPath("a//b.ts", "/repo"), "/repo/a/b.ts");
  });

  it("joins onto Windows drive and UNC cwd forms, splitting either separator — WR-02", () => {
    assert.equal(resolveAgentPath("src\\rel.ts", "C:\\ws\\"), "C:\\ws\\src\\rel.ts", "backslash cwd suffix stripped");
    assert.equal(resolveAgentPath("src/rel.ts", "C:\\ws\\"), "C:\\ws\\src\\rel.ts", "mixed separators");
    assert.equal(resolveAgentPath("src\\rel.ts", "/repo/"), "/repo/src/rel.ts", "backslash relative split on a POSIX cwd");
    assert.equal(resolveAgentPath("a\\..\\b.ts", "C:\\ws"), "C:\\ws\\b.ts", "dot-dot resolved");
    assert.equal(resolveAgentPath("src\\rel.ts", "C:\\"), "C:\\src\\rel.ts", "drive-root cwd keeps its separator");
    assert.equal(resolveAgentPath("src\\rel.ts", "\\\\srv\\share\\"), "\\\\srv\\share\\src\\rel.ts", "UNC cwd anchor");
  });

  it("passes absolute paths through unchanged (POSIX and Windows drive forms)", () => {
    assert.equal(resolveAgentPath("/abs/x.ts", "/anywhere"), "/abs/x.ts");
    assert.equal(resolveAgentPath("C:\\dev\\x.ts", "/anywhere"), "C:\\dev\\x.ts");
    assert.equal(resolveAgentPath("\\\\srv\\share\\x.ts", "/anywhere"), "\\\\srv\\share\\x.ts", "UNC absolute");
  });

  it("dot-dot never escapes above an absolute root (no literal /.. segments) — IN-01", () => {
    assert.equal(resolveAgentPath("/a/../../x", "/repo"), "/x");
    assert.equal(resolveAgentPath("/repo/a/../../..", "/w"), "/");
    assert.equal(resolveAgentPath("../esc.ts", "/repo"), "/esc.ts");
    assert.equal(resolveAgentPath("..\\esc.ts", "C:\\ws"), "C:\\esc.ts");
    assert.equal(resolveAgentPath("../../esc.ts", "\\\\srv\\share"), "\\\\srv\\share\\esc.ts");
  });

  it("returns undefined for unusable input instead of throwing", () => {
    assert.equal(resolveAgentPath("", "/repo"), undefined);
    assert.equal(resolveAgentPath("a.ts", ""), undefined);
  });

  it("B14 matrix: several dot-dots and attempts above the share root stop at server/share", () => {
    assert.equal(resolveAgentPath("..\\..\\x.ts", "\\\\srv\\share\\a\\b"), "\\\\srv\\share\\x.ts");
    assert.equal(resolveAgentPath("..\\..\\..\\..\\x.ts", "\\\\srv\\share\\a"), "\\\\srv\\share\\x.ts");
    assert.equal(resolveAgentPath("..\\x.ts", "\\\\srv\\share"), "\\\\srv\\share\\x.ts");
    assert.equal(resolveAgentPath("..\\..\\x", "\\\\srv\\share"), "\\\\srv\\share\\x");
  });

  it("B14 matrix: mixed separators, dot segments and trailing cwd separators in the UNC family", () => {
    assert.equal(resolveAgentPath("..\\./other.txt", "\\\\srv\\share\\sub"), "\\\\srv\\share\\other.txt");
    assert.equal(resolveAgentPath("..//other.txt", "\\\\srv\\share\\sub"), "\\\\srv\\share\\other.txt");
    assert.equal(resolveAgentPath("..\\other.txt", "\\\\srv\\share\\sub\\"), "\\\\srv\\share\\other.txt");
    assert.equal(resolveAgentPath("a\\b\\..\\c.ts", "\\\\srv\\share"), "\\\\srv\\share\\a\\c.ts");
  });

  it("B14 matrix: drive roots, POSIX roots and absolute UNC inputs clamp at their family root", () => {
    assert.equal(resolveAgentPath("..\\x.ts", "C:\\"), "C:\\x.ts");
    assert.equal(resolveAgentPath("..\\..\\x.ts", "C:\\ws"), "C:\\x.ts");
    assert.equal(resolveAgentPath("../y.ts", "/"), "/y.ts");
    assert.equal(resolveAgentPath("../../y.ts", "/repo"), "/y.ts");
    assert.equal(resolveAgentPath("..\\other.txt", "\\\\srv\\share\\..\\sub"), "\\\\srv\\share\\other.txt", "cwd above share floors first");
    assert.equal(resolveAgentPath("\\\\srv\\share\\sub\\..\\other.txt", "/anywhere"), "\\\\srv\\share\\other.txt", "absolute UNC with dot-dot");
    assert.equal(resolveAgentPath("\\\\srv\\share\\..\\..\\x", "/anywhere"), "\\\\srv\\share\\x", "absolute UNC above share clamps");
    assert.equal(resolveAgentPath("C:/a/../../x.ts", "/anywhere"), "C:/x.ts");
  });

  it("path family is selected from the string form, never the running platform", () => {
    assert.equal(detectPathFamily("\\\\srv\\share"), "windows");
    assert.equal(detectPathFamily("C:\\ws"), "windows");
    assert.equal(detectPathFamily("C:"), "windows");
    assert.equal(detectPathFamily("/repo"), "posix");
    assert.equal(detectPathFamily("rel/path"), "posix");
  });

  it("B12: tilde expansion follows the home path family and both separators work", () => {
    assert.equal(resolveAgentPath("~/docs/a.txt", "C:\\proj", "C:\\Users\\me"), "C:\\Users\\me\\docs\\a.txt");
    assert.equal(resolveAgentPath("~\\docs\\a.txt", "C:\\proj", "C:\\Users\\me"), "C:\\Users\\me\\docs\\a.txt");
    assert.equal(resolveAgentPath("~", "C:\\proj", "C:\\Users\\me"), "C:\\Users\\me");
    assert.equal(resolveAgentPath("~/../x", "C:\\proj", "C:\\Users\\me"), "C:\\Users\\x");
    assert.equal(resolveAgentPath("~\\docs\\a.txt", "\\\\srv\\share", "\\\\srv\\share\\users\\me"), "\\\\srv\\share\\users\\me\\docs\\a.txt");
    assert.equal(resolveAgentPath("~/docs/a.txt", "/proj", "/home/me"), "/home/me/docs/a.txt", "POSIX unchanged");
  });
});
