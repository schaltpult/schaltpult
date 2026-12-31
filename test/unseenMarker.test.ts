// 48-14 (READ-01/READ-02, UI-SPEC §10.2): the first-unseen transcript marker.
// Additive and browser-only: the native VSIX omits `showUnseenMarker`, so its
// rendered tree must stay byte-identical for the same snapshot.

import assert from "node:assert/strict";
import { renderer, serializeTree, textOf, type Element } from "./support/fakeDom.js";

const ROW = 20; // fakeDom default offsetHeight per row

const items = ["i1", "i2", "i3", "i4"].map((id) => ({ type: "notice", id, text: id }));

type Dom = ReturnType<typeof renderer>;

const view = (dom: Dom, extra: Record<string, unknown> = {}): void =>
  dom.receive({ t: "view", view: "show-chat", chatId: "c", cwd: "/w", ...extra });

/** Browser mount: the host-only flag rides the show-chat view. */
const browserView = (dom: Dom, extra: Record<string, unknown> = {}): void =>
  view(dom, { showUnseenMarker: true, ...extra });

const snap = (dom: Dom, firstUnseenItemId: string | null | undefined): void =>
  dom.receive({
    t: "snapshot", chatId: "c", rev: 1, items,
    ...(firstUnseenItemId === undefined ? {} : { firstUnseenItemId }),
  });

const timeline = (dom: Dom): Element => dom.root.querySelector("[data-role='timeline']")!;
const markers = (dom: Dom): Element[] => timeline(dom).querySelectorAll(".chat-unseen-marker");
const marker = (dom: Dom): Element | undefined => markers(dom)[0];

/** The row the marker sits immediately before, if any. */
const rowAfterMarker = (dom: Dom): string | undefined => {
  const tl = timeline(dom);
  const found = marker(dom);
  if (found === undefined) return undefined;
  return tl.children[tl.children.indexOf(found) + 1]?.dataset.id;
};

describe("first-unseen transcript marker (48-14)", () => {
  it("renders exactly one separator immediately before the first-unseen row inside the timeline", () => {
    const dom = renderer(false);
    browserView(dom);
    snap(dom, "i2");

    const found = markers(dom);
    assert.equal(found.length, 1, "exactly one marker per transcript");
    const m = found[0]!;
    assert.equal(m.className, "chat-unseen-marker");
    assert.equal(m.dataset.role, "unseen-marker");
    assert.equal(m.getAttribute("role"), "separator");
    assert.equal(m.getAttribute("aria-label"), "New since your last view");
    assert.equal(textOf(m), "New since your last view");
    assert.ok(m.closest("[data-role='timeline']"), "inside the timeline scroll container");
    assert.equal(rowAfterMarker(dom), "i2", "immediately before the first-unseen item");

    const lines = m.querySelectorAll(".marker-line");
    assert.equal(lines.length, 2, "a hairline either side of the text");
    assert.ok(lines.every((line) => line.getAttribute("aria-hidden") === "true"));
    assert.equal(m.querySelectorAll(".marker-text").length, 1);
  });

  it("moves on an unseen frame, removes on null, and ignores unknown ids and foreign chats", () => {
    const dom = renderer(false);
    browserView(dom);
    snap(dom, "i2");

    dom.receive({ t: "unseen", chatId: "c", firstUnseen: { itemId: "i3", revision: 2 } });
    assert.equal(rowAfterMarker(dom), "i3");

    dom.receive({ t: "unseen", chatId: "other", firstUnseen: { itemId: "i1", revision: 2 } });
    assert.equal(rowAfterMarker(dom), "i3", "a foreign chat's frame is not ours to render");

    dom.receive({ t: "unseen", chatId: "c", firstUnseen: null });
    assert.equal(marker(dom), undefined, "null removes it with no announcement");

    dom.receive({ t: "unseen", chatId: "c", firstUnseen: { itemId: "missing", revision: 3 } });
    assert.equal(marker(dom), undefined, "an unknown id renders nothing and never throws");
  });

  it("keeps the marker before the same item across a snapshot re-render", () => {
    const dom = renderer(false);
    browserView(dom);
    snap(dom, "i2");
    dom.receive({ t: "snapshot", chatId: "c", rev: 2, items, firstUnseenItemId: "i2" });
    assert.equal(rowAfterMarker(dom), "i2");
    assert.equal(markers(dom).length, 1, "a rebuild never duplicates the marker");
  });

  it("re-anchors the marker when the unseen frame arrives before its live append", () => {
    const dom = renderer(false);
    browserView(dom);
    snap(dom, null);
    // The server posts `unseen` before it delivers the append that names the row.
    dom.receive({ t: "unseen", chatId: "c", firstUnseen: { itemId: "live-1", revision: 2 } });
    assert.equal(marker(dom), undefined, "no row to anchor to yet");
    dom.receive({
      t: "op", chatId: "c", rev: 2,
      op: { kind: "append", item: { type: "notice", id: "live-1", text: "new" } },
    });
    assert.equal(rowAfterMarker(dom), "live-1", "the append places the retained marker");
  });

  it("3d.6: never places the marker before the transcript's first row", () => {
    const dom = renderer(false);
    browserView(dom);
    // A fresh chat whose first unseen row is also its first row: there is no
    // content above it, so a "new since your last view" boundary is false.
    snap(dom, "i1");
    assert.equal(marker(dom), undefined, "no separator above the first row");
    dom.receive({ t: "unseen", chatId: "c", firstUnseen: { itemId: "i1", revision: 2 } });
    assert.equal(marker(dom), undefined, "a live first-unseen frame at the top renders nothing either");
    // The same id once a row precedes it is a real boundary again.
    snap(dom, "i2");
    assert.equal(rowAfterMarker(dom), "i2");
    // A later append re-places the marker before the same row: the marker
    // itself is never counted as the content above the boundary.
    dom.receive({
      t: "op", chatId: "c", rev: 4,
      op: { kind: "append", item: { type: "notice", id: "i5", text: "i5" } },
    });
    assert.equal(rowAfterMarker(dom), "i2", "the marker survives a re-place before the same row");
  });

  it("native (flag-less) snapshot renders no marker and its tree ignores firstUnseenItemId", () => {
    const native = renderer(false);
    view(native);
    snap(native, "i2");
    assert.equal(marker(native), undefined, "the native path never draws the marker");
    assert.ok(!serializeTree(native.root).includes("chat-unseen-marker"));

    // The browser-only carrier must not alter the native tree for the same
    // rows: the flag-less render is identical whether or not the id rides the
    // snapshot (merely choosing the scroll stop).
    const baseline = renderer(false);
    view(baseline);
    snap(baseline, undefined);
    assert.equal(serializeTree(timeline(native)), serializeTree(timeline(baseline)));
  });

  it("first-unseen still wins over the anchor when the marker is rendered", () => {
    const dom = renderer(false);
    browserView(dom, { anchorItemId: "i1", pinned: false });
    snap(dom, "i3");
    // i1 + i2 = 40px, the marker adds one harness row before i3.
    assert.equal(timeline(dom).scrollTop, 3 * ROW);
  });

  it("says at the mark what came, counts open requests as they are now, claims no file count, and is never a live region", () => {
    const dom = renderer(false);
    browserView(dom);
    dom.receive({
      t: "snapshot", chatId: "c", rev: 1, firstUnseenItemId: "a1",
      items: [
        { type: "user", id: "u0", text: "go" },
        { type: "agent", id: "a1", text: "done", html: "done" },
        { type: "tool", id: "t1", toolCallId: "t1", title: "Edit", kind: "edit", status: "done", content: "", html: "", diffs: [{ path: "/w/a.ts", oldText: "x\n", newText: "y\n", oldTruncated: false, newTruncated: false, oldHtml: "", newHtml: "", previewHtml: "" }], blocks: [{ kind: "diff", index: 0 }] },
      ],
    });
    const m = marker(dom)!;
    assert.equal(m.getAttribute("aria-label"), "Since you left: 1 turn finished");
    assert.equal(textOf(m), "Since you left: 1 turn finished");
    assert.equal(m.getAttribute("aria-live"), null, "not a live region");
    const permission = { kind: "permission", interactionId: "p1", title: "Run", toolKind: "execute", rawInput: "", locations: [], options: [] };
    const question = { kind: "elicitation", interactionId: "q1", mode: "form", message: "Which?", fields: [] };
    dom.receive({ t: "interactions", chatId: "c", interactions: [permission, question], autoApprove: false });
    assert.equal(marker(dom)!.getAttribute("aria-label"), "Since you left: 1 turn finished, 1 question open, 1 permission request open");
    assert.equal(marker(dom)!.querySelectorAll(".marker-link").length, 2, "the question and the permission request lead somewhere");
    // The same total with one kind answered: the wording still follows the kinds.
    dom.receive({ t: "interactions", chatId: "c", interactions: [permission], autoApprove: false });
    assert.equal(marker(dom)!.getAttribute("aria-label"), "Since you left: 1 turn finished, 1 permission request open");
    dom.receive({ t: "interactions", chatId: "c", interactions: [], autoApprove: false });
    assert.equal(marker(dom)!.getAttribute("aria-label"), "Since you left: 1 turn finished");
    // Repeating the same state writes nothing new and announces nothing.
    const text = marker(dom)!.querySelector(".marker-text")!;
    dom.receive({ t: "interactions", chatId: "c", interactions: [], autoApprove: false });
    assert.equal(marker(dom)!.querySelector(".marker-text"), text);
  });

  it("keeps the reading place when the marker appears or goes above it", () => {
    const dom = renderer(false);
    browserView(dom);
    const many = Array.from({ length: 8 }, (_, index) => ({ type: "notice", id: `j${index + 1}`, text: `j${index + 1}` }));
    dom.receive({ t: "snapshot", chatId: "c", rev: 1, items: many });
    const tl = timeline(dom);
    tl.clientHeight = ROW;
    tl.scrollTop = 3 * ROW;
    dom.receive({ t: "unseen", chatId: "c", firstUnseen: { itemId: "j2", revision: 2 } });
    assert.equal(tl.scrollTop, 4 * ROW, "the marker inserted above the reader moved the scroll with the text");
    dom.receive({ t: "unseen", chatId: "c", firstUnseen: null });
    assert.equal(tl.scrollTop, 3 * ROW, "removing the marker restored the reading place");
  });

  it("a hidden first-unseen row puts the marker and the scroll at the next shown row", () => {
    const dom = renderer(false);
    const mixed = [
      items[0], { type: "tool", id: "t1", toolCallId: "t1", title: "Read", kind: "read", status: "completed", html: "" }, items[1], items[2],
    ];
    browserView(dom, { displayDefaults: { reasoningMode: "auto", toolMode: "hide" } });
    dom.receive({ t: "snapshot", chatId: "c", rev: 1, items: mixed, firstUnseenItemId: "t1" });
    assert.equal(rowAfterMarker(dom), "i2");
    assert.notEqual(timeline(dom).scrollTop, timeline(dom).scrollHeight, "not at the bottom");
    dom.receive({ t: "display-defaults", displayDefaults: { reasoningMode: "auto", toolMode: "show" } });
    assert.equal(rowAfterMarker(dom), "t1", "shown again, the row has its marker");
    dom.receive({ t: "display-defaults", displayDefaults: { reasoningMode: "auto", toolMode: "hide" } });
    assert.equal(rowAfterMarker(dom), "i2", "hidden while displayed");
  });
});
