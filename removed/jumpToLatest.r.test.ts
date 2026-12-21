// Extracted from ./jumpToLatest.test.ts by scripts/extract-r-tests.mjs — R-bucket tests only.
// Review, then: node scripts/test-tiers.mjs archive --bucket R
// 37-01 (UXR-03): the deliberate return-to-latest control on the compiled
// webview bundle through the shared fake DOM. Geometry: 25 notice rows at the
// harness default offsetHeight 20 → scrollHeight 500 with clientHeight 100.

import assert from "node:assert/strict";
import { join } from "node:path";
import { Element, loadWebviewModule, minimalContext, renderer } from "./support/fakeDom.js";

interface DirectControl {
  root: Element;
  update(state: { detached: boolean; grewBelow: boolean }): void;
  setSuppressed(suppressed: boolean): void;
  dispose(): void;
}

/** 37-02: direct mount of the compiled control — the latch and suppression
 * semantics in isolation from timeline geometry. */
const directControl = (): DirectControl => {
  const env = minimalContext();
  const mod = loadWebviewModule(env.context, join(__dirname, "..", "src", "webview", "jumpToLatest.js"));
  const create = mod.createJumpToLatest as (env: Record<string, unknown>) => DirectControl;
  return create({ onJump: () => undefined, focusNewest: () => false });
};

const cueOf = (pill: Element): Element => {
  const cue = pill.find((el) => el.className === "jump-to-latest-cue");
  assert.ok(cue, "the cue span must exist inside the button");
  return cue!;
};

describe("jump to latest (UXR-03)", () => {

  it("clears the cue when the reader is back within the pin edge", () => {
    const ctl = directControl();
    const cue = cueOf(ctl.root);
    ctl.update({ detached: true, grewBelow: true });
    assert.ok(!cue.hasAttribute("hidden"));
    ctl.update({ detached: false, grewBelow: false });
    assert.ok(ctl.root.hasAttribute("hidden"), "pinned hides the pill");
    assert.ok(cue.hasAttribute("hidden"), "the cue clears with the return");
    assert.equal(ctl.root.getAttribute("aria-label"), "Jump to latest message");
  });

  it("mounts no control for an unavailable child", () => {
    const dom = renderer(false);
    dom.receive({
      t: "view", view: "show-child", chatId: "root-1", childId: "c1", cwd: "/ws",
      designation: "Subagent · Researcher",
      breadcrumb: [{ label: "Root", chatId: "root-1" }],
      pinnedNotice: "Assigned by Root.",
      cancelPermitted: true, cancelPending: false, historical: true, draft: null,
      unavailable: true,
    });
    assert.equal(dom.root.querySelectorAll(".jump-to-latest").length, 0, "no timeline, no control");
  });
});
