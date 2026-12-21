// Extracted from ./reconcile.test.ts by scripts/extract-r-tests.mjs — R-bucket tests only.
// Review, then: node scripts/test-tiers.mjs archive --bucket R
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

  it("insert-new-after-previous leaves existing rows where they are on reorder", () => {
    const h = harness(["a", "b", "c"], "insert-new-after-previous", "after-pass");
    h.options.items = items("b", "a", "c");
    reconcileKeyed(h.options);

    assert.deepEqual(domOrder(h.container), ["a", "b", "c"]);
    assert.deepEqual(h.events, ["patch:b:old", "patch:a:old", "patch:c:old", "remove:"]);
  });

  it("builds and positions before patching a new row in insert mode", () => {
    const h = harness([], "insert-new-after-previous", "after-pass");
    h.options.items = items("x");
    reconcileKeyed(h.options);

    assert.deepEqual(h.events, ["build:x", "first:x", "patch:x:new", "remove:"]);
  });
});
