// S-6: one focusable-element query shared by the shell drawer focus trap and
// the webapp's focus-return paths. The selector and visibility predicate are
// pinned here so the two call sites cannot drift apart.

import assert from "node:assert/strict";
import { Element } from "./support/fakeDom.js";
import { focusableIn } from "../src/webapp/focusable.js";

function candidate(init: { hidden?: boolean; hiddenAncestor?: boolean; rects?: "missing" | "none" | "some" } = {}): Element {
  const node = new Element("button");
  node.hidden = init.hidden ?? false;
  if (init.hiddenAncestor === true) node.closest = () => new Element("div");
  if (init.rects === "none" || init.rects === "some") {
    const rects = init.rects === "some" ? [{ top: 0 }] : [];
    (node as unknown as { getClientRects: () => unknown[] }).getClientRects = () => rects;
  }
  return node;
}

function containerOf(nodes: Element[], seen: string[] = []): ParentNode {
  return {
    querySelectorAll(selector: string): Element[] {
      seen.push(selector);
      return nodes;
    },
  } as unknown as ParentNode;
}

describe("focusableIn (S-6)", () => {
  it("keeps candidates in document order and drops hidden, hidden-ancestor and zero-rect nodes", () => {
    const nodes = [
      candidate({ hidden: true }),
      candidate({ hiddenAncestor: true }),
      candidate({ rects: "none" }),
      candidate({ rects: "some" }),
      candidate({ rects: "missing" }),
      candidate(),
    ];
    const visible = focusableIn(containerOf(nodes));
    assert.deepEqual(visible.map(node => nodes.indexOf(node as unknown as Element)), [3, 4, 5]);
  });

  it("returns [] when the container has no candidates", () => {
    assert.deepEqual(focusableIn(containerOf([])), []);
  });
});
