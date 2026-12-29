// V5 (D8): the native Review diff gate for v2 patches — read the file, reverse
// apply exactly, otherwise do not offer the action.

import assert from "node:assert/strict";
import { createToolActions } from "../src/host/toolActions.js";
import type { ToolDiffBlock, ToolItem } from "../src/timeline/types.js";
import { noopLog } from "../src/util/log.js";
import { toolActionsPorts, toolItemFixture } from "./support/toolFixtures.js";

const PATCH = [
  "diff --git /w/a.txt /w/a.txt",
  "--- /w/a.txt",
  "+++ /w/a.txt",
  "@@ -1,3 +1,3 @@",
  " {",
  '-  "debug": false',
  '+  "debug": true',
  " }",
  "",
].join("\n");

function v2Item(overrides: Partial<ToolDiffBlock> = {}): ToolItem {
  return toolItemFixture({
    title: "Edit",
    diffs: [{
      path: "/w/a.txt",
      oldText: null,
      newText: "",
      oldTruncated: false,
      newTruncated: false,
      oldHtml: null,
      newHtml: "",
      previewHtml: "",
      changes: [{ operation: "modify", label: "Modified", path: "/w/a.txt", fileType: "text" }],
      patchText: PATCH,
      ...overrides,
    }],
  });
}

describe("v2 native Review diff (V5)", () => {
  it("opens the diff only after an exact reverse application", async () => {
    const t = toolActionsPorts();
    const out = await t.actions.reviewDiff(v2Item(), 0);
    assert.deepEqual(out, { status: "opened" });
    assert.deepEqual(t.diffs, [{ title: "a.txt (agent edit)", oldText: '{\n  "debug": false\n}\n', newText: '{\n  "debug": true\n}\n' }]);
  });

  it("does not offer the action when the file no longer matches the patch", async () => {
    const t = toolActionsPorts({ readTextFile: async () => 'X\n  "debug": true\n}\n' });
    assert.deepEqual(await t.actions.reviewDiff(v2Item(), 0), { status: "ignored" });
    assert.equal(t.diffs.length, 0);
    assert.ok(
      t.recorded.entries.some((entry) => entry.level === "warn" && entry.line.includes("reverse apply refused")),
      "reverse-apply refusal is logged at warn level",
    );
  });

  it("refuses malformed, truncated, multi-change and non-modify patches", async () => {
    for (const overrides of [
      { patchInvalid: true, patchText: "<nope>" },
      { patchTruncated: true },
      { changes: [
        { operation: "modify", label: "Modified", path: "/w/a.txt" },
        { operation: "delete", label: "Deleted", path: "/w/b.txt" },
      ] },
      { changes: [{ operation: "add", label: "Added", path: "/w/a.txt" }] },
    ]) {
      const t = toolActionsPorts();
      assert.deepEqual(await t.actions.reviewDiff(v2Item(overrides), 0), { status: "ignored" }, JSON.stringify(overrides));
      assert.equal(t.diffs.length, 0);
    }
  });

  it("reports a missing adapter and a read failure distinctly", async () => {
    const bare = createToolActions({ resolvePath: (path) => path, log: noopLog });
    assert.deepEqual(await bare.reviewDiff(v2Item(), 0), { status: "no-adapter" });
    const t = toolActionsPorts({ readTextFile: async () => { throw new Error("disk gone"); } });
    const out = await t.actions.reviewDiff(v2Item(), 0);
    assert.ok(out.status === "failed" && out.reason === "disk gone");
  });
});
