// Extracted from ./contextFooter.test.ts by scripts/extract-r-tests.mjs — R-bucket tests only.
// Review, then: node scripts/test-tiers.mjs archive --bucket R
// UI-06 (04-05): usage_update → {kind:"usage"} envelope → aggregate per-chat
// field → show-chat/session-meta tail → context footer with thresholds,
// placeholder, persistence, and reload restore.

import assert from "node:assert/strict";
import { renderer } from "./support/fakeDom.js";

const text = (t: string) => ({ type: "text", text: t });

describe("context footer (UI-06)", () => {

  describe("renderer-level: footer strings, thresholds, persistence", () => {
    const footerOf = (r: ReturnType<typeof renderer>) =>
      r.root.find((el) => el.dataset.role === "ctx-footer")!;

    it("shows `Context unavailable` before the first report", () => {
      const r = renderer();
      const footer = footerOf(r);
      assert.equal(footer.textContent, "Context unavailable");
      assert.equal(footer.className, "ctx-footer");
    });
  });
});
