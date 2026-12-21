// Extracted from ./lineDiff.test.ts by scripts/extract-r-tests.mjs — R-bucket tests only.
// Review, then: node scripts/test-tiers.mjs archive --bucket R
// UI refresh stage 3c: the pure line diff behind the refreshed tool rows'
// inline unified view. No DOM here — the renderer tests own the nodes.
import assert from "node:assert/strict";
import { lineDiff, type DiffLine, type LineDiffResult } from "../src/webview/lineDiff.js";

function result(oldText: string | null, newText: string, context?: number): LineDiffResult {
  const out = lineDiff(oldText, newText, context === undefined ? undefined : { context });
  assert.ok(!("tooLarge" in out), "expected a comparable diff");
  return out;
}

function lines(hunks: LineDiffResult["hunks"]): DiffLine[][] {
  return hunks.map(h => h.lines);
}

describe("lineDiff (UI refresh stage 3c)", () => {

  it("null oldText is a new file, never a removal", () => {
    const out = result(null, "created");
    assert.equal(out.removed, 0);
    assert.equal(out.added, 1);
    assert.equal(out.hunks[0]!.lines[0]!.op, "+");
  });

  it("an empty pair has nothing to show", () => {
    const out = result("", "");
    assert.deepEqual(out.hunks, []);
    assert.equal(out.added, 0);
    assert.equal(out.removed, 0);
  });
});
