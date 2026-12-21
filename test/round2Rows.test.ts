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

function byClass(el: Element, cls: string): Element[] {
  return all(el, (node) => node.className.split(/\s+/).includes(cls));
}

function svgs(el: Element): Element[] {
  return all(el, (node) => node.tag === "svg");
}

function shapeD(name: keyof typeof ICON_SHAPES): string | null {
  return ICON_SHAPES[name][0]?.[1].d ?? null;
}

const stderr = (id: string, text: string): Record<string, unknown> => ({ type: "stderr", id, text });
const user = (id: string, text: string): Record<string, unknown> => ({ type: "user", id, text });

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

  it("refreshed renders one chevron, the brain kind icon and no sub-second chip", () => {
    const ctx = minimalContext();
    const { el, view } = mount(ctx, { presentation: "refreshed" });
    view.append(thought());
    const rowEl = row(el, "t1")!;
    assert.equal(rowEl.dataset.presentation, "refreshed");
    const glyph = rowEl.querySelector(".toggle-glyph")!;
    assert.equal(glyph.textContent, "", "the bare text marker is gone");
    assert.equal(glyph.children.length, 1, "one leading chevron");
    assert.equal(glyph.children[0]!.tag, "svg");
    const icons = svgs(rowEl.querySelector(".thought-toggle")!);
    assert.equal(icons.length, 2, "chevron + brain");
    assert.deepEqual(icons.map((node) => node.getAttribute("class")), ["acp-icon", "acp-icon"]);
    assert.equal(icons[1]!.children[0]!.getAttribute("d"), shapeD("brain"), "the kind icon is the brain");
    assert.equal(textOf(rowEl.querySelector(".thought-label")!), "Reasoning");
    assert.equal(rowEl.querySelector(".thought-elapsed"), undefined, "under one second earns no chip");
    assert.equal(rowEl.querySelector(".thought-toggle")!.getAttribute("aria-describedby"), null);
    view.dispose();
  });

  it("refreshed shows a right-aligned chip once the run passes one second", () => {
    const ctx = minimalContext();
    const { el, view } = mount(ctx, { presentation: "refreshed" });
    view.append(thought({ createdAt: 1_000, endedAt: 45_000 }));
    const rowEl = row(el, "t1")!;
    const chip = rowEl.querySelector(".thought-elapsed")!;
    assert.ok(chip, "the chip exists");
    assert.equal(textOf(chip), "00:44");
    assert.equal(rowEl.querySelector(".thought-head")!.children.includes(chip), true,
      "the chip is a sibling of the control, not inside it");
    assert.equal(rowEl.querySelector(".thought-toggle")!.getAttribute("aria-describedby"), chip.id);
    view.dispose();
  });
});

describe("start-up stderr (UI round 2 stage R2-5, F11)", () => {
  it("consecutive chunks before the first user message read as one start-up row", () => {
    const ctx = minimalContext();
    const { el, view } = mount(ctx, { presentation: "refreshed" });
    view.append(stderr("s1", "boot one"));
    view.append(stderr("s2", "boot two"));
    const head = row(el, "s1")!;
    assert.equal(head.dataset.stderrStartup, "1");
    assert.equal(head.dataset.stderrCount, "2");
    assert.equal(textOf(head.querySelector(".toggle")!), "Agent started · 2 log lines");
    assert.equal(row(el, "s2")!.dataset.stderrTail, "1", "the run's last row carries the tail marker");
    view.dispose();
  });

  it("a later group after the first user message keeps the plain count", () => {
    const ctx = minimalContext();
    const { el, view } = mount(ctx, { presentation: "refreshed" });
    view.append(stderr("s1", "boot one"));
    view.append(stderr("s2", "boot two"));
    view.append(user("u1", "hello"));
    view.append(stderr("s3", "later"));
    assert.equal(textOf(row(el, "s1")!.querySelector(".toggle")!), "Agent started · 2 log lines",
      "the start-up run keeps its label");
    const later = row(el, "s3")!;
    assert.equal(later.dataset.stderrStartup, undefined);
    assert.equal(textOf(later.querySelector(".toggle")!), "1 stderr message");
    view.dispose();
  });

  it("the single start-up chunk is singular", () => {
    const ctx = minimalContext();
    const { el, view } = mount(ctx, { presentation: "refreshed" });
    view.append(stderr("s1", "only"));
    assert.equal(textOf(row(el, "s1")!.querySelector(".toggle")!), "Agent started · 1 log line");
    view.dispose();
  });
});

describe("round 2 R2-5: settled permission audit detail", () => {
  const settled = (extra: Record<string, unknown>): Record<string, unknown> => ({
    interactionId: "i1", kind: "permission", title: "Edit file", toolKind: "edit",
    outcome: "selected", chosenOptionId: "a", autoPicked: false,
    options: [{ optionId: "a", name: "Allow", kind: "allow_once" }],
    ...extra,
  });
  function build(card: Record<string, unknown>, openLocation = true): Element {
    const ctx = minimalContext();
    const mod = loadWebviewModule(ctx.context, join(__dirname, "../src/webview/settledCards.js")) as {
      buildSettledPermissionCard: (c: unknown, open: (i: number) => void, options: unknown) => Element;
    };
    return mod.buildSettledPermissionCard(card, () => undefined, { presentation: "refreshed", openLocation });
  }

  it("refreshed settled permission keeps locations and raw input behind a collapsed Details", () => {
    const card = build(settled({ rawInput: "rm -rf build", locations: [{ path: "/p/a.ts", line: 3 }] }));
    const detail = byClass(card, "permission-detail");
    assert.equal(detail.length, 1);
    assert.equal(detail[0]!.tag, "details");
    assert.equal(detail[0]!.getAttribute("open"), null);
    assert.ok(textOf(detail[0]!).includes("rm -rf build"));
    assert.ok(textOf(detail[0]!).includes("Open file — a.ts:3"));
    const hidden = build(settled({ locations: [{ path: "/p/a.ts" }] }), false);
    assert.equal(byClass(hidden, "loc").length, 0);
  });

  it("refreshed settled permission without audit detail renders no Details", () => {
    assert.equal(byClass(build(settled({})), "permission-detail").length, 0);
  });
});
