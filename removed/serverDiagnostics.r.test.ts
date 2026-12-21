// Extracted from ./serverDiagnostics.test.ts by scripts/extract-r-tests.mjs — R-bucket tests only.
// Review, then: node scripts/test-tiers.mjs archive --bucket R
// 40-15-03 (AM-10, T-40-31): diagnostic retention and privacy edges. The
// ring is bounded exactly at its limits, drop-oldest is explicit, reads are
// non-mutating, hostile framing is escaped, and neither argv nor env values
// ever reach a projection — while the authorized consent preview is untouched.
import assert from "node:assert/strict";
import { createDiagnostics, DEFAULT_PROJECT_LIMIT, DEFAULT_CHAT_LIMIT, type DiagnosticInput } from "../src/server/diagnostics.js";

const text = (value: string, chatId?: string): DiagnosticInput => ({ kind: "stderr", text: value, ...(chatId ? { chatId } : {}) });

describe("diagnostics ring retention (40-15)", () => {
  it("defaults are 500/project and 100/chat", () => {
    const diagnostics = createDiagnostics();
    for (let i = 0; i < 501; i++) diagnostics.record("p", text(`line ${i}`));
    assert.equal(DEFAULT_PROJECT_LIMIT, 500);
    assert.equal(DEFAULT_CHAT_LIMIT, 100);
    const snapshot = diagnostics.read("p");
    assert.equal(snapshot?.entries.length, 500);
    assert.equal(snapshot?.truncated.project, 1);
    assert.equal(snapshot?.entries[0]?.kind, "stderr");
  });
});
