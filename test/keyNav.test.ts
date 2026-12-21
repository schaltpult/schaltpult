// Shared key-navigation leaf module: the stepIndex table and the popup ARIA
// state writes, against the shared fake DOM (no private Element stub).

import assert from "node:assert/strict";
import { createPopupState, stepIndex } from "../src/webview/keyNav.js";
import { Element, minimalContext } from "./support/fakeDom.js";

const NAV_KEYS = ["ArrowDown", "ArrowUp", "Home", "End"] as const;
const NON_NAV_KEYS = ["Enter", "PageDown", "a", " "];

/** Independent oracle: ordered positions with wrap or clamp arithmetic. */
function expectedStep(key: string, current: number, length: number, wrap: boolean): number | undefined {
  if (length === 0 || !(NAV_KEYS as readonly string[]).includes(key)) return undefined;
  if (key === "Home") return 0;
  if (key === "End") return length - 1;
  const delta = key === "ArrowDown" ? 1 : -1;
  if (wrap) {
    if (current < 0) return delta > 0 ? 0 : length - 1;
    return (current + delta + length) % length;
  }
  return Math.max(0, Math.min(current + delta, length - 1));
}

describe("keyNav stepIndex", () => {
  for (const wrap of [true, false]) {
    it(`${wrap ? "wrap" : "clamp"} table: lengths 0..4, current -1..length, every key`, () => {
      for (let length = 0; length <= 4; length++) {
        for (let current = -1; current <= length; current++) {
          for (const key of [...NAV_KEYS, ...NON_NAV_KEYS]) {
            const expected = expectedStep(key, current, length, wrap);
            assert.equal(
              stepIndex(key, current, length, { wrap }),
              expected,
              `key=${JSON.stringify(key)} current=${current} length=${length} wrap=${wrap}`,
            );
          }
        }
      }
    });
  }

  it("pins the boundary results each site relies on", () => {
    assert.equal(stepIndex("ArrowDown", -1, 3, { wrap: true }), 0, "wrap Down from outside starts at the first");
    assert.equal(stepIndex("ArrowUp", -1, 3, { wrap: true }), 2, "wrap Up from outside starts at the last");
    assert.equal(stepIndex("ArrowUp", 0, 3, { wrap: true }), 2, "wrap Up from the first wraps");
    assert.equal(stepIndex("ArrowDown", 2, 3, { wrap: true }), 0, "wrap Down from the last wraps");
    assert.equal(stepIndex("ArrowUp", 0, 3, { wrap: false }), 0, "clamp Up stops at the first");
    assert.equal(stepIndex("ArrowDown", 2, 3, { wrap: false }), 2, "clamp Down stops at the last");
    assert.equal(stepIndex("ArrowDown", -1, 3, { wrap: false }), 0, "clamp Down from outside starts at the first");
    assert.equal(stepIndex("ArrowUp", -1, 3, { wrap: false }), 0, "clamp Up from outside lands on the first");
    assert.equal(stepIndex("End", 1, 3, { wrap: false }), 2);
    assert.equal(stepIndex("Home", 1, 3, { wrap: false }), 0);
    assert.equal(stepIndex("ArrowDown", 0, 0, { wrap: true }), undefined, "empty list has no next index");
    assert.equal(stepIndex("a", 0, 3, { wrap: true }), undefined, "non-navigation key is not handled");
  });
});

function recordingElement(tag: string, writes: string[]): Element {
  const el = new Element(tag);
  const setAttribute = el.setAttribute.bind(el);
  const removeAttribute = el.removeAttribute.bind(el);
  el.setAttribute = (name: string, value: string): void => {
    writes.push(`set ${name}=${value}`);
    setAttribute(name, value);
  };
  el.removeAttribute = (name: string): void => {
    writes.push(`remove ${name}`);
    removeAttribute(name);
  };
  return el;
}

const asHtml = (el: Element): HTMLElement => el as unknown as HTMLElement;

describe("keyNav createPopupState", () => {
  it("explicit close writes aria-expanded false and removes aria-activedescendant before the list is hidden", () => {
    const ctx = minimalContext();
    const writes: string[] = [];
    const input = recordingElement("input", writes);
    const list = recordingElement("div", writes);
    input.ownerDocument = ctx.document;
    list.setAttribute("hidden", "");
    writes.length = 0;
    const popup = createPopupState({ input: asHtml(input), list: asHtml(list) });

    popup.setOpen(true);
    assert.equal(input.getAttribute("aria-expanded"), "true");
    assert.equal(list.hasAttribute("hidden"), false);
    assert.deepEqual(writes, ["set aria-expanded=true", "remove hidden"], "open writes in this order");

    writes.length = 0;
    popup.setActive("opt-1");
    assert.equal(input.getAttribute("aria-activedescendant"), "opt-1");
    assert.deepEqual(writes, ["set aria-activedescendant=opt-1"]);

    writes.length = 0;
    popup.setActive(undefined);
    assert.equal(input.hasAttribute("aria-activedescendant"), false, "no active id removes the attribute");
    assert.deepEqual(writes, ["remove aria-activedescendant"]);

    popup.setActive("opt-2");
    writes.length = 0;
    popup.setOpen(false);
    assert.equal(input.getAttribute("aria-expanded"), "false");
    assert.equal(input.hasAttribute("aria-activedescendant"), false, "close drops the active descendant");
    assert.equal(list.hasAttribute("hidden"), true);
    assert.deepEqual(writes, [
      "set aria-expanded=false",
      "remove aria-activedescendant",
      "set hidden=",
    ]);
  });

  it("remove close leaves no aria-expanded attribute and drops aria-activedescendant", () => {
    const ctx = minimalContext();
    const writes: string[] = [];
    const input = recordingElement("textarea", writes);
    input.ownerDocument = ctx.document;
    const popup = createPopupState({ input: asHtml(input), closed: "remove" });

    popup.setOpen(true);
    popup.setActive("slash-opt-1");
    assert.equal(input.getAttribute("aria-expanded"), "true");
    assert.equal(input.getAttribute("aria-activedescendant"), "slash-opt-1");

    writes.length = 0;
    popup.setOpen(false);
    assert.equal(input.hasAttribute("aria-expanded"), false, "remove mode deletes the attribute");
    assert.equal(input.hasAttribute("aria-activedescendant"), false);
    assert.deepEqual(writes, ["remove aria-expanded", "remove aria-activedescendant"]);
  });
});
