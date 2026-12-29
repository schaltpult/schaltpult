// S01-F13: the shared placement/drop helpers used by overviewGroups.

import assert from "node:assert/strict";
import { Element } from "./support/fakeDom.js";
import { dropMissing, placeInOrder } from "../src/webview/reconcile.js";

const page: { activeElement: Element | null } = { activeElement: null };

function item(id: string): Element {
  const el = new Element("div");
  el.dataset.id = id;
  return el;
}

describe("reconcile placement helpers", () => {
  const before = Object.getOwnPropertyDescriptor(globalThis, "document");
  beforeEach(() => {
    page.activeElement = null;
    Object.defineProperty(globalThis, "document", { value: page, configurable: true });
  });
  afterEach(() => {
    if (before === undefined) delete (globalThis as { document?: unknown }).document;
    else Object.defineProperty(globalThis, "document", before);
  });

  it("placeInOrder moves only elements that are out of place", () => {
    const container = new Element("div");
    const [a, b, c] = [item("a"), item("b"), item("c")];
    container.append(a, b, c);
    const moved: string[] = [];
    const insertBefore = container.insertBefore.bind(container);
    container.insertBefore = (child: Element, ref: Element | null) => {
      moved.push(child.dataset.id ?? "?");
      return insertBefore(child, ref);
    };
    placeInOrder(container as unknown as HTMLElement, [a as unknown as HTMLElement, b as unknown as HTMLElement, c as unknown as HTMLElement]);
    assert.deepEqual(moved, [], "already ordered");
    placeInOrder(container as unknown as HTMLElement, [c as unknown as HTMLElement, a as unknown as HTMLElement, b as unknown as HTMLElement]);
    assert.deepEqual(container.children.map((el) => el.dataset.id), ["c", "a", "b"]);
  });

  it("placeInOrder never moves the focused element, moving the others around it", () => {
    const container = new Element("div");
    const [a, b, c, d] = [item("a"), item("b"), item("c"), item("d")];
    container.append(a, b, c, d);
    page.activeElement = c;
    const moved: string[] = [];
    const insertBefore = container.insertBefore.bind(container);
    container.insertBefore = (child: Element, ref: Element | null) => {
      moved.push(child.dataset.id ?? "?");
      return insertBefore(child, ref);
    };
    placeInOrder(container as unknown as HTMLElement, [c, b, a, d] as unknown as HTMLElement[]);
    assert.deepEqual(container.children.map((el) => el.dataset.id), ["c", "b", "a", "d"]);
    assert.ok(!moved.includes("c"), "focused node stayed put");
  });

  it("dropMissing removes only keys not wanted, in entry order", () => {
    const entries = new Map<string, Element>([["a", item("a")], ["b", item("b")], ["c", item("c")]]);
    const removed: string[] = [];
    dropMissing(entries, new Set(["b"]), (els) => { removed.push(els.dataset.id ?? "?"); });
    assert.deepEqual(removed, ["a", "c"]);
    assert.deepEqual([...entries.keys()], ["b"]);
  });
});
