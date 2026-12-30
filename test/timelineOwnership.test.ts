// Timeline ownership seams: the notice row path, the crash row's reconnect
// state and the shared DOM row helpers. Uses the shared fake DOM.

import assert from "node:assert/strict";
import { join } from "node:path";
import { Element, findAll, loadWebviewModule, minimalContext } from "./support/fakeDom.js";

type Ctx = ReturnType<typeof minimalContext>;

interface TimelineShape {
  append(item: Record<string, unknown>): void;
  appendNoticeRow(notice: { id: string; tone: "error" | "warning"; text: string; local?: boolean }): void;
  replaceSnapshot(items: Record<string, unknown>[], target: Record<string, unknown>): void;
  resetReconnect(): void;
  dispose(): void;
}

function prefsFor(ctx: Ctx): unknown {
  const mod = loadWebviewModule(ctx.context, join(__dirname, "../src/webview/viewPreferences.js")) as {
    ViewPreferences: new () => unknown;
  };
  return new mod.ViewPreferences();
}

function mount(ctx: Ctx): { el: Element; view: TimelineShape; sent: unknown[] } {
  const el = ctx.mountPoint("timeline") as unknown as Element;
  const sent: unknown[] = [];
  const mod = loadWebviewModule(ctx.context, join(__dirname, "../src/webview/timelineView.js")) as {
    createTimelineView: (el: Element, env: Record<string, unknown>) => TimelineShape;
  };
  const view = mod.createTimelineView(el, {
    chatId: () => "c1",
    scope: () => "root",
    prefs: prefsFor(ctx),
    emit: (...args: unknown[]) => { sent.push(args); },
    onCrashSeen: () => undefined,
  });
  return { el, view, sent };
}

describe("timeline notice rows", () => {
  it("appendNoticeRow mounts a real row: id, tone, text and empty-state sync", () => {
    const ctx = minimalContext();
    const { el, view } = mount(ctx);
    view.replaceSnapshot([], {});
    assert.ok(el.querySelector("[data-role='timeline-empty']"), "empty guidance before content");
    view.appendNoticeRow({ id: "notice-row-1", tone: "warning", text: "Nothing was restarted." });
    const row = findAll(el, "notice")[0];
    assert.ok(row, "a toned notice row");
    assert.equal(row!.classList.contains("tone-warning"), true);
    assert.equal(row!.dataset.id, "notice-row-1");
    assert.equal(row!.textContent, "Nothing was restarted.");
    assert.equal(el.querySelector("[data-role='timeline-empty']"), undefined, "guidance yields to the notice");
    view.dispose();
  });
});

describe("timeline notice rows", () => {
  it("marks only local notice rows with the local data marker", () => {
    const ctx = minimalContext();
    const { el, view } = mount(ctx);
    view.replaceSnapshot([], {});
    view.appendNoticeRow({ id: "notice-row-1", tone: "warning", text: "local", local: true });
    assert.equal(findAll(el, "notice")[0]!.dataset.local, "true");
    view.replaceSnapshot([{ type: "notice", id: "host-notice", tone: "warning", text: "host" }], {});
    const host = findAll(el, "notice")[0]!;
    assert.equal(host.dataset.id, "host-notice");
    assert.equal(host.dataset.local, undefined, "host snapshot notices are anchorable");
    view.dispose();
  });
});

describe("crash row reconnect ownership", () => {
  it("resetReconnect clears the row's button through its handle", () => {
    const ctx = minimalContext();
    const { el, view, sent } = mount(ctx);
    view.append({ type: "crash", id: "crash-1", text: "boom" });
    const button = findAll(el, "btn-secondary")[0]!;
    assert.equal(button.textContent, "Reconnect the agent");
    button.click();
    assert.equal(button.getAttribute("aria-busy"), "true");
    assert.equal(button.getAttribute("aria-disabled"), "true");
    view.resetReconnect();
    assert.equal(button.hasAttribute("aria-busy"), false);
    assert.equal(button.hasAttribute("aria-disabled"), false);
    button.click();
    assert.equal(sent.length, 2, "a second Reconnect emits again after the reset");
    view.dispose();
  });
});

describe("timeline DOM helpers", () => {
  it("rowOf normalizes absence to null and the helpers share one id convention", () => {
    const ctx = minimalContext();
    const mod = loadWebviewModule(ctx.context, join(__dirname, "../src/webview/timelineDom.js")) as {
      rowOf(root: Element, id: string): Element | null;
      topLevelRow(root: Element, node: Element): Element | undefined;
      hasRowId(node: Element): boolean;
      rowIdOf(node: Element): string;
      isRowAnchor(node: Element, receiptClass: string): boolean;
    };
    const root = new Element("div");
    const row = new Element("div");
    row.dataset.id = "r1";
    const inner = new Element("div");
    row.appendChild(inner);
    root.appendChild(row);
    assert.equal(mod.rowOf(root, "r1"), row);
    assert.equal(mod.rowOf(root, "absent"), null);
    assert.equal(mod.topLevelRow(root, inner), row);
    assert.equal(mod.hasRowId(row), true);
    assert.equal(mod.rowIdOf(row), "r1");
    assert.equal(mod.hasRowId(inner), false);
    assert.equal(mod.rowIdOf(inner), "");
    assert.equal(mod.isRowAnchor(row, "turn-receipt"), true);
    assert.equal(mod.isRowAnchor(inner, "turn-receipt"), false);
    const receipt = new Element("div");
    receipt.className = "turn-receipt";
    assert.equal(mod.isRowAnchor(receipt, "turn-receipt"), true);
  });
});
