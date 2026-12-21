// UI refresh stage 4: a snapshot replay rebuilds every transcript row. The
// browser keeps the reader on the exact pixel it sat on (the anchor protocol
// carries row ids only); the native mount keeps its shipped row-top restore.

import assert from "node:assert/strict";
import { join } from "node:path";
import { loadWebviewModule, minimalContext, type Element } from "./support/fakeDom.js";

const ITEMS = Array.from({ length: 30 }, (_, index) => ({
  type: "notice",
  id: `n-${index}`,
  text: `Message ${index}`,
}));

interface Mounted {
  view: { update(message: unknown): void };
  root: Element;
}

function mount(capabilities: Record<string, unknown>): Mounted {
  const env = minimalContext();
  const module = loadWebviewModule(env.context, join(__dirname, "..", "src", "webview", "chatMount.js"));
  const view = (module.mountChatView as (o: unknown) => { update(message: unknown): void })({
    root: env.root,
    bridge: { post: () => {}, subscribe: () => () => undefined, ready: () => undefined },
    capabilities,
  });
  return { view, root: env.root };
}

const timelineOf = (root: Element): Element => root.find((el) => el.dataset.role === "timeline")!;
const showChat = (view: Mounted["view"]): void => {
  view.update({ t: "view", view: "show-chat", chatId: "c", cwd: "/ws" });
};
const snapshot = (view: Mounted["view"], rev: number): void => {
  view.update({ t: "snapshot", chatId: "c", rev, items: ITEMS });
};
/** Park the reader 10px into row n-5 (rows are 20px tall in the harness). */
function parkReader(timeline: Element): void {
  timeline.clientHeight = 200;
  timeline.scrollTop = 110;
}

describe("reading position across a snapshot replay (UI refresh stage 4)", () => {
  it("refreshed: a replay keeps the reader's exact intra-row offset", () => {
    const { view, root } = mount({ presentation: "refreshed" });
    showChat(view);
    snapshot(view, 1);
    const timeline = timelineOf(root);
    parkReader(timeline);
    snapshot(view, 2);
    assert.equal(timeline.scrollTop, 110, "the reader does not move on a replay");
  });

  it("native: the shipped row-top restore is untouched", () => {
    const { view, root } = mount({});
    showChat(view);
    snapshot(view, 1);
    const timeline = timelineOf(root);
    parkReader(timeline);
    snapshot(view, 2);
    assert.equal(timeline.scrollTop, timeline.scrollHeight, "the native replay still targets the bottom");
  });
});
