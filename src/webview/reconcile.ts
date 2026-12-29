// Shared keyed reconcile for the renderer's three list surfaces (agents rows,
// overview cards, overview child rows). Leaf module: no vscode/node imports.
//
// - Keys present in `entries` are patched in item order and keep their nodes.
// - Missing keys are built once and stored.
// - Only elements out of place are moved, and never the one with the focus: a
//   moved element loses the focus and a click that is under way.
// - Stale keys are reported once, before or after the pass, and the caller
//   removes their DOM and map entries (each site already owns that logic).
// - Afterwards `entries` is in item order too; keyboard walks read it.

type ReconcileRemoval = "before-pass" | "after-pass";

export interface ReconcileOptions<Els, Item> {
  /** Container of the elements. */
  container: HTMLElement;
  /** Desired order for this pass. */
  items: readonly Item[];
  /** Stable key; call twice per item at most (same value expected). */
  key(item: Item): string;
  /** Caller-owned element map, updated in place. */
  entries: Map<string, Els>;
  /** The element of an entry that stands in the container. */
  element(els: Els): HTMLElement;
  /** Constructs the element wrappers for a new key; must not insert them. */
  build(item: Item): Els;
  /** Runs for new and existing entries in item order, once they are in place. */
  patch(els: Els, item: Item, isNew: boolean): void;
  removeStale: ReconcileRemoval;
  /**
   * Called exactly once per pass, at the configured removal point, with all
   * keys in `entries` that `items` no longer carries, in entry order. Entries
   * are still mapped when this runs; the callback removes their DOM and
   * deletes them from `entries` itself.
   */
  onRemove(stale: readonly string[]): void;
}

/** Drops every entry whose key is not in `wanted`, calling `remove` first. */
export function dropMissing<Els>(
  entries: Map<string, Els>,
  wanted: ReadonlySet<string>,
  remove: (els: Els) => void,
): void {
  for (const [key, els] of [...entries]) {
    if (wanted.has(key)) continue;
    remove(els);
    entries.delete(key);
  }
}

/** One placement step: puts `el` before `cursor`, never moving the focused node. */
function placeAt(
  container: HTMLElement,
  el: HTMLElement,
  cursor: Element | null,
  leaving: ReadonlySet<Element> | undefined,
  force: boolean,
): Element | null {
  while (cursor !== null && leaving?.has(cursor) === true) cursor = cursor.nextElementSibling;
  if (el === cursor) return el.nextElementSibling;
  if (force || !el.contains(document.activeElement)) {
    container.insertBefore(el, cursor);
    return cursor;
  }
  // The others go behind the element with the focus instead.
  const behind = el.nextElementSibling;
  let other = cursor;
  while (other !== null && other !== el) {
    const next: Element | null = other.nextElementSibling;
    container.insertBefore(other, behind);
    other = next;
  }
  return el.nextElementSibling;
}

/** Puts `nodes` into `container` in order; the focused node stays in place. */
export function placeInOrder(container: HTMLElement, nodes: readonly HTMLElement[]): void {
  let cursor: Element | null = container.children[0] ?? null;
  for (const el of nodes) cursor = placeAt(container, el, cursor, undefined, false);
}

export function reconcileKeyed<Els, Item>(options: ReconcileOptions<Els, Item>): void {
  const { container, items, key, entries, element, build, patch, removeStale, onRemove } = options;

  const wanted = new Set(items.map(key));
  const stale = [...entries.keys()].filter(existing => !wanted.has(existing));
  if (removeStale === "before-pass") onRemove(stale);
  const leaving = new Set<Element>(removeStale === "before-pass" ? [] : stale.map(gone => element(entries.get(gone)!)));

  /** The first element behind those already in place. */
  let cursor: Element | null = container.children[0] ?? null;
  for (const item of items) {
    const k = key(item);
    let els = entries.get(k);
    const isNew = els === undefined;
    if (els === undefined) {
      els = build(item);
      entries.set(k, els);
    }
    cursor = placeAt(container, element(els), cursor, leaving, isNew);
    patch(els, item, isNew);
  }

  if (removeStale === "after-pass") onRemove(stale);

  for (const k of wanted) {
    const els = entries.get(k);
    if (els === undefined) continue;
    entries.delete(k);
    entries.set(k, els);
  }
}
