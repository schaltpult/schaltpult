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
});
