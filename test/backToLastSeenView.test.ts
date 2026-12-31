// The "Back to last seen" link in the compiled web view through the shared
// fake DOM: the host flow from a snapshot with unseen text, to the end, back
// to the remembered row, and every way the link leaves.

import assert from "node:assert/strict";
import { flushMicrotasks } from "./support/ticks.js";
import { renderer, type Element } from "./support/fakeDom.js";

type Dom = ReturnType<typeof renderer>;

const items = (count: number): Record<string, unknown>[] =>
  Array.from({ length: count }, (_, i) => ({ type: "notice", id: `r${i}`, text: `row ${i}` }));

function open(extra: Record<string, unknown> = {}): { dom: Dom; tl: Element } {
  const dom = renderer(false);
  dom.receive({ t: "view", view: "show-chat", chatId: "c", cwd: "/w", showUnseenMarker: true, ...extra });
  const tl = dom.root.querySelector("[data-role='timeline']")!;
  tl.clientHeight = 100;
  return { dom, tl };
}

const backOf = (dom: Dom): Element => dom.root.find(e => e.classList.contains("back-to-last-seen"))!;
const jumpOf = (dom: Dom): Element => dom.root.find(e => e.classList.contains("jump-to-latest"))!;
const rowOf = (dom: Dom, id: string): Element => dom.root.querySelector(`[data-id='${id}']`)!;

function snapshot(dom: Dom, count = 16, firstUnseenItemId = "r5"): void {
  dom.receive({ t: "snapshot", chatId: "c", rev: 1, items: items(count), firstUnseenItemId });
}

function scrollToEnd(tl: Element): void {
  tl.scrollTop = tl.scrollHeight - tl.clientHeight;
  tl.dispatch("scroll");
}

function offsetFromTop(tl: Element, el: Element): number {
  return el.getBoundingClientRect().top - tl.getBoundingClientRect().top;
}

function append(dom: Dom, rev: number, id: string): void {
  dom.receive({ t: "op", chatId: "c", rev, op: { kind: "append", item: { type: "notice", id, text: id } } });
}

describe("the back-to-last-seen link in the web view", () => {
  it("appears above the view, returns to the row with the line above it, and focuses it from the keyboard", () => {
    const { dom, tl } = open();
    snapshot(dom);
    const back = backOf(dom);
    assert.equal(back.tag, "button");
    assert.equal(back.getAttribute("type"), "button");
    assert.equal(back.getAttribute("aria-label"), "Back to last seen");
    assert.equal(back.textContent, "Back to last seen");
    assert.ok(!back.hasAttribute("aria-live"), "not a live region");
    assert.equal(back.parent!.className, "transcript-controls");
    assert.ok(back.hasAttribute("hidden"), "no link at first-unseen arrival while the place is in view");

    scrollToEnd(tl);
    assert.ok(!back.hasAttribute("hidden"), "the link is offered at the end while the place is above");
    const sentBefore = dom.sent.length;
    back.click();
    assert.equal(dom.sent.length, sentBefore, "using the link sends nothing");
    const marker = dom.root.find(e => e.classList.contains("chat-unseen-marker"))!;
    const row = rowOf(dom, "r5");
    assert.equal(offsetFromTop(tl, marker), 0, "the new-text line is at the top");
    assert.equal(offsetFromTop(tl, row), 20, "the first unseen row is directly under it");
    assert.equal(dom.document.activeElement, row, "keyboard activation focuses the row");
    assert.ok(back.hasAttribute("hidden"));
    assert.ok(!jumpOf(dom).hasAttribute("hidden"), "Jump to latest is offered from the earlier place");
  });

  it("keeps the link after the new-text line is acknowledged and scrolls the row itself to the top", () => {
    const { dom, tl } = open();
    snapshot(dom);
    scrollToEnd(tl);
    const back = backOf(dom);
    assert.ok(!back.hasAttribute("hidden"));
    dom.receive({ t: "unseen", chatId: "c", firstUnseen: null });
    assert.equal(dom.root.find(e => e.classList.contains("chat-unseen-marker")), undefined);
    assert.ok(!back.hasAttribute("hidden"), "the remembered row outlives the acknowledged marker");
    back.click();
    assert.equal(offsetFromTop(tl, rowOf(dom, "r5")), 0);
  });

  it("goes when the place is scrolled into view, the user sends, leaves or the row is removed", async () => {
    {
      const { dom, tl } = open();
      snapshot(dom);
      scrollToEnd(tl);
      const back = backOf(dom);
      assert.ok(!back.hasAttribute("hidden"));
      const place = rowOf(dom, "r5");
      tl.scrollTop = offsetFromTop(tl, place) + tl.scrollTop;
      tl.dispatch("scroll");
      assert.ok(back.hasAttribute("hidden"), "reached by scrolling");
      scrollToEnd(tl);
      assert.ok(back.hasAttribute("hidden"), "and not offered again after reaching it");
    }
    {
      const { dom, tl } = open();
      snapshot(dom);
      scrollToEnd(tl);
      const input = dom.root.querySelector("[data-role='composer-input']")!;
      input.value = "another";
      input.dispatch("keydown", { key: "Enter" });
      assert.equal(dom.sent.filter(m => m.command === "chat/send").length, 1);
      assert.ok(backOf(dom).hasAttribute("hidden"), "sending a message forgets the place");
    }
    {
      const { dom, tl } = open();
      snapshot(dom);
      scrollToEnd(tl);
      dom.receive({ t: "view", view: "show-chat", chatId: "c2", cwd: "/w", showUnseenMarker: true });
      const tl2 = dom.root.querySelector("[data-role='timeline']")!;
      tl2.clientHeight = 100;
      dom.receive({ t: "snapshot", chatId: "c2", rev: 1, items: items(8) });
      assert.ok(backOf(dom).hasAttribute("hidden"), "leaving the chat forgets its place");
    }
    {
      const { dom, tl } = open();
      snapshot(dom);
      scrollToEnd(tl);
      dom.receive({ t: "op", chatId: "c", rev: 2, op: { kind: "remove", id: "r5" } });
      await flushMicrotasks();
      assert.ok(backOf(dom).hasAttribute("hidden"), "removing the row forgets the place");
    }
  });

  it("follows the nearest shown row when display modes hide the remembered row", () => {
    const { dom, tl } = open({ displayDefaults: { reasoningMode: "auto", toolMode: "hide" } });
    const mixed = [
      { type: "notice", id: "r0", text: "before" },
      { type: "tool", id: "t1", toolCallId: "t1", title: "Read", kind: "read", status: "done", content: "", html: "" },
      { type: "notice", id: "r1", text: "after" },
      ...items(14).map((item, n) => ({ ...item, id: `n${n}` })),
    ];
    dom.receive({ t: "snapshot", chatId: "c", rev: 1, items: mixed, firstUnseenItemId: "t1" });
    scrollToEnd(tl);
    backOf(dom).click();
    const marker = dom.root.find(e => e.classList.contains("chat-unseen-marker"))!;
    assert.equal(offsetFromTop(tl, marker), 0);
    assert.equal(offsetFromTop(tl, rowOf(dom, "r1")), 20, "goes to the nearest shown row");
  });

  it("stays off for output while present, returns after being away again, and keeps following off until Jump to latest", async () => {
    const fresh = open();
    fresh.dom.receive({ t: "snapshot", chatId: "c", rev: 1, items: items(10) });
    scrollToEnd(fresh.tl);
    const back = backOf(fresh.dom);
    assert.ok(back.hasAttribute("hidden"));

    // Output while the user is present and reading does not offer the link.
    fresh.dom.receive({ t: "unseen", chatId: "c", firstUnseen: { itemId: "r10", revision: 2 } });
    append(fresh.dom, 2, "r10");
    await flushMicrotasks();
    scrollToEnd(fresh.tl);
    assert.ok(back.hasAttribute("hidden"), "present output is not remembered");

    // Away again: a new first-unseen row is remembered, even after the marker is gone.
    fresh.dom.receive({ t: "unseen", chatId: "c", firstUnseen: null });
    (fresh.dom.document as unknown as { visibilityState: string }).visibilityState = "hidden";
    fresh.dom.receive({ t: "unseen", chatId: "c", firstUnseen: { itemId: "r11", revision: 3 } });
    for (let i = 11; i <= 30; i++) append(fresh.dom, i + 2, `r${i}`);
    await flushMicrotasks();
    (fresh.dom.document as unknown as { visibilityState: string }).visibilityState = "visible";
    scrollToEnd(fresh.tl);
    assert.ok(!back.hasAttribute("hidden"), "away again brings the link for the new row");
    const marker = fresh.dom.root.find(e => e.classList.contains("chat-unseen-marker"))!;
    back.click();
    assert.equal(offsetFromTop(fresh.tl, marker), 0, "the marker line is at the top");
    assert.equal(offsetFromTop(fresh.tl, rowOf(fresh.dom, "r11")), 20);

    // After the link, new output is not followed until Jump to latest.
    const atPlace = fresh.tl.scrollTop;
    append(fresh.dom, 40, "after");
    await flushMicrotasks();
    assert.equal(fresh.tl.scrollTop, atPlace, "following new output stays off");
    assert.ok(!jumpOf(fresh.dom).hasAttribute("hidden"));
    jumpOf(fresh.dom).click();
    assert.equal(fresh.tl.scrollTop, fresh.tl.scrollHeight);
    append(fresh.dom, 41, "after2");
    await flushMicrotasks();
    assert.equal(fresh.tl.scrollTop, fresh.tl.scrollHeight, "Jump to latest follows again");
  });

  it("a pointer activation does not move focus", () => {
    const { dom, tl } = open();
    snapshot(dom);
    scrollToEnd(tl);
    const back = backOf(dom);
    assert.equal(back.dispatch("pointerdown"), true, "pointerdown prevents the default focus transfer");
    back.dispatch("click");
    assert.notEqual(dom.document.activeElement, rowOf(dom, "r5"));
    assert.equal(offsetFromTop(tl, rowOf(dom, "r5")), 20, "the marker line is still above the row");
  });
});
