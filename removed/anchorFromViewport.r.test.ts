// Extracted from ./anchorFromViewport.test.ts by scripts/extract-r-tests.mjs — R-bucket tests only.
// Review, then: node scripts/test-tiers.mjs archive --bucket R
// 48-WR-03 (TAB-02): the reading anchor is the first row under the viewport
// top. The unseen marker is a direct child of the timeline with no item id —
// a separator, never a reading position. When it is the first visible child,
// the anchor must still name the row below it.

import assert from "node:assert/strict";
import { join } from "node:path";
import { Element, loadWebviewModule, minimalContext } from "./support/fakeDom.js";

type Mounted = {
  replaceSnapshot(items: unknown[], target: Record<string, unknown>): void;
  setUnseenMarker(itemId: string | null): void;
  anchorFromViewport(): string | undefined;
}; // fakeDom default offsetHeight per row

const items = ["r0", "r1", "r2", "r3"].map(id => ({ type: "notice", id, text: id }));

function mount(): { tl: Element; view: Mounted } {
  const env = minimalContext();
  const prefsModule = loadWebviewModule(env.context, join(__dirname, "..", "src", "webview", "viewPreferences.js"));
  const ViewPreferences = prefsModule.ViewPreferences as new () => unknown;
  const create = loadWebviewModule(env.context, join(__dirname, "..", "src", "webview", "timelineView.js"))
    .createTimelineView as (el: Element, env: Record<string, unknown>) => Mounted;
  const tl = new Element("div");
  tl.isRoot = true;
  tl.clientHeight = 200;
  const view = create(tl, {
    chatId: () => "c",
    scope: () => "root",
    prefs: new ViewPreferences(),
    emit: () => undefined,
    onCrashSeen: () => undefined,
    onViewport: () => undefined,
  });
  view.replaceSnapshot(items, {});
  return { tl, view };
}

describe("timelineView.anchorFromViewport (48-WR-03)", () => {

  it("still names the first row when the marker precedes it", () => {
    const { tl, view } = mount();
    view.setUnseenMarker("r0");
    tl.scrollTop = 5; // the marker alone crosses the top edge
    assert.equal(view.anchorFromViewport(), "r0");
  });
});
