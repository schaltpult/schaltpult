// Leaf DOM helpers shared by the timeline and the components that own rows in it.
// DOM-only: no host imports, no renderer state.

import { cssEscape } from "./cssEscape.js";

/** The row carrying this item id under `root`. */
export function rowOf(root: HTMLElement, id: string): HTMLElement | null {
  return root.querySelector<HTMLElement>(`[data-id="${cssEscape(id)}"]`) ?? null;
}

/** The direct child of `root` holding `node`. */
export function topLevelRow(root: HTMLElement, node: HTMLElement): HTMLElement | undefined {
  let cur: HTMLElement | undefined = node;
  while (cur !== undefined && cur.parentElement !== root) {
    cur = cur.parentElement as HTMLElement | undefined;
  }
  return cur;
}

/** Whether the node carries a non-empty row id. */
export function hasRowId(node: HTMLElement): boolean {
  return node.dataset.id !== undefined && node.dataset.id !== "";
}

/** The node's row id, or "" when it has none. */
export function rowIdOf(node: HTMLElement): string {
  return node.dataset.id ?? "";
}

/** Whether `node` is a row the question timeline anchors against. */
export function isRowAnchor(node: HTMLElement, receiptClass: string): boolean {
  return hasRowId(node)
    || node.classList.contains("tool-run")
    // A question of a turn stays above the line that closes the turn.
    || node.classList.contains(receiptClass);
}
