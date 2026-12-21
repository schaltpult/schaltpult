// Extracted from ./slashPopup.test.ts by scripts/extract-r-tests.mjs — R-bucket tests only.
// Review, then: node scripts/test-tiers.mjs archive --bucket R
// 05-04 Task 3 (D-10, UI-07): the slash-command popup — a pure renderer
// filter over host-pushed availableCommands (full-list replacement, 05-02).

import assert from "node:assert/strict";
import { renderer, type Element as FakeElement } from "./support/fakeDom.js";

const COMMANDS = [
  { name: "build", description: "Build it", inputHint: "target" },
  { name: "run", description: "Run the thing" },
];

function chat(r: ReturnType<typeof renderer>, commands: unknown[] | null = COMMANDS): void {
  r.receive({ t: "view", view: "show-chat", chatId: "c", cwd: "/ws", bannerTitle: "nobs", availableCommands: commands, sessionOptions: { source: "none" } });
}

function composer(r: ReturnType<typeof renderer>): FakeElement {
  const el = r.root.find((e) => e.dataset.role === "composer-input");
  assert.ok(el, "composer input");
  return el!;
}

function type(r: ReturnType<typeof renderer>, text: string): FakeElement {
  const el = composer(r);
  el.value = text;
  el.dispatch("input");
  return el;
}

function popup(r: ReturnType<typeof renderer>): FakeElement | undefined {
  return r.root.find((e) => e.dataset.role === "slash-popup");
}

function hint(r: ReturnType<typeof renderer>): FakeElement | undefined {
  return r.root.find((e) => e.dataset.role === "slash-empty-hint");
}

describe("slash popup", () => {

  it("renders above the composer inside [data-role='bottom'], before the resize handle (06.1 layout)", () => {
    const r = renderer(false);
    chat(r);
    type(r, "/b");
    const p = popup(r)!;
    const bottom = r.root.find((e) => e.dataset.role === "bottom")!;
    assert.equal(p.parent, bottom, "popup is a [data-role='bottom'] child");
    const handle = r.root.find((e) => e.dataset.role === "composer-resize")!;
    assert.ok(bottom.children.indexOf(p) < bottom.children.indexOf(handle),
      "popup precedes the resize handle — never displaces the composer");
    assert.ok(r.sent.some((m) => m.command === "chat/popup-state" && m.open === true),
      "popup-state emission unchanged from the new surface");
  });
});

// 06.2-04 Task 2 (B04): the slash surfaces must mount through STANDARD DOM
// parentage (`parentElement`), never a fake-DOM-only property — in a real
// browser `handle.parent` is undefined and the #app fallback's insertBefore
// throws NotFoundError, so the popup/hint never appear.
describe("B04: standard parentage of slash surfaces", () => {
  it("popup attaches inside [data-role='bottom'] via parentElement, before the resize handle", () => {
    const r = renderer(false);
    chat(r);
    type(r, "/b");
    const p = popup(r)!;
    assert.ok(p, "popup rendered");
    assert.equal(p.parentElement!.dataset.role, "bottom", "standard parentElement parent is [data-role='bottom']");
    const bottom = p.parentElement!;
    const handle = bottom.children.find((e) => e.dataset.role === "composer-resize")!;
    assert.ok(bottom.children.indexOf(p) < bottom.children.indexOf(handle), "before the handle");
  });

  it("empty hint attaches inside [data-role='bottom'] via parentElement too", () => {
    const r = renderer(false);
    chat(r, []);
    type(r, "/foo");
    const h = hint(r)!;
    assert.ok(h, "hint rendered");
    assert.equal(h.parentElement!.dataset.role, "bottom", "hint parent is [data-role='bottom'], never a flex child of .composer");
  });

  it("live command-list replacement keeps the popup parented in [data-role='bottom']", () => {
    const r = renderer(false);
    chat(r);
    type(r, "/");
    r.receive({ t: "session-meta", chatId: "c", bannerTitle: "nobs", usage: null, availableCommands: [{ name: "bundle", description: "B" }] });
    const p = popup(r)!;
    assert.ok(p, "popup re-rendered");
    assert.equal(p.parentElement!.dataset.role, "bottom", "replacement stays in [data-role='bottom']");
  });
});
