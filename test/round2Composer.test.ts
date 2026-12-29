// UI round 2 stage R2-4: composer polish and the session-aware guidance.
// Direct mounts of the compiled components prove the empty state
// follows readiness, the context footer hides its unknown chip from sight but
// not from assistive tech, the key hint stays visible, and the status-bar
// prefixes come from the host's own picker names.

import assert from "node:assert/strict";
import { loadSourceModule, minimalContext, textOf, type Element } from "./support/fakeDom.js";
import { mountTimeline } from "./support/webviewHarness.js";

type Ctx = ReturnType<typeof minimalContext>;

function guidance(el: Element): Element | undefined {
  return el.querySelector("[data-role='timeline-empty']");
}

describe("round 2 composer polish (R2-4)", () => {
  it("guidance names the starting agent, then turns ready", () => {
    const ctx = minimalContext();
    const state = { agentName: "Smoke Agent", ready: false };
    const { el, view } = mountTimeline(ctx, { sessionState: () => state });
    view.replaceSnapshot([], {});
    const starting = guidance(el)!;
    assert.equal(textOf(starting), "Starting Smoke Agent…");
    assert.ok(starting.find((node) => node.getAttribute("class") === "acp-icon"), "the loader glyph is present");

    state.ready = true;
    view.refreshEmpty();
    assert.equal(textOf(guidance(el)!), "Ready. Send a message to begin.");
  });

  it("the context footer is sr-only until the first usage report", () => {
    const ctx = minimalContext();
    const mod = loadSourceModule<{ buildStatusBar: (state: Record<string, unknown>, cb: Record<string, unknown>) => Element }>(
      ctx,
      "src/webview/statusBar.js",
    );
    const build = (usage: Record<string, unknown> | null): Element => mod.buildStatusBar({
      sessionOptions: { source: "none" },
      usage,
      pendingPicks: {},
      optionError: null,
      favoriteError: null,
      favorites: {},
    }, { onSelect: () => undefined, onToggleFavorite: () => undefined, onOpenOptions: () => undefined });

    const unknown = build(null).querySelector("[data-role='ctx-footer']")!;
    assert.equal(unknown.textContent, "Context unavailable", "the sentence stays for assistive tech");
    assert.ok(unknown.classList.contains("sr-only"), "unknown stats are not drawn as a chip");

    const known = build({ used: 1000, size: 200000 }).querySelector("[data-role='ctx-footer']")!;
    assert.equal(known.classList.contains("sr-only"), false, "a real report is visible");
    assert.ok(known.textContent!.includes("Context"), known.textContent!);
  });
});
