// Shared DOM helpers: the typed element factories and the write-only-on-change
// setters. Elements come from the shared fake DOM; `document` is installed for
// the duration of each test because the factories read the ambient global.

import assert from "node:assert/strict";
import { activeElement, h, offsetHeight, setText, setTitle, toggleHidden } from "../src/webview/dom.js";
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

  describe("setText", () => {

    it("performs no write when the text is unchanged", () => {
      const node = harness(h("span"));
      setText(dom(node), "hello");
      setText(dom(node), "hello");
      assert.equal(writesOf(node).textContent, 1);
    });
  });

  describe("setTitle", () => {

    it("performs no write when the title is unchanged", () => {
      const node = harness(h("span"));
      setTitle(dom(node), "tooltip");
      setTitle(dom(node), "tooltip");
      assert.equal(writesOf(node).title, 1);
    });
  });

  describe("toggleHidden", () => {
    it("adds hidden while empty and removes it when non-empty", () => {
      const node = harness(h("div"));
      toggleHidden(dom(node), true);
      assert.equal(node.hasAttribute("hidden"), true);
      toggleHidden(dom(node), false);
      assert.equal(node.hasAttribute("hidden"), false);
    });
  });

  describe("offsetHeight", () => {

    it("is 0 when the element reports none", () => {
      const bare = {} as unknown as HTMLElement;
      assert.equal(offsetHeight(bare), 0);
    });
  });

  describe("activeElement", () => {

    it("is undefined when the document has no activeElement", () => {
      assert.equal(activeElement({} as unknown as Document), undefined);
    });
  });
});
