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
};

const ROW = 20; // fakeDom default offsetHeight per row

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

const rowIndex = (tl: Element, id: string): number =>
  tl.children.findIndex(row => row.dataset.id === id);

describe("timelineView.anchorFromViewport (48-WR-03)", () => {
  it("names the first row under the viewport top when no marker is present", () => {
    const { tl, view } = mount();
    tl.scrollTop = ROW + 5; // row r1 straddles the top edge
    assert.equal(view.anchorFromViewport(), "r1");
  });

  it("skips the unseen marker when it is the first visible child", () => {
    const { tl, view } = mount();
    view.setUnseenMarker("r2");
    const marker = tl.children.find(row => row.dataset.role === "unseen-marker");
    assert.ok(marker, "the marker is a direct child of the timeline");
    assert.equal(marker!.dataset.id, undefined, "the marker names no item");
    assert.equal(rowIndex(tl, "r2") - 1, tl.children.indexOf(marker!), "the marker sits immediately before r2");

    // Marker top = 2 rows - scrollTop; r1's bottom is above the top edge.
    tl.scrollTop = 2 * ROW + 5;
    assert.equal(view.anchorFromViewport(), "r2", "the row below the marker is the reading position");
  });
});
