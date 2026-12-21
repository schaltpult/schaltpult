// Extracted from ./protocol.test.ts by scripts/extract-r-tests.mjs — R-bucket tests only.
// Review, then: node scripts/test-tiers.mjs archive --bucket R
// 54-02 (FILE-05/06): the captured-body host frames are a typed, inert wire
// contract. Pure source assertions on the type-only protocol module.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import * as path from "node:path";

const source = () => readFileSync(path.resolve(__dirname, "../../src/wire/protocol.ts"), "utf8");

describe("captured-body protocol frames (54-02)", () => {
  it("exports answer, body, refusal and copy-outcome frame types in the HostMessage union", () => {
    const text = source();
    for (const frame of [
      "captured/answer",
      "captured/body",
      "captured/refused",
      "captured/copy-outcome",
      "captured/copy-text",
    ]) {
      assert.ok(text.includes(`t: "${frame}"`), `missing host frame ${frame}`);
    }
  });

  it("carries a diff body as separate sides and a raw body as its own text", () => {
    const text = source();
    const body = text.slice(text.indexOf('export type CapturedBodyBodyFrame'));
    const end = body.indexOf("\n\n");
    const frame = body.slice(0, end === -1 ? 400 : end);
    assert.ok(/kind: "diff"; oldText: string \| null; newText: string/.test(frame), "a diff body declares both sides");
    assert.ok(/kind: "raw"; text: string/.test(frame), "a raw body declares its own text");
    assert.ok(!/\btext\s*:/.test(frame.slice(0, frame.indexOf("kind: \"raw\""))), "the diff arm carries no joined text field");
  });

  it("constructs body, refusal and copy-outcome variants with literal discriminants", () => {
    const text = source();
    for (const reason of ["missing", "truncated", "unavailable", "stale", "child-scope-unavailable"]) {
      assert.ok(text.includes(`"${reason}"`), `refusal reason ${reason} is missing`);
    }
    for (const outcome of ["copied", "missing", "no-adapter", "failed"]) {
      assert.ok(text.includes(`"${outcome}"`), `copy outcome ${outcome} is missing`);
    }
  });
});
