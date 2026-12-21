// Extracted from ./round2Rows.test.ts by scripts/extract-r-tests.mjs — R-bucket tests only.
// Review, then: node scripts/test-tiers.mjs archive --bucket R
// R2-5 (F15/F11): the refreshed reasoning card and start-up stderr. Every added
// node is gated on `presentation: "refreshed"`; the native row keeps its shipped
// structure and uses the shared chevron. The shared fake DOM is the only DOM
// (AGENTS.md).

import assert from "node:assert/strict";
import { join } from "node:path";
import { loadWebviewModule, minimalContext, textOf, type Element } from "./support/fakeDom.js";
import { ICON_SHAPES } from "../src/webview/icons.js";

type Ctx = ReturnType<typeof minimalContext>;

interface TimelineShape {
  append(item: Record<string, unknown>): void;
  dispose(): void;
}

interface EnvShape {
  chatId(): string;
  scope(): string;
  prefs: unknown;
  emit(intent: Record<string, unknown>): void;
  presentation?: "refreshed";
  onCrashSeen(): void;
}

function prefsFor(ctx: Ctx): unknown {
  const mod = loadWebviewModule(ctx.context, join(__dirname, "../src/webview/viewPreferences.js")) as {
    ViewPreferences: new () => unknown;
  };
  return new mod.ViewPreferences();
}

function mount(ctx: Ctx, overrides: Partial<EnvShape> = {}): { el: Element; view: TimelineShape } {
  const el = ctx.mountPoint("timeline");
  const mod = loadWebviewModule(ctx.context, join(__dirname, "../src/webview/timelineView.js")) as {
    createTimelineView: (el: Element, env: EnvShape) => TimelineShape;
  };
  const view = mod.createTimelineView(el, {
    chatId: () => "c1",
    scope: () => "root",
    prefs: prefsFor(ctx),
    emit: () => undefined,
    onCrashSeen: () => undefined,
    ...overrides,
  });
  return { el, view };
}

function row(el: Element, id: string): Element | undefined {
  return el.children.find((child) => child.dataset.id === id);
}

function all(el: Element, predicate: (node: Element) => boolean): Element[] {
  const out: Element[] = [];
  const walk = (node: Element): void => {
    if (predicate(node)) out.push(node);
    for (const child of node.children) walk(child);
  };
  walk(el);
  return out;
}

function svgs(el: Element): Element[] {
  return all(el, (node) => node.tag === "svg");
}

function shapeD(name: keyof typeof ICON_SHAPES): string | null {
  return ICON_SHAPES[name][0]?.[1].d ?? null;
}

function thought(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    type: "thought",
    id: "t1",
    text: "The retry loop needs a bounded delay.",
    html: "<p>The retry loop needs a bounded delay.</p>",
    createdAt: 1_000,
    endedAt: 1_000,
    ...overrides,
  };
}

describe("reasoning row (UI round 2 stage R2-5, F15)", () => {
  it("native uses the shared chevron glyph, label and mm:ss clock", () => {
    const ctx = minimalContext();
    const { el, view } = mount(ctx);
    view.append(thought());
    const rowEl = row(el, "t1")!;
    assert.equal(rowEl.dataset.presentation, undefined, "no refreshed marker");
    const glyph = rowEl.querySelector(".toggle-glyph")!;
    assert.equal(glyph.children[0]!.tag, "svg", "the native glyph is a chevron");
    assert.equal(glyph.children[0]!.children[0]!.getAttribute("d"), shapeD("chevron-right"), "collapsed points right");
    assert.equal(svgs(rowEl).length, 1, "the chevron is the native row's only icon");
    assert.equal(textOf(rowEl.querySelector(".thought-label")!), "Reasoning");
    assert.equal(textOf(rowEl.querySelector(".thought-toggle")!), "Reasoning00:00", "the clock is inside the toggle");
    rowEl.querySelector(".thought-toggle")!.click();
    assert.equal(glyph.children[0]!.children[0]!.getAttribute("d"), shapeD("chevron-down"), "open points down");
    view.dispose();
  });
});
