// Shared DOM helpers: the typed element factories and the write-only-on-change
// setters. Elements come from the shared fake DOM; `document` is installed for
// the duration of each test because the factories read the ambient global.

import assert from "node:assert/strict";
import { activeElement, childElements, el, h, offsetHeight, setText, setTitle, toggleHidden } from "../src/webview/dom.js";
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
    it("creates the tag and applies a class", () => {
      const node = harness(h("button", "primary large"));
      assert.equal(node.tag, "button");
      assert.equal(node.className, "primary large");
      assert.equal(writesOf(node).className, 1);
    });
  });

  describe("el", () => {
    it("applies id and class", () => {
      const node = harness(el("section", "panel", "panel-body"));
      assert.equal(node.id, "panel");
      assert.equal(node.className, "panel-body");
    });
  });

  describe("setText", () => {
    it("writes text when the value changes", () => {
      const node = harness(h("span"));
      setText(dom(node), "hello");
      assert.equal(node.textContent, "hello");
      assert.equal(writesOf(node).textContent, 1);
    });

    it("performs no write when the text is unchanged", () => {
      const node = harness(h("span"));
      setText(dom(node), "hello");
      setText(dom(node), "hello");
      assert.equal(writesOf(node).textContent, 1);
    });
  });

  describe("setTitle", () => {
    it("writes title when the value changes", () => {
      const node = harness(h("span"));
      setTitle(dom(node), "tooltip");
      assert.equal(node.title, "tooltip");
      assert.equal(writesOf(node).title, 1);
    });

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
  describe("childElements", () => {
    it("returns the children as a plain array snapshot in order", () => {
      const parent = harness(h("div"));
      const a = harness(h("span"));
      const b = harness(h("span"));
      parent.append(a, b);
      const list = childElements(dom(parent));
      assert.equal(Array.isArray(list), true);
      assert.deepEqual(list as unknown[], [a, b]);
      parent.append(harness(h("span")));
      assert.equal(list.length, 2, "later children do not change an earlier snapshot");
    });

    it("returns an empty array for an element without children", () => {
      assert.deepEqual(childElements(dom(harness(h("div")))), []);
    });
  });

  describe("offsetHeight", () => {
    it("reads the reported height", () => {
      const node = harness(h("div"));
      node.offsetHeight = 42;
      assert.equal(offsetHeight(dom(node)), 42);
    });

    it("is 0 when the element reports none", () => {
      const bare = {} as unknown as HTMLElement;
      assert.equal(offsetHeight(bare), 0);
    });
  });

  describe("activeElement", () => {
    it("returns the document's focused element when it has one", () => {
      const focused = harness(h("input"));
      const doc = { activeElement: focused } as unknown as Document;
      assert.equal(activeElement(doc) as unknown, focused);
    });

    it("is undefined when the document has no activeElement", () => {
      assert.equal(activeElement({} as unknown as Document), undefined);
    });

    it("reads the ambient document by default", () => {
      assert.equal(activeElement(), undefined);
    });
  });
});
