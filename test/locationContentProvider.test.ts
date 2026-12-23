import assert from "node:assert/strict";
import { ACP_LOCATION_SCHEME, createLocationService, type LocationUri } from "../src/vscode/locationContentProvider.js";
import { MAX_CONTENT_ENTRIES } from "../src/vscode/boundedContentStore.js";
import { detectPathFamily, resolveAgentPath, resolveAgentPath as resolveLocationPath } from "../src/util/pathFamily.js";

function fixture(capture = async (_path: string) => ({ text: "unsaved buffer\nsecond", languageId: "typescript", label: "source.ts" })) {
  let provider!: { provideTextDocumentContent(uri: LocationUri): string | undefined };
  let disposed = 0;
  let tokens = 0;
  const shown: { uri: LocationUri; languageId: string; line?: number }[] = [];
  const service = createLocationService({
    capture,
    registerContentProvider(scheme, p) { assert.equal(scheme, ACP_LOCATION_SCHEME); provider = p; return { dispose() { disposed++; } }; },
    showText: async (uri, languageId, line) => { shown.push({ uri, languageId, line }); },
    randomToken: () => `opaque-${++tokens}`,
  });
  return { service, shown, read: (uri: LocationUri) => provider.provideTextDocumentContent(uri), disposed: () => disposed };
}

describe("captured location content provider", () => {
  it("shows a custom read-only scheme with host-captured buffer, language and requested line", async () => {
    const f = fixture();
    await f.service.openLocation("/host/source.ts", 9);
    assert.deepEqual(f.shown, [{ uri: { scheme: ACP_LOCATION_SCHEME, path: "/source.ts", query: "opaque-1" }, languageId: "typescript", line: 9 }]);
    assert.equal(f.read(f.shown[0].uri), "unsaved buffer\nsecond");
    f.service.registration.dispose();
  });
  it("never loads unknown tokens or alternate scheme/path, and keeps separate snapshots", async () => {
    let text = "first";
    const f = fixture(async () => ({ text, languageId: "text", label: "source.ts" }));
    await f.service.openLocation("/host/source.ts");
    text = "second";
    await f.service.openLocation("/host/source.ts");
    const first = f.shown[0].uri;
    assert.equal(f.read(first), "first");
    assert.equal(f.read(f.shown[1].uri), "second");
    assert.equal(f.read({ ...first, query: "forged" }), undefined);
    assert.equal(f.read({ ...first, path: "/elsewhere" }), undefined);
    assert.equal(f.read({ ...first, scheme: "file" }), undefined);
    f.service.registration.dispose();
  });
  it("clears captures, unregisters exactly once and rejects use after disposal", async () => {
    const f = fixture();
    await f.service.openLocation("/host/source.ts");
    f.service.registration.dispose();
    f.service.registration.dispose();
    assert.equal(f.disposed(), 1);
    assert.equal(f.read(f.shown[0].uri), undefined);
    await assert.rejects(f.service.openLocation("/host/source.ts"), /disposed/);
  });
  it("does not register or show a capture that finishes after disposal", async () => {
    let finish!: (value: { text: string; languageId: string; label: string }) => void;
    const f = fixture(() => new Promise(resolve => { finish = resolve; }));
    const opening = f.service.openLocation("/host/source.ts");
    f.service.registration.dispose();
    finish({ text: "late", languageId: "text", label: "source.ts" });
    await assert.rejects(opening, /disposed/);
    assert.deepEqual(f.shown, []);
  });
  it("propagates capture failure without showing any editor", async () => {
    const f = fixture(async () => { throw new Error("cannot read"); });
    await assert.rejects(f.service.openLocation("/host/source.ts"), /cannot read/);
    assert.deepEqual(f.shown, []);
    f.service.registration.dispose();
  });
  it("F43: caps stored captures like the diff provider; re-requesting an evicted open document returns undefined", async () => {
    const f = fixture();
    for (let i = 0; i < MAX_CONTENT_ENTRIES; i += 1) await f.service.openLocation("/host/source.ts");
    const oldest = f.shown[0]!.uri;
    const newestBefore = f.shown.at(-1)!.uri;
    assert.equal(f.read(oldest), "unsaved buffer\nsecond");
    await f.service.openLocation("/host/source.ts");
    assert.equal(f.read(oldest), undefined, "the oldest capture was evicted past the cap");
    assert.equal(f.read(newestBefore), "unsaved buffer\nsecond");
    assert.equal(f.read(f.shown.at(-1)!.uri), "unsaved buffer\nsecond");
    f.service.registration.dispose();
  });
});

describe("resolveLocationPath (pure host-side path resolver)", () => {
  it("B14: parent-relative traversal under a UNC cwd stops at server/share, not at the cwd", () => {
    assert.equal(
      resolveLocationPath("..\\other.txt", "\\\\server\\share\\sub"),
      "\\\\server\\share\\other.txt",
      "one dot-dot pops the cwd segment",
    );
  });

  it("joins a relative agent path onto the session cwd with POSIX normalize semantics", () => {
    assert.equal(resolveLocationPath("src/a.ts", "/repo"), "/repo/src/a.ts");
    assert.equal(resolveLocationPath("a/../b.ts", "/repo"), "/repo/b.ts");
    assert.equal(resolveLocationPath("./a.ts", "/repo/"), "/repo/a.ts");
    assert.equal(resolveLocationPath("a//b.ts", "/repo"), "/repo/a/b.ts");
  });

  it("joins onto Windows drive and UNC cwd forms, splitting either separator — WR-02", () => {
    assert.equal(resolveLocationPath("src\\rel.ts", "C:\\ws\\"), "C:\\ws\\src\\rel.ts", "backslash cwd suffix stripped");
    assert.equal(resolveLocationPath("src/rel.ts", "C:\\ws\\"), "C:\\ws\\src\\rel.ts", "mixed separators");
    assert.equal(resolveLocationPath("src\\rel.ts", "/repo/"), "/repo/src/rel.ts", "backslash relative split on a POSIX cwd");
    assert.equal(resolveLocationPath("a\\..\\b.ts", "C:\\ws"), "C:\\ws\\b.ts", "dot-dot resolved");
    assert.equal(resolveLocationPath("src\\rel.ts", "C:\\"), "C:\\src\\rel.ts", "drive-root cwd keeps its separator");
    assert.equal(resolveLocationPath("src\\rel.ts", "\\\\srv\\share\\"), "\\\\srv\\share\\src\\rel.ts", "UNC cwd anchor");
  });

  it("passes absolute paths through unchanged (POSIX and Windows drive forms)", () => {
    assert.equal(resolveLocationPath("/abs/x.ts", "/anywhere"), "/abs/x.ts");
    assert.equal(resolveLocationPath("C:\\dev\\x.ts", "/anywhere"), "C:\\dev\\x.ts");
    assert.equal(resolveLocationPath("\\\\srv\\share\\x.ts", "/anywhere"), "\\\\srv\\share\\x.ts", "UNC absolute");
  });

  it("dot-dot never escapes above an absolute root (no literal /.. segments) — IN-01", () => {
    assert.equal(resolveLocationPath("/a/../../x", "/repo"), "/x");
    assert.equal(resolveLocationPath("/repo/a/../../..", "/w"), "/");
    assert.equal(resolveLocationPath("../esc.ts", "/repo"), "/esc.ts");
    assert.equal(resolveLocationPath("..\\esc.ts", "C:\\ws"), "C:\\esc.ts");
    assert.equal(resolveLocationPath("../../esc.ts", "\\\\srv\\share"), "\\\\srv\\share\\esc.ts");
  });

  it("returns undefined for unusable input instead of throwing", () => {
    assert.equal(resolveLocationPath("", "/repo"), undefined);
    assert.equal(resolveLocationPath("a.ts", ""), undefined);
  });

  it("B14 matrix: several dot-dots and attempts above the share root stop at server/share", () => {
    assert.equal(resolveLocationPath("..\\..\\x.ts", "\\\\srv\\share\\a\\b"), "\\\\srv\\share\\x.ts");
    assert.equal(resolveLocationPath("..\\..\\..\\..\\x.ts", "\\\\srv\\share\\a"), "\\\\srv\\share\\x.ts");
    assert.equal(resolveLocationPath("..\\x.ts", "\\\\srv\\share"), "\\\\srv\\share\\x.ts");
    assert.equal(resolveAgentPath("..\\..\\x", "\\\\srv\\share"), "\\\\srv\\share\\x");
  });

  it("B14 matrix: mixed separators, dot segments and trailing cwd separators in the UNC family", () => {
    assert.equal(resolveLocationPath("..\\./other.txt", "\\\\srv\\share\\sub"), "\\\\srv\\share\\other.txt");
    assert.equal(resolveLocationPath("..//other.txt", "\\\\srv\\share\\sub"), "\\\\srv\\share\\other.txt");
    assert.equal(resolveLocationPath("..\\other.txt", "\\\\srv\\share\\sub\\"), "\\\\srv\\share\\other.txt");
    assert.equal(resolveLocationPath("a\\b\\..\\c.ts", "\\\\srv\\share"), "\\\\srv\\share\\a\\c.ts");
  });

  it("B14 matrix: drive roots, POSIX roots and absolute UNC inputs clamp at their family root", () => {
    assert.equal(resolveLocationPath("..\\x.ts", "C:\\"), "C:\\x.ts");
    assert.equal(resolveLocationPath("..\\..\\x.ts", "C:\\ws"), "C:\\x.ts");
    assert.equal(resolveLocationPath("../y.ts", "/"), "/y.ts");
    assert.equal(resolveLocationPath("../../y.ts", "/repo"), "/y.ts");
    assert.equal(resolveLocationPath("..\\other.txt", "\\\\srv\\share\\..\\sub"), "\\\\srv\\share\\other.txt", "cwd above share floors first");
    assert.equal(resolveLocationPath("\\\\srv\\share\\sub\\..\\other.txt", "/anywhere"), "\\\\srv\\share\\other.txt", "absolute UNC with dot-dot");
    assert.equal(resolveLocationPath("\\\\srv\\share\\..\\..\\x", "/anywhere"), "\\\\srv\\share\\x", "absolute UNC above share clamps");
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
