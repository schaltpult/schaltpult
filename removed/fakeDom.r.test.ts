// Extracted from ./fakeDom.test.ts by scripts/extract-r-tests.mjs — R-bucket tests only.
// Review, then: node scripts/test-tiers.mjs archive --bucket R
// 06.2-03 Task 1: shared fakeDom harness fidelity — browser-standard parentage,
// listener disposal, and importer-relative VM module resolution with a correct
// per-VM cache. Runs the REAL compiled renderer plus nested pure imports.

import assert from "node:assert/strict";
import { renderer } from "./support/fakeDom";

describe("fakeDom harness (06.2-03)", () => {

  it("loads the real compiled renderer with its nested statusBar import in the same context", () => {
    // dist-test/src/vscode/main.js requires ./statusBar — the loader must
    // execute both modules against one ambient document.
    const r = renderer();
    assert.ok(r.root.children.length > 0, "renderer produced a tree");
    assert.ok(r.root.find((el) => el.dataset.role === "timeline"), "timeline rendered via the compiled bundle");
  });
});
