// Extracted from ./childRecoveryRenderer.test.ts by scripts/extract-r-tests.mjs — R-bucket tests only.
// Review, then: node scripts/test-tiers.mjs archive --bucket R
// 56-10 (SUB-12, UI-SPEC §11.2/§14.1): the browser sink for the host's child
// recovery frame. One inert, scoped, labelled banner inside the displayed
// child's shell — textContent only, hidden for the explicit `none` clear, and
// never created unless the host sends the frame (native output byte-neutral).
//
// Shared fake-DOM harness only (AGENTS.md): the compiled webview bundle runs
// against test/support/fakeDom.ts. No private Element stub here.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { renderer, serializeTree, type Element as FakeElement } from "./support/fakeDom.js";

type R = ReturnType<typeof renderer>;
type Frames = Record<string, unknown>[];

const bannerOf = (r: R): FakeElement | undefined => r.root.querySelector("#child-recovery-banner");

const fixture = (name: string): Frames =>
  JSON.parse(readFileSync(join(__dirname, "..", "..", "test", "fixtures", "childRecovery", name), "utf8")) as Frames;

describe("child recovery renderer (56-10, SUB-12) — scoped inert banner", () => {

  it("renders a native child sequence byte-identically to the pre-change baseline and never creates the banner", () => {
    const r = renderer(false);
    for (const frame of fixture("nativeChildViewFrames.json")) r.receive(frame);
    assert.equal(bannerOf(r), undefined, "a native sequence carries no recovery banner");
    assert.deepEqual(
      JSON.parse(serializeTree(r.root)),
      JSON.parse(readFileSync(join(__dirname, "..", "..", "test", "fixtures", "childRecovery", "nativeChildView.baseline.json"), "utf8")),
      "the installed DOM is byte-identical to the baseline captured before this change",
    );
  });
});
