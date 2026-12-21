// Shared keyboard navigation and popup ARIA state. Leaf module: no vscode,
// no node imports.

export type NavigationKey = "ArrowDown" | "ArrowUp" | "Home" | "End";

const NAVIGATION_KEYS: ReadonlySet<string> = new Set<NavigationKey>([
  "ArrowDown", "ArrowUp", "Home", "End",
]);

export function isNavigationKey(key: string): key is NavigationKey {
  return NAVIGATION_KEYS.has(key);
}

export interface StepIndexOptions {
  /** Wrap past the ends; false clamps to the first/last index. */
  wrap: boolean;
}

/**
 * Next roving index for a navigation key, or undefined for a non-navigation
 * key or an empty list.
 * - wrap: ArrowUp/ArrowDown wrap; a negative current starts at 0/last.
 * - clamp: ArrowUp/ArrowDown stop at the ends; a negative current lands on
 *   the first index.
 * Home/End always target the first/last index.
 */
export function stepIndex(
  key: string,
  current: number,
  length: number,
  opts: StepIndexOptions,
): number | undefined {
  if (length <= 0 || !isNavigationKey(key)) return undefined;
  if (key === "Home") return 0;
  if (key === "End") return length - 1;
  if (key === "ArrowDown") {
    if (current < 0) return 0;
    return opts.wrap ? (current + 1) % length : Math.min(current + 1, length - 1);
  }
  if (current < 0) return opts.wrap ? length - 1 : 0;
  return opts.wrap ? (current - 1 + length) % length : Math.max(current - 1, 0);
}

export interface PopupStateOptions {
  input: HTMLElement;
  /** When supplied, setOpen also toggles the list's `hidden` attribute. */
  list?: HTMLElement;
  /** Closed aria-expanded: write "false" (default) or remove the attribute. */
  closed?: "false" | "remove";
}

export interface PopupState {
  setOpen(open: boolean): void;
  /** undefined removes aria-activedescendant. */
  setActive(id: string | undefined): void;
}

export function createPopupState(opts: PopupStateOptions): PopupState {
  const { input, list, closed = "false" } = opts;
  return {
    setOpen(open: boolean): void {
      if (open) input.setAttribute("aria-expanded", "true");
      else if (closed === "remove") input.removeAttribute("aria-expanded");
      else input.setAttribute("aria-expanded", "false");
      if (!open) input.removeAttribute("aria-activedescendant");
      if (list !== undefined) {
        if (open) list.removeAttribute("hidden");
        else list.setAttribute("hidden", "");
      }
    },
    setActive(id: string | undefined): void {
      if (id === undefined) input.removeAttribute("aria-activedescendant");
      else input.setAttribute("aria-activedescendant", id);
    },
  };
}
