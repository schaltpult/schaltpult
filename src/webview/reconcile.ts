// Shared keyed reconcile for the renderer's three list surfaces (agents rows,
// overview cards, overview child rows). Leaf module: no vscode/node imports.
//
// The helper owns only the traversal contract:
// - keys present in `entries` are patched in item order and keep their nodes;
// - missing keys are built once, stored, and placed by the caller's exact
//   placement operations;
// - stale keys are reported once, before or after the pass, and the caller
//   removes their DOM and map entries (each site already owns that logic).
// Every DOM write stays in the caller's callbacks so each site keeps its own
// ordering, build/patch asymmetry, and focus bookkeeping.

export type ReconcilePlacement = "insert-new-after-previous" | "reposition-every-row";
export type ReconcileRemoval = "before-pass" | "after-pass";

export interface ReconcileOptions<Els, Item> {
  /** Container receiving new elements; handed to `placeFirst`. */
  container: HTMLElement;
  /** Desired order for this pass. */
  items: readonly Item[];
  /** Stable key; call twice per item at most (same value expected). */
  key(item: Item): string;
  /** Caller-owned element map, updated in place. */
  entries: Map<string, Els>;
  /** Constructs the element wrappers for a new key; must not insert them. */
  build(item: Item): Els;
  /** Runs for new and existing entries in item order. */
  patch(els: Els, item: Item, isNew: boolean): void;
  placement: ReconcilePlacement;
  /** Exact first-in-order placement (insert/append) owned by the caller. */
  placeFirst(els: Els, container: HTMLElement): void;
  /** Exact placement after the previous item's element. */
  placeAfter(els: Els, previous: Els): void;
  removeStale: ReconcileRemoval;
  /**
   * Called exactly once per pass, at the configured removal point, with all
   * keys in `entries` that `items` no longer carries, in entry order. Entries
   * are still mapped when this runs; the callback removes their DOM and
   * deletes them from `entries` itself.
   */
  onRemove(stale: readonly string[]): void;
}

export function reconcileKeyed<Els, Item>(options: ReconcileOptions<Els, Item>): void {
  const {
    container, items, key, entries, build, patch, placement, placeFirst, placeAfter, removeStale, onRemove,
  } = options;

  if (removeStale === "before-pass") {
    const wanted = new Set<string>();
    for (const item of items) wanted.add(key(item));
    const stale: string[] = [];
    for (const existing of entries.keys()) if (!wanted.has(existing)) stale.push(existing);
    onRemove(stale);
  }

  const seen = new Set<string>();
  let previous: Els | null = null;
  for (const item of items) {
    const k = key(item);
    seen.add(k);
    let els = entries.get(k);
    const isNew = els === undefined;
    if (els === undefined) {
      els = build(item);
      entries.set(k, els);
      if (placement === "insert-new-after-previous") {
        if (previous === null) placeFirst(els, container);
        else placeAfter(els, previous);
      }
    }
    patch(els, item, isNew);
    if (placement === "reposition-every-row") {
      if (previous === null) placeFirst(els, container);
      else placeAfter(els, previous);
    }
    previous = els;
  }

  if (removeStale === "after-pass") {
    const stale: string[] = [];
    for (const existing of entries.keys()) if (!seen.has(existing)) stale.push(existing);
    onRemove(stale);
  }
}
