// 37-01 (UXR-03): the deliberate return-to-latest control on the compiled
// webview bundle through the shared fake DOM. Geometry: 25 notice rows at the
// harness default offsetHeight 20 → scrollHeight 500 with clientHeight 100.

import assert from "node:assert/strict";
import { join } from "node:path";
import { Element, loadWebviewModule, minimalContext, renderer, textOf } from "./support/fakeDom.js";

const VIEW_OPTIONS = {
  source: "configOptions",
  options: [
    {
      id: "mode", name: "Mode", category: "mode", currentValue: "a",
      values: [{ value: "a", label: "Ask" }, { value: "b", label: "Build" }],
    },
  ],
};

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

interface Booted {
  dom: ReturnType<typeof renderer>;
  tl: Element;
  pill: Element;
}

const timelineOf = (dom: ReturnType<typeof renderer>): Element => dom.root.querySelector("[data-role='timeline']")!;
const pillOf = (dom: ReturnType<typeof renderer>): Element => dom.root.querySelector(".jump-to-latest")!;

/** 25-row chat with clientHeight 100 → scrollHeight 500, restored pinned. */
const boot = (): Booted => {
  const dom = renderer(false);
  dom.receive({ t: "view", view: "show-chat", chatId: "c", cwd: "/w" });
  const tl = timelineOf(dom);
  tl.clientHeight = 100;
  dom.receive({
    t: "snapshot", chatId: "c", rev: 1,
    items: Array.from({ length: 25 }, (_, i) => ({ type: "notice", id: `r${i}`, text: `row ${i}` })),
  });
  assert.equal(tl.scrollHeight, 500, "harness geometry drifted: 25 × 20px rows expected");
  return { dom, tl, pill: pillOf(dom) };
};

/** Flushes the renderer's microtask-scheduled burst compensation. */
const tick = async (): Promise<void> => {
  await Promise.resolve();
  await Promise.resolve();
};

describe("jump to latest (UXR-03)", () => {
  it("mounts one hidden control inside .middle after [data-role='timeline']", () => {
    const { pill } = boot();
    assert.equal(pill.tag, "button", "the root is the native button");
    assert.equal(pill.getAttribute("type"), "button");
    assert.ok(pill.hasAttribute("hidden"), "pinned at the bottom → hidden");
    const middle = pill.parent!;
    assert.equal(middle.className, "middle");
    assert.equal(middle.children[middle.children.length - 1], pill, "mounted after [data-role='timeline']");
    assert.equal(middle.children[0].dataset.role, "timeline");
  });

  it("shows the control once the reader is more than 40px from the bottom", () => {
    const { tl, pill } = boot();
    tl.scrollTop = 0; // distance 400 → detached
    tl.dispatch("scroll");
    assert.ok(!pill.hasAttribute("hidden"), "detached reader sees the control");
  });

  it("keeps the control hidden at exactly 40px and shows it at 41px", () => {
    const { tl, pill } = boot();
    tl.scrollTop = 360; // 500 - 360 - 100 = 40 → the pin edge
    tl.dispatch("scroll");
    assert.ok(pill.hasAttribute("hidden"), "40px from the bottom is still pinned");

    tl.scrollTop = 359; // distance 41 → detached
    tl.dispatch("scroll");
    assert.ok(!pill.hasAttribute("hidden"), "41px from the bottom is detached");
  });

  it("leaves a detached reader's scrollTop unchanged when content lands below", async () => {
    const { dom, tl, pill } = boot();
    tl.scrollTop = 0;
    tl.dispatch("scroll");
    dom.receive({
      t: "op", chatId: "c", rev: 2,
      op: { kind: "append", item: { type: "notice", id: "new", text: "x" } },
    });
    await tick();
    assert.equal(tl.scrollTop, 0, "no snap, no follow while detached");
    assert.ok(!pill.hasAttribute("hidden"), "the control stays visible");
  });

  it("returns to the latest message on one activation and hides", () => {
    const { tl, pill } = boot();
    tl.scrollTop = 0;
    tl.dispatch("scroll");
    pill.dispatch("click");
    assert.equal(tl.scrollTop, tl.scrollHeight, "one activation clamps to the bottom");
    assert.ok(pill.hasAttribute("hidden"), "the emission that pins hides the control");
  });

  it("renders the locked label and accessible name", () => {
    const { dom, pill } = boot();
    const text = pill.find((el) => el.className === "jump-to-latest-text")!;
    assert.equal(text.textContent, "Jump to latest");
    assert.ok(textOf(pill).includes("Jump to latest"));
    assert.equal(pill.getAttribute("aria-label"), "Jump to latest message");
    assert.equal(pill.title, "Jump to latest", "the visible text is also the tooltip");
    const svg = pill.find((el) => el.tag === "svg");
    assert.ok(svg, "the arrow-down icon is rendered");
    assert.equal(svg!.getAttribute("class"), "acp-icon");
    assert.equal(pill.find((el) => el.className === "jump-to-latest-icon")!.children[0], svg);
    assert.equal(dom.root.querySelectorAll(".jump-to-latest").length, 1, "one focus stop only");
  });

  it("a bare click reads as keyboard: scrolls, then focuses the newest row", () => {
    const { dom, tl, pill } = boot();
    tl.scrollTop = 0;
    tl.dispatch("scroll");
    pill.dispatch("click");
    const newest = dom.rows()[24];
    assert.equal(tl.scrollTop, tl.scrollHeight);
    assert.equal(dom.document.activeElement, newest, "focus lands in the content");
    assert.equal(newest.getAttribute("tabindex"), "-1", "programmatic target only");
  });

  it("pointerdown prevents the focus transfer and pointer activation never focuses", () => {
    const { dom, pill } = boot();
    assert.equal(pill.dispatch("pointerdown"), true, "default focus transfer prevented");
    pill.dispatch("click");
    assert.equal(dom.document.activeElement, null, "pointer activation leaves focus untouched");
  });

  it("pointer activation on an already keyboard-focused pill hands focus to the content", () => {
    const { dom, tl, pill } = boot();
    tl.scrollTop = 0;
    tl.dispatch("scroll");
    pill.focus();
    assert.equal(dom.document.activeElement, pill, "the pill was focused by keyboard");
    pill.dispatch("pointerdown");
    pill.dispatch("click");
    assert.ok(pill.hasAttribute("hidden"), "the activation hid the pill");
    assert.equal(dom.document.activeElement, dom.rows()[24], "focus never stays on the hidden control");
  });

  it("keydown Enter then click focuses the newest row", () => {
    const { dom, tl, pill } = boot();
    tl.scrollTop = 0;
    tl.dispatch("scroll");
    pill.dispatch("keydown", { key: "Enter" });
    pill.dispatch("click");
    assert.equal(dom.document.activeElement, dom.rows()[24]);
  });

  it("keydown Space then click focuses the newest row", () => {
    const { dom, tl, pill } = boot();
    tl.scrollTop = 0;
    tl.dispatch("scroll");
    pill.dispatch("keydown", { key: " " });
    pill.dispatch("click");
    assert.equal(dom.document.activeElement, dom.rows()[24]);
  });

  it("releases tabindex from the previous reading target on the next activation", async () => {
    const { dom, tl, pill } = boot();
    tl.scrollTop = 0;
    tl.dispatch("scroll");
    pill.dispatch("click");
    const first = dom.rows()[24];
    assert.equal(first.getAttribute("tabindex"), "-1");
    dom.document.activeElement = null; // the user moved on
    dom.receive({
      t: "op", chatId: "c", rev: 2,
      op: { kind: "append", item: { type: "notice", id: "r25", text: "newest" } },
    });
    await tick();
    pill.dispatch("click");
    const second = dom.rows()[25];
    assert.equal(dom.document.activeElement, second);
    assert.equal(second.getAttribute("tabindex"), "-1");
    assert.equal(first.hasAttribute("tabindex"), false, "the old target leaves the reading contract");
  });

  it("with no rows activation hides and skips the focus step without throwing", () => {
    const dom = renderer(false);
    dom.receive({ t: "view", view: "show-chat", chatId: "c", cwd: "/w" });
    dom.receive({ t: "snapshot", chatId: "c", rev: 1, items: [] });
    const pill = pillOf(dom);
    assert.ok(pill.hasAttribute("hidden"), "pinned while empty");
    assert.doesNotThrow(() => pill.dispatch("click"));
    assert.equal(dom.document.activeElement, null, "no reading target exists");
  });

  it("sets the cue on below-viewport growth while detached", () => {
    const ctl = directControl();
    const cue = cueOf(ctl.root);
    assert.ok(cue.hasAttribute("hidden"), "no cue before any growth");
    ctl.update({ detached: true, grewBelow: true });
    assert.ok(!ctl.root.hasAttribute("hidden"), "detached reader sees the pill");
    assert.ok(!cue.hasAttribute("hidden"), "the cue line is present");
    assert.equal(textOf(cue), "New activity below");
    assert.equal(ctl.root.getAttribute("aria-label"), "New activity below — jump to latest message");
  });

  it("keeps the cue hidden on a detached emission with no growth below", () => {
    const ctl = directControl();
    const cue = cueOf(ctl.root);
    ctl.update({ detached: true, grewBelow: false });
    assert.ok(!ctl.root.hasAttribute("hidden"));
    assert.ok(cue.hasAttribute("hidden"), "detachment alone is not activity");
    assert.equal(ctl.root.getAttribute("aria-label"), "Jump to latest message");
  });

  it("survives suppression with the latch intact and ignores updates while suppressed", () => {
    const ctl = directControl();
    const cue = cueOf(ctl.root);
    ctl.update({ detached: true, grewBelow: true });
    ctl.setSuppressed(true);
    assert.ok(ctl.root.hasAttribute("hidden"), "the panel hides the control");
    ctl.update({ detached: false, grewBelow: false }); // a burst under display:none
    assert.ok(cue.hasAttribute("hidden"), "nothing renders while suppressed");
    ctl.setSuppressed(false);
    assert.ok(!ctl.root.hasAttribute("hidden"), "stored state renders on unsuppress");
    assert.ok(!cue.hasAttribute("hidden"), "the cue latch was never cleared");
    ctl.update({ detached: false, grewBelow: false }); // the refreshViewport emission
    assert.ok(ctl.root.hasAttribute("hidden"), "live geometry then hides the pill");
    assert.ok(cue.hasAttribute("hidden"), "and clears the cue");
  });

  it("performs no DOM write for a repeated identical update", () => {
    const ctl = directControl();
    const cue = cueOf(ctl.root);
    const writes: string[] = [];
    for (const el of [ctl.root, cue]) {
      const set = el.setAttribute.bind(el);
      const remove = el.removeAttribute.bind(el);
      el.setAttribute = (name: string, value: string) => { writes.push(`set ${name}`); set(name, value); };
      el.removeAttribute = (name: string) => { writes.push(`remove ${name}`); remove(name); };
    }
    ctl.update({ detached: true, grewBelow: false });
    const afterFirst = writes.length;
    assert.ok(afterFirst > 0, "the first update writes");
    ctl.update({ detached: true, grewBelow: false });
    ctl.update({ detached: true, grewBelow: false });
    assert.equal(writes.length, afterFirst, "identical state performs no DOM write");
  });

  it("clears the cue on manual scroll back inside the pin edge", async () => {
    const { dom, tl, pill } = boot();
    const cue = cueOf(pill);
    tl.scrollTop = 0;
    tl.dispatch("scroll");
    dom.receive({
      t: "op", chatId: "c", rev: 2,
      op: { kind: "append", item: { type: "notice", id: "new", text: "x" } },
    });
    await tick();
    assert.ok(!cue.hasAttribute("hidden"), "growth below sets the cue");
    tl.scrollTop = tl.scrollHeight - tl.clientHeight; // distance 0 → back within the pin edge
    tl.dispatch("scroll");
    assert.ok(cue.hasAttribute("hidden"), "manual return clears the cue");
    assert.ok(pill.hasAttribute("hidden"));
  });

  it("clears the cue on activation", async () => {
    const { dom, tl, pill } = boot();
    const cue = cueOf(pill);
    tl.scrollTop = 0;
    tl.dispatch("scroll");
    dom.receive({
      t: "op", chatId: "c", rev: 2,
      op: { kind: "append", item: { type: "notice", id: "new", text: "x" } },
    });
    await tick();
    assert.ok(!cue.hasAttribute("hidden"));
    pill.dispatch("click");
    assert.ok(cue.hasAttribute("hidden"), "the return clears the cue");
    assert.ok(pill.hasAttribute("hidden"));
  });

  it("suppresses while the options panel is open and re-derives on close", async () => {
    const dom = renderer(false);
    dom.receive({ t: "view", view: "show-chat", chatId: "c", cwd: "/w", sessionOptions: VIEW_OPTIONS });
    const tl = timelineOf(dom);
    tl.clientHeight = 100;
    dom.receive({
      t: "snapshot", chatId: "c", rev: 1,
      items: Array.from({ length: 25 }, (_, i) => ({ type: "notice", id: `r${i}`, text: `row ${i}` })),
    });
    tl.scrollTop = 0;
    tl.dispatch("scroll");
    dom.receive({
      t: "op", chatId: "c", rev: 2,
      op: { kind: "append", item: { type: "notice", id: "new", text: "x" } },
    });
    await tick();
    const pill = pillOf(dom);
    const cue = cueOf(pill);
    assert.ok(!cue.hasAttribute("hidden"), "cue set before the panel opens");

    const opener = dom.root.find((el) => el.dataset.role === "options-opener");
    assert.ok(opener, "the options opener exists when sessionOptions carry pickers");
    opener!.click();
    assert.equal(tl.style.display, "none", "the panel hides the timeline");
    assert.ok(pill.hasAttribute("hidden"), "suppression hides the control");

    const panel = dom.root.find((el) => el.dataset.role === "options-panel");
    assert.ok(panel, "the panel opened");
    const beforeOpenBurst = tl.scrollTop;
    dom.receive({
      t: "op", chatId: "c", rev: 3,
      op: { kind: "append", item: { type: "notice", id: "under-panel", text: "x" } },
    });
    await tick();
    assert.equal(tl.scrollTop, beforeOpenBurst, "a burst under the open panel never snaps");
    assert.ok(pill.hasAttribute("hidden"), "nor does it render the control");

    panel!.dispatch("keydown", { key: "Escape" });
    assert.equal(tl.style.display, "", "the timeline is restored");
    assert.ok(!pill.hasAttribute("hidden"), "visibility re-derived from live geometry");
    assert.ok(!cue.hasAttribute("hidden"), "the cue survived the round trip");
  });

  it("adds no live region and no quantified cue text", async () => {
    const { dom, tl, pill } = boot();
    tl.scrollTop = 0;
    tl.dispatch("scroll");
    dom.receive({
      t: "op", chatId: "c", rev: 2,
      op: { kind: "append", item: { type: "notice", id: "new", text: "x" } },
    });
    await tick();
    // The transcript already owns polite live regions (composer notes, load
    // overlay, option errors); the cue must add none of its own.
    const all: Element[] = [];
    const walk = (el: Element): void => { all.push(el); el.children.forEach(walk); };
    walk(pill);
    assert.equal(all.filter((el) => el.getAttribute("aria-live") !== null).length, 0, "the control adds no live region");
    assert.equal(all.filter((el) => el.getAttribute("role") === "status").length, 0, "the control adds no status role");
    assert.equal(/\d/.test(textOf(pill)), false, "the cue is boolean, never a count");
  });

  it("mounts the same control inside the child transcript", () => {
    const dom = renderer(false);
    dom.receive({
      t: "view", view: "show-child", chatId: "root-1", childId: "c1", cwd: "/ws",
      designation: "Subagent · Researcher",
      breadcrumb: [{ label: "Root", chatId: "root-1" }],
      pinnedNotice: "Assigned by Root.",
      cancelPermitted: true, cancelPending: false, historical: false, draft: null,
    });
    const tl = timelineOf(dom);
    tl.clientHeight = 100;
    dom.receive({
      t: "snapshot", chatId: "root-1", childId: "c1", rev: 1,
      items: Array.from({ length: 25 }, (_, i) => ({ type: "notice", id: `k${i}`, text: `row ${i}` })),
    });
    const pills = dom.root.querySelectorAll(".jump-to-latest");
    assert.equal(pills.length, 1, "exactly one control in the child view");
    const pill = pills[0]!;
    const middle = pill.parent!;
    assert.equal(middle.className, "middle");
    assert.equal(middle.children[0], tl, "the timeline is the middle's first child");
    assert.equal(middle.children[middle.children.length - 1], pill, "mounted after [data-role='timeline']");
    assert.ok(pill.hasAttribute("hidden"), "a pinned child transcript hides the control");
    tl.scrollTop = 0;
    tl.dispatch("scroll");
    assert.ok(!pill.hasAttribute("hidden"), "the child transcript behaves like the root one");
  });

  it("leaves exactly one control after switching child → chat", () => {
    const dom = renderer(false);
    dom.receive({
      t: "view", view: "show-child", chatId: "root-1", childId: "c1", cwd: "/ws",
      designation: "Subagent · Researcher",
      breadcrumb: [{ label: "Root", chatId: "root-1" }],
      pinnedNotice: "Assigned by Root.",
      cancelPermitted: true, cancelPending: false, historical: false, draft: null,
    });
    assert.equal(dom.root.querySelectorAll(".jump-to-latest").length, 1);
    dom.receive({ t: "view", view: "show-chat", chatId: "root-1", cwd: "/ws" });
    assert.equal(dom.root.querySelectorAll(".jump-to-latest").length, 1, "the child's control is gone");
  });

  it("leaves no control after switching to the add form", () => {
    const dom = renderer(false);
    dom.receive({ t: "view", view: "show-chat", chatId: "c", cwd: "/w" });
    assert.equal(dom.root.querySelectorAll(".jump-to-latest").length, 1);
    dom.receive({ t: "view", view: "add-form", literalValues: { name: "a", displayName: "", command: "c", args: [] } });
    assert.equal(dom.root.querySelectorAll(".jump-to-latest").length, 0, "the form has no timeline");
  });
});
