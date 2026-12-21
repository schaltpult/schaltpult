// One focusable-element query for both the shell's drawer focus trap and the
// webapp's focus-return paths: a diverging list would make them disagree.

export function focusableIn(container: ParentNode): HTMLElement[] {
  return Array.from(container.querySelectorAll<HTMLElement>(
    'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
  )).filter(node =>
    !node.hidden
    && node.closest?.("[hidden]") === null
    && (typeof node.getClientRects !== "function" || node.getClientRects().length > 0));
}
