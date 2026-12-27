// 54-01 Task 2: typed outcome helpers over a live ToolItem. These mirror the
// VSIX toolActions refusal vocabulary without importing any editor adapter.

import assert from "node:assert/strict";
import { capturedRawRequest } from "../src/application/toolBodies.js";
import type { ToolItem } from "../src/timeline/types.js";

function item(overrides: Partial<ToolItem> = {}): ToolItem {
  return {
    type: "tool",
    id: "i1",
    toolCallId: "tc1",
    title: "tool",
    kind: "edit",
    status: "done",
    content: "",
    html: "",
    ...overrides,
  } as ToolItem;
}

describe("captured body helpers (54-01)", () => {
  it("returns the stored raw text for input and output fields", () => {
    const t = item({ rawInput: "{\"a\":1}", rawOutput: "", rawInputTruncated: false, rawOutputTruncated: false });
    assert.deepEqual(capturedRawRequest(t, "input"), { ok: true, text: "{\"a\":1}" });
    assert.deepEqual(capturedRawRequest(t, "output"), { ok: true, text: "" });
  });

  it("refuses a missing raw field and an unavailable item", () => {
    const t = item({ rawInput: "x", rawInputTruncated: false });
    assert.deepEqual(capturedRawRequest(t, "output"), { ok: false, reason: "missing" });
    assert.deepEqual(capturedRawRequest(t, "other" as "output"), { ok: false, reason: "missing" });
    assert.deepEqual(capturedRawRequest(undefined, "input"), { ok: false, reason: "missing" });
  });

  it("refuses a truncated raw field, whether text is present or omitted", () => {
    for (const t of [
      item({ rawInput: "partial", rawInputTruncated: true }),
      item({ rawInputTruncated: true }),
    ]) {
      assert.deepEqual(capturedRawRequest(t, "input"), { ok: false, reason: "truncated" });
    }
  });

  it("classifies a child-scope lookup without mounting child state", () => {
    assert.deepEqual(capturedRawRequest(item({ rawInput: "x" }), "input", "child"), { ok: false, reason: "child-scope-unavailable" });
    assert.deepEqual(capturedRawRequest(item(), "input", "root"), { ok: false, reason: "missing" });
  });

});
