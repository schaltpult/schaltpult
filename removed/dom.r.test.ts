// Extracted from ./dom.test.ts by scripts/extract-r-tests.mjs — R-bucket tests only.
// Review, then: node scripts/test-tiers.mjs archive --bucket R
// Shared DOM helpers: the typed element factories and the write-only-on-change
// setters. Elements come from the shared fake DOM; `document` is installed for
// the duration of each test because the factories read the ambient global.

import assert from "node:assert/strict";
import { el, h, toggleHidden } from "../src/webview/dom.js";
import { Element } from "./support/fakeDom.js";

type Writes = { textContent: number; title: number; id: number; className: number };

const counters = new WeakMap<object, Writes>();

/** Harness element whose four DOM properties count their assignments, so a
 * "no write" assertion is observable instead of inferred from the end state. */
function tracked(tag: string): Element {
  const node = new Element(tag);
  const writes: Writes = { textContent: 0, title: 0, id: 0, className: 0 };
  counters.set(node, writes);
  for (const prop of ["textContent", "title", "id", "className"] as const) {
    let value = node[prop];
    Object.defineProperty(node, prop, {
      configurable: true,
      get: () => value,
      set: (next: string) => { writes[prop] += 1; value = next; },
    });
  }
  return node;
}

function writesOf(node: object): Readonly<Writes> {
  const writes = counters.get(node);
  assert.ok(writes, "element was not created by the tracked document");
  return writes;
}

/** Factories are typed against the real DOM; at runtime they build harness elements. */
function harness(node: HTMLElement): Element {
  return node as unknown as Element;
}

/** The harness element as the real-DOM type the helpers accept. */
function dom(node: Element): HTMLElement {
  return node as unknown as HTMLElement;
}

const GLOBAL = globalThis as { document?: unknown };
const ORIGINAL_DOCUMENT = GLOBAL.document;

describe("dom helpers", () => {
  // Hooks live inside the suite: top-level hooks would be mocha root hooks and
  // replace `document` for every other test file in the same process.
  beforeEach(() => {
    GLOBAL.document = { createElement: (tag: string) => tracked(tag) };
  });

  afterEach(() => {
    GLOBAL.document = ORIGINAL_DOCUMENT;
  });

  describe("h", () => {

    it("creates the tag without a class", () => {
      const node = harness(h("div"));
      assert.equal(node.tag, "div");
      assert.equal(node.className, "");
      assert.equal(writesOf(node).className, 0);
    });

    it("leaves className unset for an empty-string class", () => {
      const node = harness(h("div", ""));
      assert.equal(node.className, "");
      assert.equal(writesOf(node).className, 0, "h keeps its truthiness check");
    });
  });

  describe("el", () => {

    it("applies empty-string id and class because only undefined is skipped", () => {
      const node = harness(el("section", "", ""));
      assert.equal(writesOf(node).id, 1);
      assert.equal(writesOf(node).className, 1);
      assert.equal(node.id, "");
      assert.equal(node.className, "");
    });
  });

  describe("toggleHidden", () => {

    it("is idempotent in both directions", () => {
      const node = harness(h("div"));
      toggleHidden(dom(node), true);
      toggleHidden(dom(node), true);
      assert.deepEqual(node.attrs, { hidden: "" });
      toggleHidden(dom(node), false);
      toggleHidden(dom(node), false);
      assert.deepEqual(node.attrs, {});
    });
  });
});
