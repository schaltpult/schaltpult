// The summary since the last view.
import assert from "node:assert/strict";
import { awaySummary, awayText } from "../src/presentation/awaySummary.js";

describe("summary since the last view", () => {
  const items = [
    { id: "0", type: "agent", text: "seen" },
    { id: "1", type: "agent", text: "a" },
    { id: "2", type: "tool", status: "done", title: "Edit", diffs: [{ path: "a.ts", oldText: "x\n", newText: "y\n" }] },
    { id: "3", type: "tool", status: "failed", title: "Run" },
    { id: "4", type: "agent", text: "b" },
    { id: "5", type: "user", text: "q" },
    { id: "6", type: "agent", text: "c" },
  ];

  it("counts answers, files, failures and questions from the marked row on", () => {
    assert.equal(awayText(awaySummary(items, "1", 1)), "New since your last view: 2 answers, 1 file changed, 1 tool failed, 1 question waiting");
    assert.equal(awayText(awaySummary(items, "6", 0)), "New since your last view: 1 answer");
  });

  it("stays the plain sentence when there is nothing to count or the row is gone", () => {
    assert.equal(awayText(awaySummary([{ id: "n", type: "notice" }], "n", 0)), "New since your last view");
    assert.equal(awayText(awaySummary(items, "gone", 3)), "New since your last view");
  });
});
