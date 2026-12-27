// 49-13 (D-20, VIEW-01; amendment A-1, T-49-45): the snapshot frame's optional
// viewport fields. The shared renderer prefers them when present; when absent
// (every native producer) the rendered tree and the scroll target are exactly
// what they were. Both halves run on the compiled webview bundle through the
// shared fake DOM harness (AGENTS.md: no private Element stub).

import assert from "node:assert/strict";
import { renderer, serializeTree, type Element } from "./support/fakeDom.js";

const ROW = 20; // fakeDom default row height
const items = Array.from({ length: 6 }, (_, i) => ({ type: "notice", id: `r${i}`, text: `row ${i}` }));

const view = (dom: ReturnType<typeof renderer>, extra: Record<string, unknown> = {}): void =>
  dom.receive({ t: "view", view: "show-chat", chatId: "c1", cwd: "/w", ...extra });
const snap = (dom: ReturnType<typeof renderer>, extra: Record<string, unknown> = {}): void =>
  dom.receive({ t: "snapshot", chatId: "c1", rev: 1, items, ...extra });
const scrollTop = (dom: ReturnType<typeof renderer>): number =>
  dom.root.querySelector("[data-role='timeline']")!.scrollTop;
const timeline = (dom: ReturnType<typeof renderer>): Element =>
  dom.root.querySelector("[data-role='timeline']")!;

describe("snapshot viewport fields (49-13, A-1)", () => {
  describe("native parity: absent fields behave exactly as before", () => {
    it("a saved anchor restores", () => {
      const dom = renderer(false);
      view(dom, { anchorItemId: "r2", pinned: false });
      snap(dom);
      assert.equal(scrollTop(dom), 2 * ROW);
    });

    it("pinned restores the bottom", () => {
      const dom = renderer(false);
      view(dom, { pinned: true });
      snap(dom);
      assert.equal(scrollTop(dom), 6 * ROW);
    });

    it("no extras restores the bottom", () => {
      const dom = renderer(false);
      view(dom);
      snap(dom);
      assert.equal(scrollTop(dom), 6 * ROW);
    });

    it("a later snapshot of the displayed chat leaves the reader where they are now", () => {
      const dom = renderer(false);
      view(dom, { anchorItemId: "r2", pinned: false });
      timeline(dom).clientHeight = 2 * ROW;
      snap(dom);
      timeline(dom).scrollTop = 1 * ROW;
      snap(dom, { rev: 2 });
      assert.equal(scrollTop(dom), 1 * ROW, "not back at the place of the view");
    });

    it("the fields change only the scroll target, never the rendered tree", () => {
      const plain = renderer(false);
      view(plain, { anchorItemId: "r2", pinned: false });
      snap(plain);

      const carried = renderer(false);
      view(carried, { anchorItemId: "r2", pinned: false });
      snap(carried, { anchorItemId: "r4", pinned: false });

      assert.equal(serializeTree(carried.root), serializeTree(plain.root), "identical DOM");
      assert.notEqual(scrollTop(carried), scrollTop(plain), "only the scroll target moved");
    });
  });

  describe("the snapshot's own fields win", () => {

    it("the in-place install case: a later snapshot needs no show-chat", () => {
      const dom = renderer(false);
      view(dom, { anchorItemId: "r2", pinned: false });
      snap(dom, { anchorItemId: "r4", pinned: false });
      snap(dom, { anchorItemId: "r1", pinned: false });
      assert.equal(scrollTop(dom), 1 * ROW);
    });

    it("a snapshot that names only pinned replaces the pair and lands at the bottom", () => {
      const dom = renderer(false);
      view(dom, { anchorItemId: "r2" });
      snap(dom, { pinned: true });
      assert.equal(scrollTop(dom), 6 * ROW);
    });

    it("an unknown snapshot anchor degrades to the bottom, never to the old anchor", () => {
      const dom = renderer(false);
      view(dom, { anchorItemId: "r2" });
      snap(dom, { anchorItemId: "nope", pinned: false });
      assert.equal(scrollTop(dom), 6 * ROW);
    });
  });

  describe("precedence is unchanged: first-unseen > anchor > pinned > bottom", () => {
    it("first unseen outranks the snapshot anchor", () => {
      const dom = renderer(false);
      view(dom, { anchorItemId: "r2" });
      snap(dom, { anchorItemId: "r4", firstUnseenItemId: "r3" });
      assert.equal(scrollTop(dom), 3 * ROW);
    });

    it("the first-unseen marker is still placed on its row", () => {
      const dom = renderer(false);
      dom.receive({ t: "view", view: "show-chat", chatId: "c1", cwd: "/w", showUnseenMarker: true });
      snap(dom, { anchorItemId: "r4", firstUnseenItemId: "r3" });
      const marker = timeline(dom).children.find((child) => child.dataset.role === "unseen-marker");
      assert.ok(marker, "the marker survives a snapshot carrying the viewport fields");
    });
  });
});
