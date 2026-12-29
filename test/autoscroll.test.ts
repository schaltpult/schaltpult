// UI-05 autoscroll (04-04 Task 1): pinned-only follow with growth
// compensation, batched once per message flush, on the compiled webview bundle
// through the shared fake DOM (rows default to offsetHeight 20 → ROW px each).

import assert from "node:assert/strict";
import { renderer, type Element } from "./support/fakeDom.js";
import { flushMicrotasks } from "./support/ticks.js";

const ROW = 20; // fakeDom default offsetHeight per row

const timelineOf = (dom: ReturnType<typeof renderer>): Element => dom.root.querySelector("[data-role='timeline']")!;
const snap = (dom: ReturnType<typeof renderer>, n: number): void => {
  dom.receive({
    t: "snapshot", chatId: "c", rev: 1,
    items: Array.from({ length: n }, (_, i) => ({ type: "notice", id: `r${i}`, text: `row ${i}` })),
  });
};
const append = (dom: ReturnType<typeof renderer>, id: string): void =>
  dom.receive({ t: "op", chatId: "c", rev: 2, op: { kind: "append", item: { type: "notice", id, text: "x" } } });
const patch = (dom: ReturnType<typeof renderer>, id: string): void =>
  dom.receive({ t: "op", chatId: "c", rev: 2, op: { kind: "patch", id, patch: { type: "notice", id, text: "grown" } } });
/** A page whose layout changes reach the resize observers on call. */
const resizable = (): { dom: ReturnType<typeof renderer>; resize: () => void } => {
  const observers: Array<() => void> = [];
  class ResizeObserver {
    constructor(callback: () => void) { observers.push(callback); }
    observe(): void {}
    unobserve(): void {}
    disconnect(): void {}
  }
  const dom = renderer(false, {}, false, false, { ResizeObserver });
  return { dom, resize: () => { for (const callback of observers) callback(); } };
};

describe("autoscroll (UI-05)", () => {
  it("a pinned append follows the new bottom", async () => {
    const dom = renderer(false);
    dom.receive({ t: "view", view: "show-chat", chatId: "c", cwd: "/w" });
    const tl = timelineOf(dom);
    tl.clientHeight = 50;
    snap(dom, 5); // height 100; snapshot render pins to bottom
    tl.scrollTop = 50; // distance-to-bottom 0 → pinned
    append(dom, "new");
    await flushMicrotasks();
    assert.equal(tl.scrollTop, 6 * ROW, "pinned append scrolls to the new bottom");
  });

  it("a patch growing a row above the viewport compensates by the delta", async () => {
    const dom = renderer(false);
    dom.receive({ t: "view", view: "show-chat", chatId: "c", cwd: "/w" });
    const tl = timelineOf(dom);
    tl.clientHeight = 60;
    snap(dom, 10); // height 200
    tl.scrollTop = 40; // rows r0..r1 above the viewport top; distance 100 > 40
    patch(dom, "r0"); // replaces the row synchronously…
    dom.rows()[0].offsetHeight = 120; // …then the flush sees it grown by 100
    await flushMicrotasks();
    assert.equal(tl.scrollTop, 140, "scrollTop += the above-viewport growth delta");
  });

  it("a row that reaches into the viewport grows below the reader", async () => {
    const dom = renderer(false);
    dom.receive({ t: "view", view: "show-chat", chatId: "c", cwd: "/w" });
    const tl = timelineOf(dom);
    tl.clientHeight = 60;
    snap(dom, 10);
    dom.rows()[0].offsetHeight = 400;
    tl.scrollTop = 100; // inside r0
    patch(dom, "r0");
    dom.rows()[0].offsetHeight = 500;
    await flushMicrotasks();
    assert.equal(tl.scrollTop, 100, "the reader keeps the place in a growing row");
  });

  it("a viewport that shrinks at the bottom keeps following", async () => {
    const { dom, resize } = resizable();
    dom.receive({ t: "view", view: "show-chat", chatId: "c", cwd: "/w" });
    const tl = timelineOf(dom);
    tl.clientHeight = 160;
    snap(dom, 10);
    tl.scrollTop = 40;
    resize();
    append(dom, "a");
    await flushMicrotasks();
    tl.scrollTop = 60; // where a browser clamps it: 220 - 160
    tl.dispatch("scroll");
    tl.clientHeight = 60; // the queue grew
    tl.dispatch("scroll"); // the late event of the follow
    append(dom, "b"); // before the resize is seen
    await flushMicrotasks();
    assert.equal(tl.scrollTop, 12 * ROW, "still at the end");
  });

  it("a shrinking viewport does not move a reader further up", async () => {
    const { dom, resize } = resizable();
    dom.receive({ t: "view", view: "show-chat", chatId: "c", cwd: "/w" });
    const tl = timelineOf(dom);
    tl.clientHeight = 100;
    snap(dom, 20);
    tl.scrollTop = 100;
    tl.dispatch("scroll");
    tl.clientHeight = 40;
    resize();
    append(dom, "a");
    await flushMicrotasks();
    assert.equal(tl.scrollTop, 100);
  });

  it("a patch below the viewport does not move an unpinned viewport", async () => {
    const dom = renderer(false);
    dom.receive({ t: "view", view: "show-chat", chatId: "c", cwd: "/w" });
    const tl = timelineOf(dom);
    tl.clientHeight = 60;
    snap(dom, 10);
    tl.scrollTop = 0; // viewport rows r0..r2; r9 is below
    patch(dom, "r9");
    dom.rows()[9].offsetHeight = 120;
    await flushMicrotasks();
    assert.equal(tl.scrollTop, 0, "below-viewport growth is not compensated");
  });

  it("an append+patch burst compensates once: only the above-viewport growth counts", async () => {
    const dom = renderer(false);
    dom.receive({ t: "view", view: "show-chat", chatId: "c", cwd: "/w" });
    const tl = timelineOf(dom);
    tl.clientHeight = 60;
    snap(dom, 10); // height 200
    tl.scrollTop = 50;
    patch(dom, "r0"); // above viewport
    append(dom, "tail"); // below viewport
    dom.rows()[0].offsetHeight = 120; // +100 above-viewport growth
    await flushMicrotasks();
    assert.equal(tl.scrollTop, 150, "compensated by 100 once — the append's +20 never double-counts");
  });

  it("exactly 40px from the bottom counts as pinned (inclusive edge)", async () => {
    const dom = renderer(false);
    dom.receive({ t: "view", view: "show-chat", chatId: "c", cwd: "/w" });
    const tl = timelineOf(dom);
    tl.clientHeight = 60;
    snap(dom, 10); // height 200
    tl.scrollTop = 100; // 200 - 100 - 60 = 40 exactly
    append(dom, "new");
    await flushMicrotasks();
    assert.equal(tl.scrollTop, 11 * ROW, "the 40px edge follows the bottom");
  });

  it("41px from the bottom is not pinned", async () => {
    const dom = renderer(false);
    dom.receive({ t: "view", view: "show-chat", chatId: "c", cwd: "/w" });
    const tl = timelineOf(dom);
    tl.clientHeight = 59;
    snap(dom, 10); // height 200; 200 - 100 - 59 = 41
    tl.scrollTop = 100;
    append(dom, "new");
    await flushMicrotasks();
    assert.equal(tl.scrollTop, 100, "just past the edge: no follow, no compensation");
  });

  it("a zero-item snapshot renders the empty notice and sits at the bottom", async () => {
    const dom = renderer(false);
    dom.receive({ t: "view", view: "show-chat", chatId: "c", cwd: "/w" });
    const tl = timelineOf(dom);
    snap(dom, 0);
    const rows = dom.rows();
    assert.equal(rows.length, 1, "the notice is the only child");
    assert.equal(rows[0].className, "empty");
    assert.equal(rows[0].textContent, "Ready. Send a message to begin.");
    assert.equal(tl.scrollTop, tl.scrollHeight, "empty timeline sits pinned at the bottom");
  });
});

describe("autoscroll in a page that draws frames", () => {
  function framed() {
    const frames = new Map<number, () => void>();
    let next = 0;
    const dom = renderer(false, {}, false, false, {
      requestAnimationFrame: (run: () => void) => { frames.set(++next, run); return next; },
      cancelAnimationFrame: (id: number) => { frames.delete(id); },
    });
    dom.receive({ t: "view", view: "show-chat", chatId: "c", cwd: "/w" });
    const tl = timelineOf(dom);
    tl.clientHeight = 60;
    snap(dom, 10); // height 200
    const draw = (): void => { for (const [id, run] of [...frames]) { frames.delete(id); run(); } };
    return { dom, tl, frames, draw };
  }

  it("follows once per frame, however many messages came", async () => {
    const { dom, tl, frames, draw } = framed();
    tl.scrollTop = 140;
    for (let i = 0; i < 20; i++) { append(dom, `n${i}`); await flushMicrotasks(); }
    assert.equal(tl.scrollTop, 140, "nothing moves before the frame");
    assert.equal(frames.size, 1);
    draw();
    assert.equal(tl.scrollTop, 30 * ROW);
  });

  it("counts the growth of a row once when it was patched twice before the frame", async () => {
    const { dom, tl, draw } = framed();
    tl.scrollTop = 40;
    patch(dom, "r0");
    await flushMicrotasks();
    patch(dom, "r0");
    dom.rows()[0].offsetHeight = 120;
    await flushMicrotasks();
    draw();
    assert.equal(tl.scrollTop, 140);
  });

  it("lets a reader leave the bottom between a message and the frame", async () => {
    const { dom, tl, draw } = framed();
    tl.scrollTop = 140;
    append(dom, "new");
    await flushMicrotasks();
    tl.scrollTop = 20;
    draw();
    assert.equal(tl.scrollTop, 20);
  });
});

describe("reveal (RVS-01)", () => {
  const childView = (): Record<string, unknown> => ({
    t: "view",
    view: "show-child",
    chatId: "root-1",
    childId: "c1",
    cwd: "/ws",
    designation: "Subagent · Researcher",
    breadcrumb: [{ label: "Root", chatId: "root-1" }],
    pinnedNotice: "Assigned by Root.",
    cancelPermitted: true,
    cancelPending: false,
    historical: false,
    usage: null,
    historicalBanner: undefined,
    costLine: undefined,
    dirs: {},
    draft: null,
  });
  const bootChild = (): ReturnType<typeof renderer> => {
    const dom = renderer(false);
    dom.receive(childView());
    dom.receive({
      t: "snapshot", chatId: "root-1", childId: "c1", rev: 1,
      items: Array.from({ length: 20 }, (_, i) => ({ type: "notice", id: `k${i}`, text: `row ${i}` })),
    });
    return dom;
  };

  it("a reveal for another chat leaves the viewport untouched", () => {
    const dom = renderer(false);
    dom.receive({ t: "view", view: "show-chat", chatId: "c", cwd: "/w" });
    const tl = timelineOf(dom);
    tl.clientHeight = 50;
    snap(dom, 20);
    tl.scrollTop = 0;
    dom.receive({ t: "reveal", chatId: "other" });
    assert.equal(tl.scrollTop, 0, "an out-of-scope reveal is a no-op");
  });

  it("a reveal before a chat mounts is inert and does not throw", () => {
    const dom = renderer(false);
    assert.doesNotThrow(() => dom.receive({ t: "reveal", chatId: "c" }));
    assert.equal(timelineOf(dom), undefined, "no chat view mounted — nothing to scroll");
  });

  it("a displayed child transcript reveals with the matching root chatId and childId", () => {
    const dom = bootChild();
    const tl = timelineOf(dom);
    tl.clientHeight = 50;
    tl.scrollTop = 0;
    dom.receive({ t: "reveal", chatId: "root-1", childId: "c1" });
    assert.equal(tl.scrollTop, tl.scrollHeight);
  });

  it("a child reveal with a mismatched childId or no childId is ignored", () => {
    const dom = bootChild();
    const tl = timelineOf(dom);
    tl.clientHeight = 50;
    tl.scrollTop = 0;
    dom.receive({ t: "reveal", chatId: "root-1", childId: "c2" });
    assert.equal(tl.scrollTop, 0, "another child's reveal never moves this transcript");
    dom.receive({ t: "reveal", chatId: "root-1" });
    assert.equal(tl.scrollTop, 0, "a child-less reveal never scrolls a displayed child");
  });

  it("a reveal does not persist: the next conversation switch applies its anchor", () => {
    const dom = renderer(false);
    dom.receive({ t: "view", view: "show-chat", chatId: "c", cwd: "/w", anchorItemId: "r2", pinned: false });
    const tl = timelineOf(dom);
    tl.clientHeight = 50;
    snap(dom, 20);
    tl.scrollTop = 0;
    dom.receive({ t: "reveal", chatId: "c" });
    assert.equal(tl.scrollTop, tl.scrollHeight, "the reveal wins this replay");
    dom.receive({ t: "view", view: "show-chat", chatId: "c", cwd: "/w", anchorItemId: "r2", pinned: false });
    snap(dom, 20);
    assert.equal(timelineOf(dom).scrollTop, 2 * ROW, "the next replay restores its anchor target");
  });
});
