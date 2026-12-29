// Pure focus-survivor rules for the overview's roving focus chain.

/** Next surviving item in `before` order: items after `removed`, then those
 * before it reversed; only items still present in `after`. */
export function survivorInOrder<T>(
  before: readonly T[],
  after: readonly T[],
  removed: T,
  preferred?: (item: T) => boolean,
): T | undefined {
  const at = before.indexOf(removed);
  if (at < 0) return undefined;
  const remaining = [...before.slice(at + 1), ...before.slice(0, at).reverse()]
    .filter(item => after.includes(item));
  const first = preferred === undefined ? undefined : remaining.find(preferred);
  return first ?? remaining[0];
}

/** Survivor at the removed item's old chain index: the element now at that
 * index, else the one before it, else the first. */
export function survivorAtIndex<T>(
  before: readonly T[],
  after: readonly T[],
  removed: T,
): T | undefined {
  const at = before.indexOf(removed);
  return after[at] ?? after.slice(0, Math.max(at, 0)).at(-1) ?? after[0];
}
