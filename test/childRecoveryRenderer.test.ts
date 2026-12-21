// 56-10 (SUB-12, UI-SPEC §11.2/§14.1): the browser sink for the host's child
// recovery frame. One inert, scoped, labelled banner inside the displayed
// child's shell — textContent only, hidden for the explicit `none` clear, and
// never created unless the host sends the frame (native output byte-neutral).
//
// Shared fake-DOM harness only (AGENTS.md): the compiled webview bundle runs
// against test/support/fakeDom.ts. No private Element stub here.

import assert from "node:assert/strict";
import { renderer, serializeTree, type Element as FakeElement } from "./support/fakeDom.js";
import { showChildFrame } from "./support/childViewFrame.js";

type R = ReturnType<typeof renderer>;

const CHAT = "root-1";
const CHILD = "c1";

const baseView = (over: Record<string, unknown> = {}): Record<string, unknown> => showChildFrame(CHAT, CHILD, over);

const recovery = (kind: string, text: string, over: Record<string, unknown> = {}): Record<string, unknown> => ({
  t: "child-recovery",
  chatId: CHAT,
  childId: CHILD,
  kind,
  text,
  ...over,
});

/** The child view installs over the shared harness root. */
const bootChild = (): R => {
  const r = renderer(false);
  r.receive(baseView());
  r.receive({
    t: "snapshot",
    chatId: CHAT,
    childId: CHILD,
    rev: 1,
    items: [{ type: "agent", id: "i1", text: "hello" }],
  });
  return r;
};

const bannerOf = (r: R): FakeElement | undefined => r.root.querySelector("#child-recovery-banner");

describe("child recovery renderer (56-10, SUB-12) — scoped inert banner", () => {
  it("renders the host sentence verbatim in one labelled group inside the child shell, outside the timeline", () => {
    const r = bootChild();
    const timeline = r.root.querySelector("[data-role='timeline']")!;
    r.receive(recovery("request-only", "This request is still available, but this subagent's earlier work was not restored."));

    const banners = r.root.querySelectorAll("#child-recovery-banner");
    assert.equal(banners.length, 1, "exactly one banner element");
    const banner = banners[0]!;
    assert.equal(banner.getAttribute("role"), "group", "a plain labelled group, never an alert or dialog");
    assert.equal(banner.getAttribute("aria-label"), "Subagent recovery");
    assert.equal(
      banner.textContent,
      "This request is still available, but this subagent's earlier work was not restored.",
      "the host sentence is rendered verbatim",
    );
    assert.equal(banner.hidden, false, "a non-none kind is visible");
    assert.equal(timeline.contains(banner), false, "the banner lives outside [data-role='timeline']");
    // Between the strip and the middle region, as UI-SPEC §3 places it.
    const app = banner.parentElement!;
    const index = app.children.indexOf(banner);
    const strip = app.find((el) => el.classList.contains("child-strip"))!;
    assert.equal(app.children.indexOf(strip) < index, true, "the banner follows the child strip");
    assert.equal(banner.children.length, 0, "no child elements, no composed markup");
  });

  it("replaces the sentence in the same element on a kind change and clears and hides it for kind none", () => {
    const r = bootChild();
    r.receive(recovery("staging", "Restoring this subagent…"));
    const first = bannerOf(r)!;
    assert.equal(first.textContent, "Restoring this subagent…");

    r.receive(recovery("failed", "The conversation could not be restored"));
    assert.equal(r.root.querySelectorAll("#child-recovery-banner").length, 1, "still one element total");
    assert.equal(bannerOf(r), first, "the same element is patched in place");
    assert.equal(first.textContent, "The conversation could not be restored");

    r.receive(recovery("none", ""));
    assert.equal(bannerOf(r), first, "the clear keeps the element");
    assert.equal(first.hidden, true, "kind none hides the banner");
    assert.equal(first.textContent, "", "kind none clears the text");
  });

  it("ignores a frame for another child, another chat or before any child view is displayed", () => {
    const r = bootChild();
    r.receive(recovery("failed", "foreign child", { childId: "c2" }));
    r.receive(recovery("failed", "foreign chat", { chatId: "root-2" }));
    r.receive(recovery("failed", "both foreign", { chatId: "root-2", childId: "c2" }));
    assert.equal(bannerOf(r), undefined, "no banner for a foreign frame");

    // Early frame: the renderer never saw a child view.
    const early = renderer(false);
    early.receive(recovery("failed", "too early"));
    assert.equal(bannerOf(early), undefined, "no banner without a displayed child");

    // Root view displayed: a child frame must not install a banner there.
    const root = renderer();
    root.receive(recovery("failed", "root view"));
    assert.equal(bannerOf(root), undefined, "a root view never grows a child banner");
  });

  it("renders angle brackets and quotes as literal text", () => {
    const r = bootChild();
    const hostile = '<img src=x onerror="alert(1)"> & "quoted" \'text\'';
    r.receive(recovery("failed", hostile));
    const banner = bannerOf(r)!;
    assert.equal(banner.textContent, hostile, "the text is literal");
    assert.equal(banner.children.length, 0, "no element was parsed out of the text");
  });

  it("never moves focus, scroll, the timeline identity or a sibling surface", () => {
    const r = bootChild();
    const crumb = r.root.querySelector("[data-role='child-breadcrumb']")!.children.find((c) => c.tag === "button") as FakeElement;
    crumb.focus();
    const timeline = r.root.querySelector("[data-role='timeline']")!;
    timeline.scrollTop = 42;
    const strip = r.root.find((el) => el.classList.contains("child-strip"))!;
    const stripBefore = serializeTree(strip);
    const timelineBefore = serializeTree(timeline);

    r.receive(recovery("unreachable", "This subagent is no longer available. Open an ancestor to choose another conversation."));

    assert.equal(r.document.activeElement, crumb, "focus stays where the user left it");
    assert.equal(timeline.scrollTop, 42, "scroll position is untouched");
    assert.equal(r.root.querySelector("[data-role='timeline']"), timeline, "the timeline keeps its node");
    assert.equal(serializeTree(strip), stripBefore, "the strip is untouched");
    assert.equal(serializeTree(timeline), timelineBefore, "the transcript is untouched");
    assert.equal(r.root.querySelector("[data-role='composer-input']"), undefined, "no composer appears");
  });

  it("starts a re-presentation from host facts: the banner is absent until a fresh frame restates it", () => {
    const r = bootChild();
    r.receive(recovery("request-only", "first presentation"));
    assert.ok(bannerOf(r), "the first presentation shows the banner");

    r.receive(baseView({ designation: "Subagent · Reader" }));
    assert.equal(bannerOf(r), undefined, "a new presentation starts without the old banner");

    r.receive(recovery("staging", "second presentation"));
    assert.equal(bannerOf(r)!.textContent, "second presentation", "the host restates it with a fresh frame");
  });

  it("keeps the unavailable placeholder sentence when the historical banner fact is also present", () => {
    const r = renderer(false);
    r.receive(baseView({ historical: true, historicalBanner: "Agent-reported history — may be incomplete", unavailable: true }));
    const empty = r.root.querySelector("[data-role='child-unavailable']")!;
    assert.equal(empty.textContent, "This subagent's transcript is unavailable.");
    assert.equal(empty.title, "No retained content exists for this subagent.");
  });
});
