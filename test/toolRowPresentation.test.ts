// UI refresh stage 3b: the refreshed tool row (icons, mono target, status chip)
// and the hidden-failure notice. The native path keeps its shipped title and
// status line; its disclosure glyph is the shared chevron. The shared fake DOM
// is the only DOM.

import assert from "node:assert/strict";
import { join } from "node:path";
import { findAll, loadWebviewModule, minimalContext, textOf, type Element } from "./support/fakeDom.js";
import { ICON_SHAPES } from "../src/webview/icons.js";

type Ctx = ReturnType<typeof minimalContext>;

interface RowHandleShape {
  root: Element;
  update(item: Record<string, unknown>): void;
  dispose(): void;
}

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
}

function prefsFor(ctx: Ctx): unknown {
  const mod = loadWebviewModule(ctx.context, join(__dirname, "../src/webview/viewPreferences.js")) as {
    ViewPreferences: new () => unknown;
  };
  return new mod.ViewPreferences();
}

function rowEnv(ctx: Ctx, overrides: Partial<EnvShape> = {}): EnvShape {
  return {
    chatId: () => "c1",
    scope: () => "root",
    prefs: prefsFor(ctx),
    emit: () => undefined,
    ...overrides,
  };
}

function loadRow(ctx: Ctx): (item: Record<string, unknown>, env: EnvShape) => RowHandleShape {
  const mod = loadWebviewModule(ctx.context, join(__dirname, "../src/webview/toolRow.js")) as {
    mountToolRow: (item: Record<string, unknown>, env: EnvShape) => RowHandleShape;
  };
  return mod.mountToolRow;
}

function loadTimeline(ctx: Ctx): (el: Element, env: Record<string, unknown>) => TimelineShape {
  const mod = loadWebviewModule(ctx.context, join(__dirname, "../src/webview/timelineView.js")) as {
    createTimelineView: (el: Element, env: Record<string, unknown>) => TimelineShape;
  };
  return mod.createTimelineView;
}

function item(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return { id: "tool-1", toolCallId: "call_1", title: "Edit", kind: "edit", status: "done", html: "<p>done</p>", ...overrides };
}

function firstPathD(svg: Element): string | null {
  return svg.children[0]?.getAttribute("d") ?? null;
}

function shapeD(name: keyof typeof ICON_SHAPES): string | null {
  const first = ICON_SHAPES[name][0];
  return first === undefined ? null : first[1].d ?? null;
}

describe("tool row refreshed presentation (UI refresh stage 3b)", () => {
  it("native rows keep the shipped title and status suffix", () => {
    const ctx = minimalContext();
    const handle = loadRow(ctx)(item(), rowEnv(ctx));
    const toggle = findAll(handle.root, "tool-toggle")[0]!;
    assert.equal(handle.root.dataset.presentation, undefined, "no refreshed marker on the native row");
    assert.equal(toggle.children.length, 3, "glyph, title, status only");
    assert.equal(toggle.children[0]!.className, "toggle-glyph");
    assert.equal(toggle.children[1]!.textContent, "Edit (edit)", "the native title carries the kind");
    assert.equal(toggle.children[2]!.className, "status-done");
    assert.equal(toggle.children[2]!.textContent, " — done", "the native status keeps the em dash prefix");
    assert.equal(toggle.title, "", "no hover title on the native toggle");
    assert.equal(findAll(handle.root, "tool-target").length, 0, "no refreshed title class");
    assert.equal(findAll(handle.root, "sr-only").length, 0, "no sr-only kind span");
    assert.equal(findAll(handle.root, "acp-chip").length, 0, "no chip");
    assert.equal(toggle.children[0]!.children[0]!.tag, "svg", "the glyph is the shared chevron");
    handle.dispose();
  });

  it("refreshed rows render a kind icon, the mono target, an sr-only kind and a hidden done state", () => {
    const ctx = minimalContext();
    const handle = loadRow(ctx)(item(), rowEnv(ctx, { presentation: "refreshed" }));
    const toggle = findAll(handle.root, "tool-toggle")[0]!;
    assert.equal(handle.root.dataset.presentation, "refreshed");
    const kind = toggle.children[1]!;
    assert.equal(kind.tag, "svg", "the kind icon is the second child, after the glyph");
    assert.equal(kind.getAttribute("class"), "acp-icon");
    assert.equal(firstPathD(kind), shapeD("file-pen"), "edit maps to file-pen");
    assert.ok(kind.classList.contains("kind-ok"), "a successful call tints the kind icon with the ok colour");
    const target = findAll(handle.root, "tool-target")[0]!;
    assert.equal(target.textContent, "Edit", "the visible title is only the item title");
    assert.equal(toggle.title, "Edit", "the full title stays on hover");
    assert.equal(findAll(handle.root, "sr-only")[0]!.textContent, "(edit)", "the kind word stays for screen readers");
    assert.equal(findAll(handle.root, "acp-chip").length, 0, "a successful call shows no visible pill");
    const state = findAll(handle.root, "status-done")[0]!;
    assert.ok(state.classList.contains("sr-only"), "the status word is visually hidden, not removed");
    assert.equal(textOf(state), "done", "the hidden state text keeps the done word (D-32)");
    handle.dispose();
  });

  it("a failed row keeps its visible pill", () => {
    const ctx = minimalContext();
    const handle = loadRow(ctx)(item({ status: "failed" }), rowEnv(ctx, { presentation: "refreshed" }));
    const toggle = findAll(handle.root, "tool-toggle")[0]!;
    const chip = findAll(toggle, "acp-chip")[0]!;
    assert.equal(chip.dataset.tone, "bad");
    assert.ok(chip.classList.contains("status-failed"));
    assert.equal(textOf(chip), "failed");
    assert.equal(toggle.children[1]!.classList.contains("kind-ok"), false, "the failed icon is not ok-tinted");
    handle.dispose();
  });

  it("the chevron swaps in place on toggle and the toggle node is never re-created", () => {
    const ctx = minimalContext();
    const handle = loadRow(ctx)(item(), rowEnv(ctx, { presentation: "refreshed" }));
    const toggle = findAll(handle.root, "tool-toggle")[0]!;
    const glyph = toggle.children[0]!;
    const before = glyph.children[0]!;
    assert.equal(firstPathD(before), shapeD("chevron-right"), "collapsed rows point right");
    toggle.click();
    const after = glyph.children[0]!;
    assert.equal(findAll(handle.root, "tool-toggle")[0], toggle, "the toggle keeps its identity");
    assert.notEqual(after, before, "the glyph icon is swapped");
    assert.equal(firstPathD(after), shapeD("chevron-down"), "open rows point down");
    handle.dispose();
  });

  it("a kind change swaps the icon in place and keeps the row and toggle nodes", () => {
    const ctx = minimalContext();
    const handle = loadRow(ctx)(item({ kind: "read", title: "Read src/http/client.ts" }), rowEnv(ctx, { presentation: "refreshed" }));
    const root = handle.root;
    const toggle = findAll(root, "tool-toggle")[0]!;
    const readIcon = toggle.children[1]!;
    assert.equal(firstPathD(readIcon), shapeD("file-search"), "read maps to file-search");
    handle.update(item({ kind: "edit", title: "Edit src/http/client.ts" }));
    const editIcon = toggle.children[1]!;
    assert.notEqual(editIcon, readIcon, "the kind icon node is replaced");
    assert.equal(firstPathD(editIcon), shapeD("file-pen"), "edit maps to file-pen");
    assert.equal(handle.root, root, "the row root is the same node");
    assert.equal(findAll(root, "tool-toggle")[0], toggle, "the toggle is the same node");
    handle.dispose();
  });

  it("running shows an info chip with a 12px loader and the word", () => {
    const ctx = minimalContext();
    const handle = loadRow(ctx)(item({ status: "running" }), rowEnv(ctx, { presentation: "refreshed" }));
    const chip = findAll(handle.root, "acp-chip")[0]!;
    assert.equal(chip.dataset.tone, "info");
    assert.ok(chip.classList.contains("status-running"));
    const spinner = chip.children[0]!;
    assert.equal(spinner.tag, "svg");
    assert.equal(spinner.getAttribute("width"), "12");
    assert.equal(textOf(chip), "running");
    handle.dispose();
  });

  it("pending shows a neutral chip and keeps the word", () => {
    const ctx = minimalContext();
    const handle = loadRow(ctx)(item({ status: "pending" }), rowEnv(ctx, { presentation: "refreshed" }));
    const chip = findAll(handle.root, "acp-chip")[0]!;
    assert.equal(chip.dataset.tone, undefined);
    assert.equal(textOf(chip), "pending");
    handle.dispose();
  });

  it("the hidden-failure notice is gated and keeps the glyph for forced colors", () => {
    const ctx = minimalContext();
    const el = ctx.mountPoint("timeline");
    const view = loadTimeline(ctx)(el, {
      chatId: () => "c1",
      scope: () => "root",
      prefs: prefsFor(ctx),
      emit: () => undefined,
      presentation: "refreshed",
      onCrashSeen: () => undefined,
      visibility: {
        reasoningMode: () => "auto",
        toolMode: () => "hide",
        subscribe: () => () => undefined,
      },
    });
    view.append({ type: "tool", id: "t1", toolCallId: "c1", title: "Boom", kind: "execute", status: "failed" });
    const notice = el.children.find((c) => c.classList.contains("tool-failure"))!;
    assert.ok(notice, "the notice mounts while tool calls are hidden");
    assert.equal(notice.dataset.presentation, "refreshed");
    const icon = notice.children[0]!;
    assert.equal(icon.tag, "svg");
    assert.equal(icon.getAttribute("class"), "acp-icon");
    assert.equal(icon.children[0]!.tag, "circle", "circle-x leads with its ring");
    assert.equal(icon.children[0]!.getAttribute("r"), "10");
    const glyph = findAll(notice, "tool-failure-glyph")[0]!;
    assert.ok(glyph.classList.contains("sr-only"), "the glyph text is visually hidden while the icon shows");
    assert.equal(glyph.textContent, "✗");
    assert.equal(findAll(notice, "tool-failure-text")[0]!.textContent, "Tool call failed: Boom");
    view.dispose();
  });

  it("the native failure notice keeps the glyph-first markup (INV-2)", () => {
    const ctx = minimalContext();
    const el = ctx.mountPoint("timeline");
    const view = loadTimeline(ctx)(el, {
      chatId: () => "c1",
      scope: () => "root",
      prefs: prefsFor(ctx),
      emit: () => undefined,
      onCrashSeen: () => undefined,
      visibility: {
        reasoningMode: () => "auto",
        toolMode: () => "hide",
        subscribe: () => () => undefined,
      },
    });
    view.append({ type: "tool", id: "t1", toolCallId: "c1", title: "Boom", kind: "execute", status: "failed" });
    const notice = el.children.find((c) => c.classList.contains("tool-failure"))!;
    assert.ok(notice, "the notice mounts");
    assert.equal(notice.dataset.presentation, undefined);
    assert.equal(notice.children[0]!.className, "tool-failure-glyph");
    assert.equal(notice.children[0]!.textContent, "✗");
    assert.equal(findAll(notice, "sr-only").length, 0);
    assert.equal(notice.find((n) => n.tag === "svg"), undefined);
    view.dispose();
  });
});
