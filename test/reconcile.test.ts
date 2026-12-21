// 6C: reconcileKeyed contract tests — identity, order, placement mode,
// removal timing, and the one stale-key hook call. The three production sites
// run through the differential suite (test/reconcileDifferential.test.ts).

import assert from "node:assert/strict";
import { Element } from "./support/fakeDom.js";
import { reconcileKeyed, type ReconcileOptions } from "../src/webview/reconcile.js";

type Item = { id: string };
type Els = { item: Element };

type Mode = "insert-new-after-previous" | "reposition-every-row";
type Removal = "before-pass" | "after-pass";

function harness(
  initial: readonly string[],
  placement: Mode,
  removeStale: Removal,
): { container: Element; entries: Map<string, Els>; events: string[]; options: ReconcileOptions<Els, Item> } {
  const container = new Element("div");
  const entries = new Map<string, Els>();
  for (const id of initial) {
    const item = new Element("div");
    item.dataset.id = id;
    container.appendChild(item);
    entries.set(id, { item });
  }
  const events: string[] = [];
  const keyOf = (els: Els): string => els.item.dataset.id ?? "?";
  const options: ReconcileOptions<Els, Item> = {
    container: container as unknown as HTMLElement,
    items: [],
    key: (item) => item.id,
    entries,
    build: (item) => {
      events.push(`build:${item.id}`);
      const el = new Element("div");
      el.dataset.id = item.id;
      return { item: el };
    },
    patch: (els, item, isNew) => { events.push(`patch:${item.id}:${isNew ? "new" : "old"}`); },
    placement,
    placeFirst: (els) => {
      events.push(`first:${keyOf(els)}`);
      container.appendChild(els.item);
    },
    placeAfter: (els, previous) => {
      events.push(`after:${keyOf(els)}:${keyOf(previous)}`);
      previous.item.after(els.item);
    },
    removeStale,
    onRemove: (stale) => {
      events.push(`remove:${stale.join(",")}`);
      for (const id of stale) {
        entries.get(id)?.item.remove();
        entries.delete(id);
      }
    },
  };
  return { container, entries, events, options };
}

const items = (...ids: string[]): Item[] => ids.map((id) => ({ id }));
const domOrder = (container: Element): string[] => container.children.map((el) => el.dataset.id ?? "?");

describe("reconcileKeyed", () => {
  it("keeps element identity and item order when every key exists", () => {
    const h = harness(["a", "b", "c"], "insert-new-after-previous", "after-pass");
    const before = [...h.entries.values()].map((els) => els.item);
    h.options.items = items("c", "b", "a");
    reconcileKeyed(h.options);

    assert.deepEqual(domOrder(h.container), ["a", "b", "c"], "existing rows never reposition");
    for (const id of ["a", "b", "c"]) assert.ok(before.includes(h.entries.get(id)!.item), `${id} identity kept`);
    assert.deepEqual(h.events, ["patch:c:old", "patch:b:old", "patch:a:old", "remove:"], "patch in item order, hook once");
  });

  it("builds a missing key once and inserts it after the previous item", () => {
    const h = harness(["a"], "insert-new-after-previous", "after-pass");
    h.options.items = items("a", "c");
    reconcileKeyed(h.options);

    assert.deepEqual(domOrder(h.container), ["a", "c"]);
    assert.deepEqual(h.events, ["patch:a:old", "build:c", "after:c:a", "patch:c:new", "remove:"]);
  });

  it("places the first new item through placeFirst with the caller container", () => {
    const h = harness([], "insert-new-after-previous", "after-pass");
    h.options.items = items("a");
    let seenContainer: unknown;
    const placeFirst = h.options.placeFirst;
    h.options.placeFirst = (els, container) => { seenContainer = container; placeFirst(els, container); };
    reconcileKeyed(h.options);

    assert.equal(seenContainer, h.container);
    assert.deepEqual(h.events, ["build:a", "first:a", "patch:a:new", "remove:"]);
  });

  it("reposition-every-row places first and then every following row", () => {
    const h = harness(["a", "b", "c"], "reposition-every-row", "after-pass");
    h.options.items = items("b", "a", "c");
    reconcileKeyed(h.options);

    assert.deepEqual(domOrder(h.container), ["b", "a", "c"]);
    assert.deepEqual(h.events, [
      "patch:b:old", "first:b",
      "patch:a:old", "after:a:b",
      "patch:c:old", "after:c:a",
      "remove:",
    ]);
  });

  it("removes stale keys before the pass, once, in entry order", () => {
    const h = harness(["a", "b", "c"], "insert-new-after-previous", "before-pass");
    h.options.items = items("b");
    reconcileKeyed(h.options);

    assert.deepEqual(h.events, ["remove:a,c", "patch:b:old"]);
    assert.deepEqual([...h.entries.keys()], ["b"]);
    assert.deepEqual(domOrder(h.container), ["b"]);
  });

  it("removes stale keys after the pass, once, in entry order", () => {
    const h = harness(["a", "b", "c"], "insert-new-after-previous", "after-pass");
    h.options.items = items("b");
    reconcileKeyed(h.options);

    assert.deepEqual(h.events, ["patch:b:old", "remove:a,c"], "pass completes before removals");
  });

  it("builds before patching and positions after patching in reposition mode", () => {
    const h = harness([], "reposition-every-row", "after-pass");
    h.options.items = items("x");
    reconcileKeyed(h.options);

    assert.deepEqual(h.events, ["build:x", "patch:x:new", "first:x", "remove:"]);
  });

  it("reports an empty stale list once when the item list is empty", () => {
    const h = harness(["a", "b"], "insert-new-after-previous", "before-pass");
    h.options.items = [];
    reconcileKeyed(h.options);

    assert.deepEqual(h.events, ["remove:a,b"]);
    assert.equal(h.entries.size, 0);
    assert.equal(h.container.children.length, 0);
  });

  it("does nothing when both entries and items are empty", () => {
    const h = harness([], "reposition-every-row", "after-pass");
    reconcileKeyed(h.options);
    assert.deepEqual(h.events, ["remove:"]);
  });
});
