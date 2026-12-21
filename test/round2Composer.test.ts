// UI round 2 stage R2-4: composer polish and the session-aware guidance.
// Direct mounts of the compiled components prove the refreshed empty state
// follows readiness, the context footer hides its unknown chip from sight but
// not from assistive tech, the key hint stays visible, and the status-bar
// prefixes come from the host's own picker names. Native mounts stay shipped.

import assert from "node:assert/strict";
import { join } from "node:path";
import { loadWebviewModule, minimalContext, textOf, type Element } from "./support/fakeDom.js";

type Ctx = ReturnType<typeof minimalContext>;

interface TimelineShape {
  replaceSnapshot(items: Record<string, unknown>[], target: Record<string, unknown>): void;
  refreshEmpty(): void;
  dispose(): void;
}

interface TimelineEnvShape {
  chatId(): string;
  scope(): string;
  prefs: unknown;
  emit(intent: Record<string, unknown>): void;
  presentation?: "refreshed";
  sessionState?(): { agentName: string; ready: boolean };
  onCrashSeen(): void;
}

const TIMELINE = join(__dirname, "..", "src", "webview", "timelineView.js");
const COMPOSER = join(__dirname, "..", "src", "webview", "composer.js");
const STATUS_BAR = join(__dirname, "..", "src", "webview", "statusBar.js");

function mountTimeline(ctx: Ctx, overrides: Partial<TimelineEnvShape> = {}): { el: Element; view: TimelineShape } {
  const prefsMod = loadWebviewModule(ctx.context, join(__dirname, "..", "src", "webview", "viewPreferences.js")) as {
    ViewPreferences: new () => unknown;
  };
  const mod = loadWebviewModule(ctx.context, TIMELINE) as {
    createTimelineView: (el: Element, env: TimelineEnvShape) => TimelineShape;
  };
  const el = ctx.mountPoint("timeline");
  const view = mod.createTimelineView(el, {
    chatId: () => "c1",
    scope: () => "root",
    prefs: new prefsMod.ViewPreferences(),
    emit: () => undefined,
    onCrashSeen: () => undefined,
    ...overrides,
  });
  return { el, view };
}

function guidance(el: Element): Element | undefined {
  return el.querySelector("[data-role='timeline-empty']");
}

describe("round 2 composer polish (R2-4)", () => {
  it("refreshed guidance names the starting agent, then turns ready; native keeps the shipped copy", () => {
    const ctx = minimalContext();
    const state = { agentName: "Smoke Agent", ready: false };
    const { el, view } = mountTimeline(ctx, { presentation: "refreshed", sessionState: () => state });
    view.replaceSnapshot([], {});
    const starting = guidance(el)!;
    assert.equal(textOf(starting), "Starting Smoke Agent…");
    assert.ok(starting.find((node) => node.getAttribute("class") === "acp-icon"), "the loader glyph is present");

    state.ready = true;
    view.refreshEmpty();
    assert.equal(textOf(guidance(el)!), "Ready. Send a message to begin.");

    const nativeCtx = minimalContext();
    const native = mountTimeline(nativeCtx);
    native.view.replaceSnapshot([], {});
    assert.equal(textOf(guidance(native.el)!), "No messages yet — send a prompt to begin.");
  });

  it("the refreshed context footer is sr-only until the first usage report", () => {
    const ctx = minimalContext();
    const mod = loadWebviewModule(ctx.context, STATUS_BAR) as {
      buildStatusBar: (state: Record<string, unknown>, cb: Record<string, unknown>) => Element;
    };
    const build = (usage: Record<string, unknown> | null): Element => mod.buildStatusBar({
      sessionOptions: { source: "none" },
      usage,
      pendingPicks: {},
      optionError: null,
      favoriteError: null,
      favorites: {},
      presentation: "refreshed",
    }, { onSelect: () => undefined, onToggleFavorite: () => undefined, onOpenOptions: () => undefined });

    const unknown = build(null).querySelector("[data-role='ctx-footer']")!;
    assert.equal(unknown.textContent, "Context unavailable", "the sentence stays for assistive tech");
    assert.ok(unknown.classList.contains("sr-only"), "unknown stats are not drawn as a chip");

    const known = build({ used: 1000, size: 200000 }).querySelector("[data-role='ctx-footer']")!;
    assert.equal(known.classList.contains("sr-only"), false, "a real report is visible");
    assert.ok(known.textContent!.includes("Context"), known.textContent!);
  });

  it("the refreshed key hint stays visible regardless of focus or draft text", () => {
    const ctx = minimalContext();
    const mod = loadWebviewModule(ctx.context, COMPOSER) as {
      createComposer: (opts: unknown) => { input: Element; keyHint: Element; dispose(): void };
    };
    const composer = mod.createComposer({
      chatId: "c1",
      initialHeight: 90,
      presentation: "refreshed",
      intents: {
        send: () => undefined, draft: () => undefined, pasteImage: () => undefined,
        pasteImageUri: () => undefined, attachClientFile: () => undefined,
        removeAttachment: () => undefined, cancelTurn: () => undefined,
        cancelLoad: () => undefined, closeOptions: () => undefined,
        heightChange: () => undefined, popupOpened: () => undefined,
        popupClosed: () => undefined, queueRemove: () => undefined, queueClear: () => undefined,
      },
    });
    const { input, keyHint } = composer;
    assert.equal(keyHint.dataset.idle, undefined, "no idle-state hiding");

    input.focus();
    input.dispatch("focus");
    assert.equal(keyHint.dataset.idle, undefined, "focused shows the hint");

    input.value = "x";
    input.dispatch("input");
    assert.equal(keyHint.dataset.idle, undefined, "draft text keeps the hint");

    input.value = "";
    input.dispatch("input");
    assert.equal(keyHint.dataset.idle, undefined, "clearing keeps the hint");

    input.blur();
    input.dispatch("blur");
    assert.equal(keyHint.dataset.idle, undefined, "blur keeps the hint");
    composer.dispose();
  });

  it("refreshed status controls carry host-named prefixes and an icon opener", () => {
    const ctx = minimalContext();
    const mod = loadWebviewModule(ctx.context, STATUS_BAR) as {
      buildStatusBar: (state: Record<string, unknown>, cb: Record<string, unknown>) => Element;
    };
    const bar = mod.buildStatusBar({
      sessionOptions: {
        source: "configOptions",
        options: [
          { id: "model", name: "Model", category: "model", currentValue: "m1",
            values: [{ value: "m1", label: "Model One" }] },
          { id: "thought", name: "Thought", category: "thought", currentValue: "on",
            values: [{ value: "on", label: "On" }] },
        ],
      },
      usage: null,
      pendingPicks: {},
      optionError: null,
      favoriteError: null,
      favorites: {},
      presentation: "refreshed",
    }, { onSelect: () => undefined, onToggleFavorite: () => undefined, onOpenOptions: () => undefined });

    const labels = bar.querySelectorAll(".session-control-label").map((label) => label.textContent);
    assert.deepEqual(labels, ["Model", "Thought"], "the prefix is the host's picker name");
    assert.equal(bar.querySelectorAll(".session-control-group").length, 2, "each control is paired with its prefix");

    const opener = bar.querySelector("[data-role='options-opener']")!;
    assert.equal(opener.getAttribute("aria-label"), "Session options");
    assert.equal(opener.title, "Open session options", "a tooltip explains the icon");
    assert.ok(opener.find((node) => node.getAttribute("class") === "acp-icon"), "the sliders icon is drawn");
    assert.equal(textOf(opener), "Session options", "the label stays as sr-only text");
  });
});
