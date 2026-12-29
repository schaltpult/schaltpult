// S01-F10: pure survivor rules for the overview's roving focus chain.

import assert from "node:assert/strict";
import { survivorAtIndex, survivorInOrder } from "../src/webview/overviewFocus.js";

describe("survivorInOrder", () => {
  it("picks the next surviving item, then the previous one, at head/middle/tail", () => {
    assert.equal(survivorInOrder(["a", "b", "c"], ["b", "c"], "a"), "b", "removed at head");
    assert.equal(survivorInOrder(["a", "b", "c"], ["a", "c"], "b"), "c", "removed in the middle");
    assert.equal(survivorInOrder(["a", "b", "c"], ["a", "b"], "c"), "b", "removed at tail");
  });

  it("returns undefined when no earlier item survives or the removed item was absent", () => {
    assert.equal(survivorInOrder(["a"], [], "a"), undefined);
    assert.equal(survivorInOrder(["a", "b"], ["x"], "a"), undefined, "new items are never survivors");
    assert.equal(survivorInOrder(["a", "b"], ["b"], "z"), undefined, "unknown removed");
  });

  it("ignores new items in the survivor order", () => {
    assert.equal(survivorInOrder(["a", "b"], ["x", "b"], "a"), "b");
    assert.equal(survivorInOrder(["a", "b"], ["b", "x"], "a"), "b");
  });

  it("prefers a matching item over an earlier candidate", () => {
    const before = ["a", "b", "c", "d"];
    const sameGroup = (item: string): boolean => item === "c" || item === "a";
    assert.equal(
      survivorInOrder(before, ["b", "c", "d"], "a", sameGroup),
      "c",
      "same-group candidate wins over the nearer one",
    );
    assert.equal(
      survivorInOrder(before, ["b", "d"], "a", sameGroup),
      "b",
      "falls back to the first candidate when no preferred one survives",
    );
  });
});

describe("survivorAtIndex", () => {
  it("uses the old index in the new chain, then the previous one, then the first", () => {
    assert.equal(survivorAtIndex(["a", "b", "c"], ["x", "b", "c"], "a"), "x", "same index");
    assert.equal(survivorAtIndex(["a", "b", "c"], ["a", "x", "c"], "b"), "x", "same index after shift");
    assert.equal(survivorAtIndex(["a", "b", "c"], ["a", "b"], "c"), "b", "index past the end falls back");
    assert.equal(survivorAtIndex(["a", "b"], ["solo"], "b"), "solo", "previous element in a shorter chain");
    assert.equal(survivorAtIndex(["a"], [], "a"), undefined, "empty chain");
  });
});
