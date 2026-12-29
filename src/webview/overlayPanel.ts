// Shared overlay-panel lifecycle: lazy root, optional covered-surface inert,
// Escape close and focus restoration. Leaf module: no vscode, no node imports.

import { isImeComposing } from "./ime.js";

export type OverlayPanelOptions<TRefs> = {
  container: HTMLElement;
  /** The covered surface is inert while open; absent leaves it active. */
  inert?: HTMLElement;
  /** Builds the mounted root and its element refs. */
  build(close: () => void): { root: HTMLElement; refs: TRefs };
  /** Runs after the root is mounted and made inert. */
  onOpen?(refs: TRefs): void;
  /** Runs after the root is removed, with the refs of the removed panel. */
  onUnmount?(refs: TRefs): void;
  /** Where focus returns on close (dispose leaves focus alone). */
  restoreFocus(): void;
  /** Escape is ignored while an IME is composing. */
  ignoreImeOnEscape?: boolean;
};

export type OverlayPanel<TRefs> = {
  open(): void;
  close(): void;
  isOpen(): boolean;
  readonly element: HTMLElement | undefined;
  readonly refs: TRefs | undefined;
  dispose(): void;
};

export function createOverlayPanel<TRefs>(opts: OverlayPanelOptions<TRefs>): OverlayPanel<TRefs> {
  let root: HTMLElement | undefined;
  let refs: TRefs | undefined;

  function onKeydown(event: KeyboardEvent): void {
    if (event.key !== "Escape") return;
    if (opts.ignoreImeOnEscape === true && isImeComposing(event)) return;
    event.preventDefault();
    event.stopPropagation();
    close();
  }

  function unmount(): void {
    if (root === undefined) return;
    const current = refs;
    root.remove();
    root = undefined;
    refs = undefined;
    opts.inert?.removeAttribute("inert");
    if (current !== undefined) opts.onUnmount?.(current);
  }

  function close(): void {
    if (root === undefined) return;
    unmount();
    opts.restoreFocus();
  }

  function open(): void {
    if (root !== undefined) return;
    const built = opts.build(close);
    root = built.root;
    refs = built.refs;
    opts.container.append(root);
    opts.inert?.setAttribute("inert", "");
    root.addEventListener("keydown", onKeydown);
    opts.onOpen?.(built.refs);
  }

  return {
    open,
    close,
    isOpen: () => root !== undefined,
    get element() { return root; },
    get refs() { return refs; },
    dispose: unmount,
  };
}
