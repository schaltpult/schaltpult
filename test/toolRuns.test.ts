// Which finished tool calls fold into one row, and what that row says.

import assert from "node:assert/strict";
import { toolRunFacts, toolRuns } from "../src/presentation/toolRuns.js";

describe("runs of tool calls", () => {
  it("are two or more in a row, up to anything else", () => {
    assert.deepEqual(toolRuns(["a", undefined, "b", "c", undefined, undefined, "d", "e", "f"]), [
      { start: 2, members: ["b", "c"] }, { start: 6, members: ["d", "e", "f"] },
    ]);
    assert.deepEqual(toolRuns([]), []);
  });

  it("count changed lines and up to three kinds", () => {
    const edit = { kind: "edit", diffs: [{ path: "a", oldText: "1\n", newText: "2\n" }] };
    assert.deepEqual(toolRunFacts([edit, edit, { kind: "search" }, { kind: "search" }]), {
      count: "4 tool calls", lines: { added: 2, removed: 2 }, kinds: ["2 edits", "2 searches"],
    });
    assert.deepEqual(toolRunFacts([{ kind: "a" }, { kind: "b" }, { kind: "c" }, { kind: "d" }]), { count: "4 tool calls", kinds: [] });
  });
});
