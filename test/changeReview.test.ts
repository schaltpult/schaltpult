import assert from "node:assert/strict";
import { editTotals, failedEditsText, fileTotals, reviewChanges, reviewSummary } from "../src/presentation/changeReview.js";
import { blockDiff, diffTotals } from "../src/presentation/diffView.js";

const plain = (path: string, oldText: string | null, newText: string) => ({ path, oldText, newText, oldTruncated: false, newTruncated: false });
const tool = (id: string, status: string, ...diffs: object[]) => ({ type: "tool", id, toolCallId: `call-${id}`, title: `Tool ${id}`, status, diffs });
const section = (path: string, op: "+" | "-") => ({ path, hunks: [{ header: "@@", lines: [{ op, text: "x" }] }] });

describe("review of a chat's changes", () => {
  it("groups the edits of all tools by file, in order, and leaves out failed ones", () => {
    const review = reviewChanges([
      { type: "user", id: "u", text: "hi" },
      tool("1", "done", plain("/work/a.ts", null, "one\n"), plain("/work/b.ts", "x\n", "y\n")),
      tool("2", "failed", plain("/work/c.ts", "x", "y")),
      tool("3", "running", plain("a.ts", "one\n", "one\ntwo\n")),
      tool("4", "done", plain("/elsewhere/a.ts", "x", "x")),
    ], "/work/");
    assert.deepEqual(review.files.map(file => [file.shownPath, file.kind, file.edits.length]), [["a.ts", "Added", 2], ["b.ts", "Modified", 1], ["/elsewhere/a.ts", "Modified", 1]]);
    assert.deepEqual(fileTotals(review.files[0]!), { added: 2, removed: 0 });
    assert.deepEqual(review.files[0]!.edits.map(edit => edit.running), [false, true]);
    assert.equal(review.files[1]!.edits[0]!.diffIndex, 1);
    assert.equal(reviewSummary(review), "3 files +3 -1");
    assert.equal(failedEditsText(review.failed), "1 edit of failed tools is left out.");
  });

  it("shows the edits of a cancelled tool without calling it running", () => {
    const { files } = reviewChanges([tool("1", "cancelled", plain("/w/a", "x", "y")), tool("2", "cancel-requested", plain("/w/a", "x", "y"))]);
    assert.deepEqual(files[0]!.edits.map(edit => edit.running), [false, true]);
  });

  it("splits a patch over several files and loses no section", () => {
    const block = {
      path: "/w/a", oldText: null, newText: "", patchText: "whole patch",
      changes: [{ operation: "modify", label: "Modified", path: "/w/a" }, { operation: "delete", label: "Deleted", path: "/w/b" }],
      files: [section("/w/b", "-"), section("a", "+"), section("/w/unknown", "+")],
    };
    const { files } = reviewChanges([tool("1", "done", block)], "/w");
    assert.deepEqual(files.map(file => [file.shownPath, file.kind, editTotals(file.edits[0]!)]), [
      ["a", "Modified", { added: 2, removed: 0 }], ["b", "Deleted", { added: 0, removed: 1 }],
    ]);
    // The host reviews a whole tool diff, so a part of one must not offer it.
    assert.equal(files[0]!.edits[0]!.block.patchText, undefined);
  });

  it("a created and then deleted file is deleted, and malformed rows are skipped", () => {
    const deleted = { path: "/w/a", newText: "", changes: [{ label: "Deleted", path: "/w/a" }], files: [] };
    const { files } = reviewChanges([tool("1", "done", plain("/w/a", null, "x"), 5 as never, {}), { type: "tool", diffs: "no" }, tool("2", "done", deleted)]);
    assert.deepEqual(files.map(file => [file.shownPath, file.kind]), [["/w/a", "Deleted"]]);
  });

  it("compares the texts of a captured edit once", () => {
    const block = { path: "a", oldText: "x\n", newText: "y\n" };
    assert.deepEqual(diffTotals({ diffs: [block] }), { added: 1, removed: 1 });
    assert.equal(blockDiff(block), blockDiff(block));
    assert.equal(blockDiff({ ...block, newTruncated: true }), undefined);
  });
});
