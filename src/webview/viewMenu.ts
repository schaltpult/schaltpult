// Shared "View" menu popup: toggle open/close, outside-click dismissal,
// arrow-key roving focus, Enter/Space activation, Escape close + focus return.
// Used by the browser shell's chat head and by the banner's own menu button
// (VS Code chat header and the restricted child strip). Leaf module: no
// vscode, no node imports.

import { stepIndex } from "./keyNav.js";

export type ViewMenuDocument = {
  addEventListener?(type: string, listener: (event: Event) => void, capture?: boolean): void;
  removeEventListener?(type: string, listener: (event: Event) => void, capture?: boolean): void;
};

export type ViewMenuOptions = {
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
  outsideClickHost?: ViewMenuDocument;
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
  let outsideAttached = false;

  const tracksExpanded = (): boolean =>
    toggle.hasAttribute("aria-haspopup") || toggle.hasAttribute("aria-controls") || toggle.hasAttribute("aria-expanded");

  function activeElement(): HTMLElement | null {
    if (typeof document === "undefined") return null;
    return (document.activeElement as HTMLElement | null) ?? null;
  }

  function activeInMenu(items: HTMLElement[]): HTMLElement | undefined {
    const active = activeElement();
    if (active === null) return undefined;
    return items.find((item) => item === active || item.contains(active));
  }

  function documentHost(): ViewMenuDocument | undefined {
    if (opts.outsideClickHost !== undefined) return opts.outsideClickHost;
    if (typeof document === "undefined") return undefined;
    const doc = document as unknown as ViewMenuDocument;
    return typeof doc.addEventListener === "function" ? doc : undefined;
  }

  function onOutsidePointer(event: Event): void {
    const target = (event as Event & { target?: Node | null }).target;
    if (target !== undefined && target !== null) {
      if (menu.contains(target) || toggle.contains(target)) return;
    }
    close(false);
  }

  function attachOutside(): void {
    if (outsideAttached) return;
    const host = documentHost();
    if (host?.addEventListener === undefined) return;
    host.addEventListener("pointerdown", onOutsidePointer, true);
    outsideAttached = true;
  }

  function detachOutside(): void {
    if (!outsideAttached) return;
    const host = documentHost();
    host?.removeEventListener?.("pointerdown", onOutsidePointer, true);
    outsideAttached = false;
  }

  function open(): void {
    if (disposed || !menu.hidden) return;
    if ((toggle as HTMLElement & { hidden?: boolean }).hidden === true) return;
    menu.hidden = false;
    if (tracksExpanded()) toggle.setAttribute("aria-expanded", "true");
    onOpen?.();
    onOpenChange?.(true);
    attachOutside();
    itemsOf(body)[0]?.focus();
  }

  function close(restoreFocus = true): void {
    if (menu.hidden) return;
    menu.hidden = true;
    if (tracksExpanded()) toggle.setAttribute("aria-expanded", "false");
    detachOutside();
    onOpenChange?.(false);
    const target = restoreFocus ? (opts.restoreFocusTo?.() ?? toggle) : toggle;
    if (restoreFocus && (canFocus?.() ?? true) && target.isConnected !== false) target.focus();
  }

  const onToggleClick = (): void => {
    if (menu.hidden) open();
    else close();
  };

  const onToggleKeydown = (event: KeyboardEvent): void => {
    if (event.key === "Escape" && !menu.hidden) {
      event.preventDefault();
      event.stopPropagation();
      close(true);
      return;
    }
    if (event.key !== "Enter" && event.key !== " ") return;
    event.preventDefault();
    onToggleClick();
  };

  // While open, the toggle's own press must not move focus out of the menu:
  // the focusout would close it and the click would reopen it instead.
  const onToggleMousedown = (event: Event): void => {
    if (menu.hidden) return;
    event.preventDefault();
  };

  const onMenuKeydown = (event: KeyboardEvent): void => {
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      close(true);
      return;
    }
    const items = itemsOf(body);
    if (items.length === 0) return;
    const active = activeInMenu(items);
    const at = active === undefined ? -1 : items.indexOf(active);
    if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
      event.preventDefault();
      const delta = event.key === "ArrowRight" ? 1 : -1;
      const next = at < 0 ? 0 : (at + delta + items.length) % items.length;
      items[next]?.focus();
      return;
    }
    if (event.key === "Enter" || event.key === " ") {
      const target = active ?? items[0];
      if (target === undefined) return;
      event.preventDefault();
      (target as HTMLElement & { click(): void }).click();
      return;
    }
    const next = stepIndex(event.key, at, items.length, { wrap: true });
    if (next !== undefined) {
      event.preventDefault();
      items[next]?.focus();
    }
  };

  // Focus leaving the menu for another control (Tab/Shift+Tab, clicking
  // another control — the browser supplies the related target) closes it
  // without moving focus back; hiding after focus has moved avoids disturbing
  // the browser's Tab navigation. A null related target (an inert label or
  // padding press, window blur, Safari button presses) is ignored: an outside
  // press is already handled by pointerdown, and Safari would otherwise close
  // before the item's click fires.
  const onFocusOut = (event: Event): void => {
    if (menu.hidden) return;
    const related = (event as Event & { relatedTarget?: Node | null }).relatedTarget ?? null;
    if (related === null) return;
    if (menu.contains(related)) return;
    close(false);
  };

  const keydownListener = (event: { stopPropagation(): void; preventDefault(): void; key?: string }) => {
    const keyboardEvent = event as unknown as KeyboardEvent;
    onMenuKeydown(keyboardEvent);
  };
  const toggleKeydownListener = (event: { stopPropagation(): void; preventDefault(): void; key?: string }) => {
    const keyboardEvent = event as unknown as KeyboardEvent;
    onToggleKeydown(keyboardEvent);
  };
  const focusOutListener = (event: Event) => { onFocusOut(event); };

  // An action item (not a mode choice) is done with the menu once it ran.
  const onBodyClick = (event: Event): void => {
    const item = (event.target as HTMLElement | null)?.closest?.("button") as HTMLElement | null | undefined;
    if (item?.dataset.menuAction === "true") close(true);
    // This action moved the focus to what it opened.
    if (item?.dataset.menuAction === "leave") close(false);
  };

  body.addEventListener("click", onBodyClick);
  toggle.addEventListener("click", onToggleClick);
  toggle.addEventListener("keydown", toggleKeydownListener);
  toggle.addEventListener("focusout", focusOutListener);
  toggle.addEventListener("mousedown", onToggleMousedown);
  menu.addEventListener("keydown", keydownListener);
  menu.addEventListener("focusout", focusOutListener);

  return {
    open,
    close,
    isOpen: () => !menu.hidden,
    dispose(): void {
      if (disposed) return;
      disposed = true;
      detachOutside();
      body.removeEventListener("click", onBodyClick);
      toggle.removeEventListener("click", onToggleClick);
      toggle.removeEventListener("keydown", toggleKeydownListener);
      toggle.removeEventListener("focusout", focusOutListener);
      toggle.removeEventListener("mousedown", onToggleMousedown);
      menu.removeEventListener("keydown", keydownListener);
      menu.removeEventListener("focusout", focusOutListener);
      if (!menu.hidden) {
        menu.hidden = true;
        if (tracksExpanded()) toggle.setAttribute("aria-expanded", "false");
        onOpenChange?.(false);
      }
    },
  };
}
