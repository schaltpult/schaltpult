// Shared "View" menu popup: toggle open/close, outside-click dismissal,
// arrow-key roving focus, Enter/Space activation, Escape close + focus return.
// Used by the browser shell's chat head and by the banner's own menu button
// (VS Code chat header and the restricted child strip). Leaf module: no
// vscode, no node imports.

import { createMenuController, restoreMenuFocus } from "./menuController.js";

type ViewMenuOptions = {
  toggle: HTMLElement;
  menu: HTMLElement;
  /** The menu's inner container; its buttons are the roving focus chain. */
  body: HTMLElement;
  onOpenChange?(open: boolean): void;
  /** Called before the first item takes focus (refresh radio states). */
  onOpen?(): void;
  /** Where Escape / closing returns focus; the toggle unless a host swaps it. */
  restoreFocusTo?(): HTMLElement | undefined;
  canFocus?(): boolean;
  outsideClickHost?: EventTarget;
};

export type ViewMenu = {
  open(): void;
  close(restoreFocus?: boolean): void;
  isOpen(): boolean;
  dispose(): void;
};

function itemsOf(body: HTMLElement): HTMLElement[] {
  return Array.from(body.querySelectorAll<HTMLElement>("button"))
    .filter((button) => (button as HTMLButtonElement).disabled !== true);
}

export function createViewMenu(opts: ViewMenuOptions): ViewMenu {
  const { toggle, menu, body, onOpenChange, onOpen, canFocus } = opts;
  let disposed = false;

  const tracksExpanded = (): boolean =>
    toggle.hasAttribute("aria-haspopup") || toggle.hasAttribute("aria-controls") || toggle.hasAttribute("aria-expanded");

  function documentHost(): EventTarget | undefined {
    if (opts.outsideClickHost !== undefined) return opts.outsideClickHost;
    if (typeof document === "undefined") return undefined;
    return typeof document.addEventListener === "function" ? document : undefined;
  }

  function open(): void {
    if (disposed || !menu.hidden) return;
    if ((toggle as HTMLElement & { hidden?: boolean }).hidden === true) return;
    menu.hidden = false;
    if (tracksExpanded()) toggle.setAttribute("aria-expanded", "true");
    onOpen?.();
    onOpenChange?.(true);
    controller.attachOutside();
    itemsOf(body)[0]?.focus();
  }

  function close(restoreFocus = true): void {
    if (menu.hidden) return;
    menu.hidden = true;
    if (tracksExpanded()) toggle.setAttribute("aria-expanded", "false");
    controller.detachOutside();
    onOpenChange?.(false);
    restoreMenuFocus(restoreFocus, () => opts.restoreFocusTo?.() ?? toggle, canFocus);
  }

  const controller = createMenuController({
    menu,
    items: () => itemsOf(body),
    close,
    horizontal: true,
    focusOutTargets: [toggle, menu],
    outside: {
      host: documentHost,
      event: "pointerdown",
      capture: true,
      inside: (target) => menu.contains(target) || toggle.contains(target),
      restoreFocus: false,
    },
  });

  const onToggleClick = (): void => {
    if (menu.hidden) open();
    else close();
  };

  const onToggleKeydown = (event: Event): void => {
    const key = (event as Event & { key?: string }).key;
    if (key === "Escape" && !menu.hidden) {
      event.preventDefault();
      event.stopPropagation();
      close(true);
      return;
    }
    if (key !== "Enter" && key !== " ") return;
    event.preventDefault();
    onToggleClick();
  };

  // While open, the toggle's own press must not move focus out of the menu:
  // the focusout would close it and the click would reopen it instead.
  const onToggleMousedown = (event: Event): void => {
    if (menu.hidden) return;
    event.preventDefault();
  };

  // An action item (not a mode choice) is done with the menu once it ran.
  const onBodyClick = (event: Event): void => {
    const item = (event.target as HTMLElement | null)?.closest?.("button") as HTMLElement | null | undefined;
    if (item?.dataset.menuAction === "true") close(true);
    // This action moved the focus to what it opened.
    if (item?.dataset.menuAction === "leave") close(false);
  };

  body.addEventListener("click", onBodyClick);
  toggle.addEventListener("click", onToggleClick);
  toggle.addEventListener("keydown", onToggleKeydown);
  toggle.addEventListener("mousedown", onToggleMousedown);

  return {
    open,
    close,
    isOpen: () => !menu.hidden,
    dispose(): void {
      if (disposed) return;
      disposed = true;
      controller.dispose();
      body.removeEventListener("click", onBodyClick);
      toggle.removeEventListener("click", onToggleClick);
      toggle.removeEventListener("keydown", onToggleKeydown);
      toggle.removeEventListener("mousedown", onToggleMousedown);
      if (!menu.hidden) {
        menu.hidden = true;
        if (tracksExpanded()) toggle.setAttribute("aria-expanded", "false");
        onOpenChange?.(false);
      }
    },
  };
}
