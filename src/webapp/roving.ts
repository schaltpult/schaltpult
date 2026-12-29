// Shared roving navigation for radiogroups and result lists: arrow keys move
// with wrap, Home/End jump, and the caller keeps any selection rules.

export type RovingAxis = "both" | "vertical";

/** The next index for an arrow/Home/End key; undefined for any other key. */
export function rovingNext(key: string, index: number, count: number, axis: RovingAxis = "both"): number | undefined {
  if (count <= 0) return undefined;
  if (key === "Home") return 0;
  if (key === "End") return count - 1;
  if (key === "ArrowDown" || (axis === "both" && key === "ArrowRight")) return (index + 1) % count;
  if (key === "ArrowUp" || (axis === "both" && key === "ArrowLeft")) return (index - 1 + count) % count;
  return undefined;
}

/** One keydown over a roving group: preventDefault, move focus, then activate. */
export function rovingGroup(event: KeyboardEvent, args: {
  readonly items: readonly HTMLElement[];
  readonly index?: number;
  readonly axis?: RovingAxis;
  activate?(index: number, item: HTMLElement | undefined): void;
}): boolean {
  const index = args.index ?? args.items.indexOf(event.currentTarget as HTMLElement);
  const next = rovingNext(event.key, index, args.items.length, args.axis);
  if (next === undefined) return false;
  event.preventDefault();
  const target = args.items[next];
  target?.focus();
  args.activate?.(next, target);
  return true;
}

/** Mirror the active item into aria-checked (optional) and the single tab stop. */
export function syncRoving(
  elements: readonly HTMLElement[],
  activeIndex: number,
  options: { readonly checked?: boolean } = {},
): void {
  for (const [index, element] of elements.entries()) {
    const active = index === activeIndex;
    if (options.checked === true) element.setAttribute("aria-checked", active ? "true" : "false");
    element.tabIndex = active ? 0 : -1;
  }
}
