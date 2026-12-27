// 6C: reconcileKeyed contract tests — identity, order, placement mode,
// removal timing, and the one stale-key hook call. The three production sites
// run through the differential suite (test/reconcileDifferential.test.ts).

import assert from "node:assert/strict";
import { Element } from "./support/fakeDom.js";
import { reconcileKeyed, type ReconcileOptions } from "../src/webview/reconcile.js";

type Item = { id: string };
type Els = { item: Element };

type Removal = "before-pass" | "after-pass";

const page: { activeElement: Element | null } = { activeElement: null };

function harness(
  initial: readonly string[],
  removeStale: Removal = "after-pass",
): { container: Element; entries: Map<string, Els>; events: string[]; moved: string[]; run(...ids: string[]): void } {
  const container = new Element("div");
  const entries = new Map<string, Els>();
  for (const id of initial) {
    const item = new Element("div");
    item.dataset.id = id;
    container.appendChild(item);
    entries.set(id, { item });
  }
  const events: string[] = [];
  const moved: string[] = [];
  const insertBefore = container.insertBefore.bind(container);
  container.insertBefore = (child: Element, ref: Element | null) => {
    moved.push(child.dataset.id ?? "?");
    return insertBefore(child, ref);
  };
  const options: Omit<ReconcileOptions<Els, Item>, "items"> = {
    container: container as unknown as HTMLElement,
    key: (item) => item.id,
    entries,
    element: (els) => els.item as unknown as HTMLElement,
    build: (item) => {
      events.push(`build:${item.id}`);
      const el = new Element("div");
      el.dataset.id = item.id;
      return { item: el };
    },
    patch: (_els, item, isNew) => { events.push(`patch:${item.id}:${isNew ? "new" : "old"}`); },
    removeStale,
    onRemove: (stale) => {
      events.push(`remove:${stale.join(",")}`);
      for (const id of stale) {
        entries.get(id)?.item.remove();
        entries.delete(id);
      }
    },
  };
  return { container, entries, events, moved, run: (...ids) => reconcileKeyed({ ...options, items: ids.map(id => ({ id })) }) };
}

const domOrder = (container: Element): string[] => container.children.map((el) => el.dataset.id ?? "?");

describe("reconcileKeyed", () => {
  const before = Object.getOwnPropertyDescriptor(globalThis, "document");
  beforeEach(() => {
    page.activeElement = null;
    Object.defineProperty(globalThis, "document", { value: page, configurable: true });
  });
  afterEach(() => {
    if (before === undefined) delete (globalThis as { document?: unknown }).document;
    else Object.defineProperty(globalThis, "document", before);
  });

  it("moves nothing when every element is in place", () => {
    const h = harness(["a", "b", "c"]);
    h.run("a", "b", "c");
    assert.deepEqual(h.moved, []);
    assert.deepEqual(h.events, ["patch:a:old", "patch:b:old", "patch:c:old", "remove:"], "patch in item order, hook once");
  });

  it("puts kept elements into the item order, and the map with them", () => {
    const h = harness(["a", "b", "c"]);
    const kept = h.entries.get("c")!.item;
    h.run("c", "a", "b");
    assert.deepEqual(domOrder(h.container), ["c", "a", "b"]);
    assert.deepEqual(h.moved, ["c"], "only the one out of place moves");
    assert.equal(h.container.children[0], kept, "identity kept");
    assert.deepEqual([...h.entries.keys()], ["c", "a", "b"]);
  });

  it("moves the others around the element with the focus", () => {
    const h = harness(["a", "b", "c", "d"]);
    page.activeElement = h.entries.get("c")!.item;
    h.run("c", "b", "a", "d");
    assert.deepEqual(domOrder(h.container), ["c", "b", "a", "d"]);
    assert.ok(!h.moved.includes("c"));
  });

  it("builds a missing key once and puts it into its place", () => {
    const h = harness(["a", "b"]);
    h.run("n", "a", "m", "b");
    assert.deepEqual(domOrder(h.container), ["n", "a", "m", "b"]);
    assert.deepEqual(h.moved, ["n", "m"]);
    assert.deepEqual(h.events, ["build:n", "patch:n:new", "patch:a:old", "build:m", "patch:m:new", "patch:b:old", "remove:"]);
  });

  it("removes stale keys before the pass, once, in entry order", () => {
    const h = harness(["a", "b", "c"], "before-pass");
    h.run("b");
    assert.deepEqual(h.events, ["remove:a,c", "patch:b:old"]);
    assert.deepEqual(domOrder(h.container), ["b"]);
  });

  it("removes stale keys after the pass, and moves nothing for them", () => {
    const h = harness(["a", "b", "c"]);
    h.run("b", "c");
    assert.deepEqual(h.events, ["patch:b:old", "patch:c:old", "remove:a"], "pass completes before removals");
    assert.deepEqual(h.moved, []);
  });

  it("reports an empty item list once", () => {
    const h = harness(["a", "b"], "before-pass");
    h.run();
    assert.deepEqual(h.events, ["remove:a,b"]);
    assert.equal(h.entries.size, 0);
    assert.equal(h.container.children.length, 0);
  });
});
