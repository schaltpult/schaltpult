// UI refresh stage 3d: the refreshed transcript — stderr runs, the plan card
// and the code-block chrome. Browser-only DOM additions are gated on
// `presentation: "refreshed"`; the native mounts keep their shipped structure
// apart from the shared disclosure chevron. The shared fake DOM is the only DOM
// (AGENTS.md).

import assert from "node:assert/strict";
import { join } from "node:path";
import { findAll, loadWebviewModule, minimalContext, textOf, Element } from "./support/fakeDom.js";
import { ICON_SHAPES } from "../src/webview/icons.js";

type Ctx = ReturnType<typeof minimalContext>;

interface TimelineShape {
  append(item: Record<string, unknown>): void;
  patch(id: string, patch: Record<string, unknown>): void;
  remove(id: string): void;
  replaceSnapshot(items: Record<string, unknown>[], target: Record<string, unknown>): void;
  setUnseenMarker(itemId: string | null): void;
  dispose(): void;
}

interface EnvShape {
  chatId(): string;
  scope(): string;
  prefs: unknown;
  emit(intent: Record<string, unknown>): void;
  presentation?: "refreshed";
  copyText?(text: string): Promise<"copied" | "copy-failed">;
  onCrashSeen(): void;
}

function prefsFor(ctx: Ctx): unknown {
  const mod = loadWebviewModule(ctx.context, join(__dirname, "../src/webview/viewPreferences.js")) as {
    ViewPreferences: new () => unknown;
  };
  return new mod.ViewPreferences();
}

function loadTimeline(ctx: Ctx): (el: Element, env: EnvShape) => TimelineShape {
  const mod = loadWebviewModule(ctx.context, join(__dirname, "../src/webview/timelineView.js")) as {
    createTimelineView: (el: Element, env: EnvShape) => TimelineShape;
  };
  return mod.createTimelineView;
}

function loadDecorate(ctx: Ctx): (
  body: Element,
  copyText?: (text: string) => Promise<"copied" | "copy-failed">,
) => void {
  const mod = loadWebviewModule(ctx.context, join(__dirname, "../src/webview/timelineView.js")) as {
    decorateCodeBlocks: (body: Element, copyText?: (text: string) => Promise<"copied" | "copy-failed">) => void;
  };
  return mod.decorateCodeBlocks;
}

function mount(ctx: Ctx, overrides: Partial<EnvShape> = {}): { el: Element; view: TimelineShape } {
  const el = ctx.mountPoint("timeline");
  const view = loadTimeline(ctx)(el, {
    chatId: () => "c1",
    scope: () => "root",
    prefs: prefsFor(ctx),
    emit: () => undefined,
    onCrashSeen: () => undefined,
    ...overrides,
  });
  return { el, view };
}

const stderr = (id: string, text: string): Record<string, unknown> => ({ type: "stderr", id, text });
const user = (id: string, text: string): Record<string, unknown> => ({ type: "user", id, text });

const notice = (id: string): Record<string, unknown> => ({ type: "notice", id, text: id });

function row(el: Element, id: string): Element | undefined {
  return el.children.find((child) => child.dataset.id === id);
}

function planItem(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    type: "plan",
    id: "plan-1",
    emptyLabel: "No plan items",
    entries: [
      { content: "read", status: "completed", statusLabel: "done", glyph: "✓" },
      { content: "edit", status: "in_progress", statusLabel: "running", glyph: "◐" },
      { content: "test", status: "pending", statusLabel: "pending", glyph: "○" },
    ],
    ...overrides,
  };
}

function shapeD(name: keyof typeof ICON_SHAPES): string | null {
  return ICON_SHAPES[name][0]?.[1].d ?? null;
}

describe("stderr runs (UI refresh stage 3d)", () => {
  it("native rows stay independent: one toggle each, no run marker, own text", () => {
    const ctx = minimalContext();
    const { el, view } = mount(ctx);
    view.append(stderr("s1", "first"));
    view.append(stderr("s2", "second"));
    const first = row(el, "s1")!;
    const second = row(el, "s2")!;
    assert.equal(first.dataset.presentation, undefined, "no refreshed marker on a native stderr row");
    assert.equal(first.dataset.stderrMember, undefined);
    assert.equal(first.dataset.stderrCount, undefined);
    const toggle = first.querySelector(".toggle")!;
    assert.equal(textOf(toggle), "stderr", "native label unchanged");
    assert.equal(findAll(first, "toggle-glyph")[0]!.children[0]!.tag, "svg", "native glyph is a chevron");
    first.querySelector(".toggle")!.click();
    assert.equal(first.querySelector(".text")!.hasAttribute("hidden"), false, "own text opens");
    assert.equal(second.querySelector(".text")!.hasAttribute("hidden"), true, "the sibling stays closed");
    assert.equal(second.dataset.stderrMember, undefined, "no member role natively");
    view.dispose();
  });

  it("three consecutive rows form one run: the head counts them, members stay hidden", () => {
    const ctx = minimalContext();
    const { el, view } = mount(ctx, { presentation: "refreshed" });
    // R2-5: a run after the first user message keeps the plain count label.
    view.append(user("u0", "earlier"));
    view.append(stderr("s1", "first"));
    view.append(stderr("s2", "second"));
    view.append(stderr("s3", "third"));
    const head = row(el, "s1")!;
    assert.equal(head.dataset.presentation, "refreshed");
    assert.equal(head.dataset.stderrCount, "3");
    assert.equal(textOf(head.querySelector(".toggle")!), "3 stderr messages");
    assert.equal(head.querySelector(".toggle")!.getAttribute("aria-expanded"), "false");
    assert.equal(head.querySelector(".text")!.hasAttribute("hidden"), true, "the head's own text is collapsed too");
    assert.equal(findAll(head, "toggle-glyph")[0]!.children[0]!.tag, "svg", "a chevron glyph");
    for (const id of ["s2", "s3"]) {
      const member = row(el, id)!;
      assert.equal(member.dataset.stderrMember, "1", `${id} is a member`);
      assert.equal(member.hidden, true, `${id} is hidden while collapsed`);
      assert.equal(member.children[0]!.hidden, true, `${id}'s own toggle is not a second control`);
      assert.equal(textOf(member).includes(id === "s2" ? "second" : "third"), true, "member text stays in its row");
    }
    view.dispose();
  });

  it("expanding the head shows every member's text; collapsing hides them again", () => {
    const ctx = minimalContext();
    const { el, view } = mount(ctx, { presentation: "refreshed" });
    view.append(stderr("s1", "first"));
    view.append(stderr("s2", "second"));
    const head = row(el, "s1")!;
    const toggle = head.querySelector(".toggle")!;
    toggle.click();
    assert.equal(toggle.getAttribute("aria-expanded"), "true");
    assert.equal(head.querySelector(".text")!.hasAttribute("hidden"), false, "the head's own text shows");
    assert.equal(row(el, "s2")!.hidden, false, "the member row shows");
    assert.equal(row(el, "s2")!.querySelector(".text")!.hasAttribute("hidden"), false);
    assert.equal(
      findAll(head, "toggle-glyph")[0]!.children[0]!.children[0]!.getAttribute("d"),
      shapeD("chevron-down"),
      "open points down",
    );
    toggle.click();
    assert.equal(head.querySelector(".text")!.hasAttribute("hidden"), true);
    assert.equal(row(el, "s2")!.hidden, true, "members hide with the run");
    view.dispose();
  });

  it("a fourth chunk updates the head count in place, never re-creating a row", () => {
    const ctx = minimalContext();
    const { el, view } = mount(ctx, { presentation: "refreshed" });
    view.append(user("u0", "earlier"));
    view.append(stderr("s1", "first"));
    view.append(stderr("s2", "second"));
    view.append(stderr("s3", "third"));
    const head = row(el, "s1")!;
    const second = row(el, "s2")!;
    view.append(stderr("s4", "fourth"));
    assert.equal(row(el, "s1"), head, "the head keeps its identity");
    assert.equal(row(el, "s2"), second, "the member keeps its identity");
    assert.equal(head.dataset.stderrCount, "4");
    assert.equal(textOf(head.querySelector(".toggle")!), "4 stderr messages");
    assert.equal(row(el, "s4")!.dataset.stderrMember, "1");
    view.dispose();
  });

  it("a non-stderr row between chunks splits the run and promotes the second head", () => {
    const ctx = minimalContext();
    const { el, view } = mount(ctx, { presentation: "refreshed" });
    view.replaceSnapshot([user("u0", "earlier"), stderr("s1", "a"), stderr("s2", "b"), notice("n1"), stderr("s3", "c")], {});
    assert.equal(row(el, "s1")!.dataset.stderrCount, "2", "the first run keeps two rows");
    assert.equal(row(el, "s2")!.dataset.stderrMember, "1");
    assert.equal(row(el, "s2")!.hidden, true, "collapsed runs hide members");
    const third = row(el, "s3")!;
    assert.equal(third.dataset.stderrMember, undefined, "a run head after the split");
    assert.equal(third.dataset.stderrCount, "1");
    assert.equal(third.hidden, false);
    assert.equal(third.children[0]!.hidden, false, "its toggle is a control again");
    assert.equal(textOf(third.querySelector(".toggle")!), "1 stderr message", "singular for one chunk");
    view.dispose();
  });

  it("a marker between chunks splits the run and its removal merges them again", () => {
    const ctx = minimalContext();
    const { el, view } = mount(ctx, { presentation: "refreshed" });
    view.append(stderr("s1", "a"));
    view.append(stderr("s2", "b"));
    view.setUnseenMarker("s2");
    assert.equal(row(el, "s1")!.dataset.stderrCount, "1", "the marker is a boundary, not a gap");
    assert.equal(row(el, "s2")!.dataset.stderrCount, "1", "the second chunk becomes its own head");
    view.setUnseenMarker(null);
    assert.equal(row(el, "s1")!.dataset.stderrCount, "2", "removing the marker re-merges the run");
    assert.equal(row(el, "s2")!.dataset.stderrMember, "1");
    view.dispose();
  });

  it("removing the head promotes the next chunk and keeps the merged run", () => {
    const ctx = minimalContext();
    const { el, view } = mount(ctx, { presentation: "refreshed" });
    view.append(user("u0", "earlier"));
    view.append(stderr("s1", "a"));
    view.append(stderr("s2", "b"));
    view.append(stderr("s3", "c"));
    view.remove("s1");
    const head = row(el, "s2")!;
    assert.equal(head.dataset.stderrCount, "2", "the next chunk becomes the head");
    assert.equal(head.dataset.stderrMember, undefined);
    assert.equal(head.hidden, false);
    assert.equal(textOf(head.querySelector(".toggle")!), "2 stderr messages");
    assert.equal(row(el, "s3")!.dataset.stderrMember, "1");
    view.dispose();
  });
});

describe("plan card (UI refresh stage 3d)", () => {
  it("native keeps the host glyph and no header", () => {
    const ctx = minimalContext();
    const { el, view } = mount(ctx);
    view.append(planItem());
    const plan = row(el, "plan-1")!;
    assert.equal(plan.dataset.presentation, undefined);
    assert.equal(plan.className, "row plan", "the native row keeps its class list");
    assert.equal(findAll(plan, "plan-head").length, 0);
    assert.equal(findAll(plan, "plan-progress").length, 0);
    const status = findAll(plan, "plan-status")[0]!;
    assert.equal(status.children.length, 1, "glyph only");
    assert.equal(status.children[0]!.textContent, "✓", "the host glyph text is unchanged");
    view.dispose();
  });

  it("refreshed renders the count header, a progress fraction and status icons", () => {
    const ctx = minimalContext();
    const { el, view } = mount(ctx, { presentation: "refreshed" });
    view.append(planItem());
    const plan = row(el, "plan-1")!;
    assert.equal(plan.dataset.presentation, "refreshed");
    assert.equal(plan.classList.contains("acp-card"), true, "the card look comes from the component");
    assert.equal(textOf(findAll(plan, "plan-head")[0]!), "Plan · 1 / 3");
    const progress = findAll(plan, "plan-progress")[0]!;
    assert.equal(progress.style["--done"], String(1 / 3));
    assert.equal(progress.getAttribute("aria-valuenow"), "1");
    assert.equal(progress.getAttribute("aria-valuemax"), "3");
    const statuses = findAll(plan, "plan-status");
    assert.equal(statuses.length, 3);
    assert.equal(statuses[0]!.children[0]!.tag, "svg", "an icon leads the status");
    assert.equal(shapeD("check"), statuses[0]!.children[0]!.children[0]!.getAttribute("d"));
    assert.equal(statuses[1]!.children[0]!.children[0]!.getAttribute("r"), "1", "circle-dot's inner dot");
    assert.equal(statuses[2]!.children[0]!.children[0]!.tag, "circle");
    assert.equal(statuses[0]!.getAttribute("aria-label"), "done", "the host status label is untouched");
    assert.equal(statuses[0]!.getAttribute("role"), "img");
    const glyph = findAll(plan, "plan-glyph")[0]!;
    assert.equal(glyph.textContent, "✓", "the host glyph stays as the forced-colors cue");
    assert.ok(glyph.classList.contains("sr-only"));
    view.dispose();
  });

  it("a plan patch re-renders the header count in place", () => {
    const ctx = minimalContext();
    const { el, view } = mount(ctx, { presentation: "refreshed" });
    view.append(planItem());
    const plan = row(el, "plan-1")!;
    view.patch("plan-1", planItem({
      entries: [
        { content: "read", status: "completed", statusLabel: "done", glyph: "✓" },
        { content: "edit", status: "completed", statusLabel: "done", glyph: "✓" },
      ],
    }));
    assert.equal(row(el, "plan-1"), plan, "the row keeps its identity");
    assert.equal(textOf(findAll(plan, "plan-head")[0]!), "Plan · 2 / 2");
    assert.equal(findAll(plan, "plan-progress")[0]!.style["--done"], "1");
    view.dispose();
  });

  it("an empty plan hides the header and keeps the host empty label", () => {
    const ctx = minimalContext();
    const { el, view } = mount(ctx, { presentation: "refreshed" });
    view.append(planItem({ entries: [] }));
    const plan = row(el, "plan-1")!;
    assert.equal(findAll(plan, "plan-head")[0]!.hidden, true);
    assert.equal(findAll(plan, "plan-progress")[0]!.hidden, true);
    assert.equal(findAll(plan, "plan-entry--empty")[0]!.textContent, "No plan items");
    view.dispose();
  });
});

describe("code-block chrome (UI refresh stage 3d)", () => {
  function bodyWithCode(language: string | null): { body: Element; pre: Element } {
    const body = new Element("div");
    body.className = "row md";
    const pre = new Element("pre");
    const code = new Element("code");
    if (language !== null) code.className = `language-${language}`;
    code.textContent = "const a = 1;";
    pre.appendChild(code);
    body.appendChild(pre);
    return { body, pre };
  }

  it("wraps each pre in a card with the fence language and a Copy button", () => {
    const ctx = minimalContext();
    const decorate = loadDecorate(ctx);
    const { body } = bodyWithCode("ts");
    decorate(body, async () => "copied");
    const blocks = findAll(body, "code-block");
    assert.equal(blocks.length, 1, "one card per code block");
    assert.equal(body.children[0], blocks[0], "the card replaces the pre in the row, never the row itself");
    assert.equal(findAll(body, "code-lang")[0]!.textContent, "ts");
    const copy = findAll(body, "code-copy")[0]!;
    assert.equal(copy.tag, "button");
    assert.equal(copy.textContent, "Copy");
    assert.equal(copy.getAttribute("data-variant"), "ghost");
    assert.equal(body.querySelectorAll("pre")[0]!.dataset.decorated, "1");
  });

  it("is idempotent: a second decoration pass adds no header or button", async () => {
    const ctx = minimalContext();
    const decorate = loadDecorate(ctx);
    const { body } = bodyWithCode("ts");
    decorate(body, async () => "copied");
    decorate(body, async () => "copied");
    assert.equal(findAll(body, "code-block").length, 1);
    assert.equal(findAll(body, "code-head").length, 1);
    assert.equal(findAll(body, "code-copy").length, 1);
    assert.equal(body.children.length, 1, "the row still holds exactly one block");
    // The Copied state is the bridge outcome, never a local success claim.
    findAll(body, "code-copy")[0]!.click();
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(findAll(body, "code-copy")[0]!.textContent, "Copied");
  });

  it("renders no Copy button without a bridge and no chrome without either affordance", () => {
    const ctx = minimalContext();
    const decorate = loadDecorate(ctx);
    const withLanguage = bodyWithCode("py");
    decorate(withLanguage.body);
    assert.equal(findAll(withLanguage.body, "code-lang")[0]!.textContent, "py");
    assert.equal(findAll(withLanguage.body, "code-copy").length, 0, "no bridge, no button");
    const plain = new Element("div");
    plain.className = "row md";
    const pre = new Element("pre");
    pre.appendChild(new Element("code"));
    plain.appendChild(pre);
    decorate(plain);
    assert.equal(plain.children[0], pre, "an unnamed block with no actions stays native");
    assert.equal(findAll(plain, "code-block").length, 0);
  });
});
