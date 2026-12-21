// 54-01 Task 2: typed outcome helpers over a live ToolItem. These mirror the
// VSIX toolActions refusal vocabulary without importing any editor adapter.

import assert from "node:assert/strict";
import {
  capturedDiffRequest,
  capturedRawRequest,
} from "../src/application/toolBodies.js";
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
  it("returns the captured diff bodies with a null oldText for a new file", () => {
    const t = item({ diffs: [{
      path: "agent/reported/new.ts",
      oldText: null,
      newText: "export const x = 1;",
      oldTruncated: false,
      newTruncated: false,
      oldHtml: null,
      newHtml: "export const x = 1;",
      previewHtml: "",
    }] });
    assert.deepEqual(capturedDiffRequest(t, 0), {
      ok: true,
      kind: "diff",
      oldText: null,
      newText: "export const x = 1;",
      path: "agent/reported/new.ts",
    });
  });

  it("refuses a missing diff index without echoing any body text", () => {
    assert.deepEqual(capturedDiffRequest(item({ diffs: [] }), 3), { ok: false, reason: "missing" });
    assert.deepEqual(capturedDiffRequest(item({}), 0), { ok: false, reason: "missing" });
    assert.deepEqual(capturedDiffRequest(undefined, 0), { ok: false, reason: "missing" });
  });

  it("refuses a diff whose newText is not a string", () => {
    const t = item({ diffs: [{
      path: "x.ts", oldText: "", newText: undefined,
      oldTruncated: false, newTruncated: false,
      oldHtml: "", newHtml: "", previewHtml: "",
    }] as unknown as NonNullable<ToolItem["diffs"]> });
    assert.deepEqual(capturedDiffRequest(t, 0), { ok: false, reason: "missing" });
  });

  it("refuses a diff when either side is truncated, with a code only", () => {
    const base = {
      path: "secret/agent/path.ts", oldText: "old", newText: "new",
      oldHtml: "", newHtml: "", previewHtml: "",
    };
    for (const flags of [
      { oldTruncated: true, newTruncated: false },
      { oldTruncated: false, newTruncated: true },
      { oldTruncated: true, newTruncated: true },
    ]) {
      const t = item({ diffs: [{ ...base, ...flags }] });
      assert.deepEqual(capturedDiffRequest(t, 0), { ok: false, reason: "truncated" });
      assert.equal(JSON.stringify(capturedDiffRequest(t, 0)).includes("secret/agent"), false);
    }
  });

  it("returns the stored raw text for input and output fields", () => {
    const t = item({ rawInput: "{\"a\":1}", rawOutput: "", rawInputTruncated: false, rawOutputTruncated: false });
    assert.deepEqual(capturedRawRequest(t, "input"), { ok: true, kind: "raw", field: "input", text: "{\"a\":1}" });
    assert.deepEqual(capturedRawRequest(t, "output"), { ok: true, kind: "raw", field: "output", text: "" });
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
    assert.deepEqual(capturedDiffRequest(item(), 0, "child"), { ok: false, reason: "child-scope-unavailable" });
    assert.deepEqual(capturedRawRequest(item({ rawInput: "x" }), "input", "child"), { ok: false, reason: "child-scope-unavailable" });
    assert.deepEqual(capturedDiffRequest(item(), 0, "root"), { ok: false, reason: "missing" });
  });

  it("serves a v2 patch body and refuses missing, malformed or truncated patches", () => {
    const patch = "diff --git /w/a.txt /w/a.txt\n--- /w/a.txt\n+++ /w/a.txt\n@@ -1 +1 @@\n-a\n+b\n";
    const base = {
      path: "/w/a.txt",
      oldText: null,
      newText: "",
      oldTruncated: false,
      newTruncated: false,
      oldHtml: null,
      newHtml: "",
      previewHtml: "",
      changes: [{ operation: "modify", label: "Modified", path: "/w/a.txt" }],
      patchText: patch,
    };
    assert.deepEqual(capturedDiffRequest(item({ diffs: [base] }), 0), {
      ok: true,
      kind: "diff",
      oldText: null,
      newText: "",
      path: "/w/a.txt",
      patchText: patch,
    });
    assert.deepEqual(capturedDiffRequest(item({ diffs: [{ ...base, patchTruncated: true }] }), 0), { ok: false, reason: "truncated" });
    assert.deepEqual(capturedDiffRequest(item({ diffs: [{ ...base, patchInvalid: true }] }), 0), { ok: false, reason: "missing" });
    assert.deepEqual(capturedDiffRequest(item({ diffs: [{ ...base, patchText: undefined }] }), 0), { ok: false, reason: "missing" });
  });

  it("reports unavailable only through explicit codes, never body text or paths", () => {
    const forbidden = ["secret/text", "/agent/reported/path", "partial body"];
    const t = item({ rawInput: "partial body", rawInputTruncated: true, diffs: [{
      path: "/agent/reported/path", oldText: "secret/text", newText: "partial body",
      oldTruncated: true, newTruncated: false, oldHtml: "", newHtml: "", previewHtml: "",
    }] });
    const outcomes = [
      capturedDiffRequest(t, 0),
      capturedRawRequest(t, "input"),
      capturedDiffRequest(undefined, 0),
      capturedRawRequest(undefined, "output"),
    ];
    for (const out of outcomes) {
      assert.equal((out as { ok: boolean }).ok, false);
      assert.equal(forbidden.some((text) => JSON.stringify(out).includes(text)), false);
    }
  });
});
