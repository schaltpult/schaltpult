// Stage 3a: the copied-in Lucide set. Every icon builds through the shared fake
// DOM (never a private document stub), is decorative, and carries no script,
// event-handler or link-shaped attribute anywhere in its tree (INV-4).

import assert from "node:assert/strict";
import { minimalContext, type Element } from "./support/fakeDom.js";
import { ICON_NAMES, ICON_SHAPES, icon, type IconName, type IconSize } from "../src/webview/icons.js";

const doc = minimalContext().context.document as Document;

/** `icon()` hands back the harness's fake node at runtime; the cast is the
 * test's only bridge between the DOM typings and the fake DOM. */
function build(name: IconName, size?: IconSize): Element {
  return icon(name, size, doc) as unknown as Element;
}

function walk(node: Element, visit: (el: Element) => void): void {
  visit(node);
  for (const child of node.children) walk(child, visit);
}

describe("icons (UI refresh stage 3a)", () => {
  it("builds every IconName with at least one drawing shape", () => {
    assert.deepEqual(
      Object.keys(ICON_SHAPES).sort(),
      [...ICON_NAMES].sort(),
      "the shape table covers exactly the icon names",
    );
    for (const name of ICON_NAMES) {
      const svg = build(name);
      assert.equal(svg.tag, "svg", `${name} roots at an svg`);
      assert.ok(svg.children.length > 0, `${name} has at least one shape`);
      for (const shape of svg.children) {
        assert.ok(Object.keys(shape.attrs).length > 0, `${name} <${shape.tag}> carries attributes`);
      }
    }
  });

  it("builds a decorative 24-viewBox svg with the shared stroke presentation", () => {
    const svg = build("folder");
    assert.equal(svg.getAttribute("viewBox"), "0 0 24 24");
    assert.equal(svg.getAttribute("aria-hidden"), "true");
    assert.equal(svg.getAttribute("focusable"), "false");
    assert.equal(svg.getAttribute("fill"), "none");
    assert.equal(svg.getAttribute("stroke"), "currentColor");
    assert.equal(svg.getAttribute("stroke-width"), "1.75");
    assert.equal(svg.getAttribute("stroke-linecap"), "round");
    assert.equal(svg.getAttribute("stroke-linejoin"), "round");
    assert.equal(svg.getAttribute("class"), "acp-icon");
  });

  it("sets width and height from the size argument, defaulting to 16", () => {
    for (const size of [12, 14, 16, 20] as const) {
      const svg = build("file", size);
      assert.equal(svg.getAttribute("width"), String(size));
      assert.equal(svg.getAttribute("height"), String(size));
      for (const child of svg.children) {
        assert.equal(child.getAttribute("width"), null, "shapes inherit the root size");
      }
    }
    const fallback = build("file", undefined);
    assert.equal(fallback.getAttribute("width"), "16");
    assert.equal(fallback.getAttribute("height"), "16");
  });

  it("keeps every element and attribute inert", () => {
    for (const name of ICON_NAMES) {
      walk(build(name), (node) => {
        assert.notEqual(node.tag.toLowerCase(), "script", `${name}: no script element`);
        for (const attr of Object.keys(node.attrs)) {
          assert.doesNotMatch(attr, /^on/i, `${name}: ${attr} is not an event handler`);
          assert.notEqual(attr, "href", `${name}: no href attribute`);
          assert.notEqual(attr, "xlink:href", `${name}: no xlink:href attribute`);
        }
      });
    }
  });
});
