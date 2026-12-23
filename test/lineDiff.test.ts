// UI refresh stage 3c: the pure line diff behind the refreshed tool rows'
// inline unified view. No DOM here — the renderer tests own the nodes.
import assert from "node:assert/strict";
import { lineDiff, splitLines, type DiffLine, type LineDiffResult, type LineDiffTooLarge } from "../src/presentation/lineDiff.js";

function result(oldText: string | null, newText: string, context?: number): LineDiffResult {
  const out = lineDiff(oldText, newText, context === undefined ? undefined : { context });
  assert.ok(!("tooLarge" in out), "expected a comparable diff");
  return out;
}

function lines(hunks: LineDiffResult["hunks"]): DiffLine[][] {
  return hunks.map(h => h.lines);
}

function numbered(line: DiffLine): string {
  return `${line.op}${line.text}@${line.oldNo ?? "-"}/${line.newNo ?? "-"}`;
}

describe("lineDiff (UI refresh stage 3c)", () => {
  it("splits lines without a phantom trailing line and folds CRLF", () => {
    assert.deepEqual(splitLines(""), [], "empty text is no lines");
    assert.deepEqual(splitLines("a"), ["a"]);
    assert.deepEqual(splitLines("a\n"), ["a"], "a trailing newline does not add a line");
    assert.deepEqual(splitLines("a\n\n"), ["a", ""], "a blank final line is real");
    assert.deepEqual(splitLines("a\r\nb\r\n"), ["a", "b"], "CRLF is one line break");
  });

  it("empty to new text: every line is an addition with 1-based new numbers", () => {
    const out = result(null, "a\nb\n");
    assert.equal(out.added, 2);
    assert.equal(out.removed, 0);
    assert.deepEqual(lines(out.hunks), [[
      { op: "+", text: "a", newNo: 1 },
      { op: "+", text: "b", newNo: 2 },
    ]]);
  });

  it("identical texts produce no hunks and no counts", () => {
    const out = result("a\nb\nc", "a\nb\nc");
    assert.equal(out.added, 0);
    assert.equal(out.removed, 0);
    assert.deepEqual(out.hunks, [], "nothing to show");
  });

  it("insert-only keeps the neighbouring lines as context", () => {
    const out = result("a\nb", "a\nx\nb");
    assert.equal(out.added, 1);
    assert.equal(out.removed, 0);
    assert.deepEqual(lines(out.hunks).map(h => h.map(numbered)), [[
      " a@1/1",
      "+x@-/2",
      " b@2/3",
    ]]);
  });

  it("delete-only keeps the neighbouring lines as context", () => {
    const out = result("a\nx\nb", "a\nb");
    assert.equal(out.added, 0);
    assert.equal(out.removed, 1);
    assert.deepEqual(lines(out.hunks).map(h => h.map(numbered)), [[
      " a@1/1",
      "-x@2/-",
      " b@3/2",
    ]]);
  });

  it("a change in the middle trims context to three lines per side", () => {
    const before = Array.from({ length: 10 }, (_, i) => `l${i + 1}`);
    const after = [...before];
    after[5] = "changed";
    const out = result(before.join("\n"), after.join("\n"));
    assert.deepEqual(lines(out.hunks).map(h => h.map(numbered)), [[
      " l3@3/3",
      " l4@4/4",
      " l5@5/5",
      "-l6@6/-",
      "+changed@-/6",
      " l7@7/7",
      " l8@8/8",
      " l9@9/9",
    ]], "l1, l2 and l10 are outside the three-line window");
    assert.equal(out.added, 1);
    assert.equal(out.removed, 1);
  });

  it("a rewrite reads removals before additions", () => {
    const out = result("old-a\nold-b", "new-a\nnew-b");
    assert.deepEqual(lines(out.hunks).map(h => h.map(numbered)), [[
      "-old-a@1/-",
      "-old-b@2/-",
      "+new-a@-/1",
      "+new-b@-/2",
    ]]);
    assert.equal(out.added, 2);
    assert.equal(out.removed, 2);
  });

  it("two distant changes give two hunks", () => {
    const before = Array.from({ length: 20 }, (_, i) => `line ${i + 1}`);
    const after = [...before];
    after[1] = "changed 2";
    after[17] = "changed 18";
    const out = result(before.join("\n"), after.join("\n"));
    assert.equal(out.hunks.length, 2, "a wide gap splits the diff");
    assert.deepEqual(out.hunks[0]!.lines.map(l => l.text), ["line 1", "line 2", "changed 2", "line 3", "line 4", "line 5"]);
    assert.deepEqual(out.hunks[1]!.lines.map(l => l.text), ["line 15", "line 16", "line 17", "line 18", "changed 18", "line 19", "line 20"]);
  });

  it("changes closer than twice the context merge into one hunk", () => {
    const before = Array.from({ length: 20 }, (_, i) => `line ${i + 1}`);
    const after = [...before];
    after[1] = "changed 2";
    after[8] = "changed 9";
    const out = result(before.join("\n"), after.join("\n"));
    assert.equal(out.hunks.length, 1, "six unchanged lines between changes stay in one hunk");
    // Twelve unchanged lines plus the two replacement pairs.
    assert.equal(out.hunks[0]!.lines.length, 14, "line 1 through line 12, no gaps");
  });

  it("CRLF and LF compare equal, so a line-ending change alone is no diff", () => {
    const crlf = result("a\r\nb\r\nc\r\n", "a\nb\nc\n");
    assert.deepEqual(crlf.hunks, []);
    assert.equal(crlf.added + crlf.removed, 0);
    const mixed = result("a\r\nb\nc", "a\nb\nc");
    assert.deepEqual(mixed.hunks, [], "a mixed file compares by line, not by bytes");
  });

  it("the trailing-newline edge adds nothing and a real blank line does", () => {
    assert.deepEqual(result("a\nb\n", "a\nb").hunks, [], "a trailing newline is not a line");
    assert.deepEqual(result("a\nb", "a\nb\n\n").hunks.map(h => h.lines.map(numbered)), [[
      " a@1/1",
      " b@2/2",
      "+@-/3",
    ]]);
  });

  it("a context of zero shows only the changed lines", () => {
    const out = result("1\n2\n3", "1\nchanged\n3", 0);
    assert.deepEqual(lines(out.hunks).map(h => h.map(numbered)), [[
      "-2@2/-",
      "+changed@-/2",
    ]]);
  });

  it("over the per-side cap returns tooLarge with a bounded count", () => {
    const oldText = Array.from({ length: 10 }, (_, i) => `line ${i + 1}`).join("\n");
    const newText = `${oldText}\nline 11`;
    const out = lineDiff(oldText, newText, { maxLines: 5 });
    assert.ok("tooLarge" in out, "the cap short-circuits the comparison");
    const tooLarge = out as LineDiffTooLarge;
    assert.equal(tooLarge.added, 1, "one appended line is counted exactly");
    assert.equal(tooLarge.removed, 0);

    const grown = lineDiff(oldText, `${oldText}\n${oldText}`, { maxLines: 5 });
    assert.ok("tooLarge" in grown);
    assert.equal(grown.removed, 0, "the shared prefix is trimmed, the rest is the bound");
    assert.equal(grown.added, 10, "the appended copy is all that is left");
  });

  it("stays at the cap boundary", () => {
    const oldText = Array.from({ length: 5 }, (_, i) => `line ${i + 1}`).join("\n");
    const out = lineDiff(oldText, oldText, { maxLines: 5 });
    assert.ok(!("tooLarge" in out), "exactly maxLines is still compared");
    assert.deepEqual(out.hunks, []);
  });
});
