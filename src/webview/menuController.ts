// Shared menu keyboard and dismissal controller: roving items, Escape,
// Enter/Space activation, optional Tab close, focus-out close and outside
// press dismissal. Leaf module: no vscode, no node imports.

import { stepIndex } from "./keyNav.js";

type MenuEvent = Event & { readonly key?: string; readonly relatedTarget?: Node | null };

type MenuOutsideDismiss = {
  /** Resolved on attach and detach; undefined skips listening. */
  host(): EventTarget | undefined;
  event: "pointerdown" | "click";
  capture?: boolean;
  /** True when the press target belongs to the menu or its opener. */
  inside(target: Node): boolean;
  /** close() argument for an outside press. */
  restoreFocus: boolean | (() => boolean);
};

export type MenuControllerOptions = {
  menu: HTMLElement;
  /** Roving items in DOM order; re-read on every key press. */
  items(): readonly HTMLElement[];
  /** Close the menu; false leaves focus where it moved. */
  close(restoreFocus?: boolean): void;
  /** ArrowLeft/ArrowRight also move along the row (the View menu). */
  horizontal?: boolean;
  /** Tab closes without returning focus; otherwise Tab is left to focusout. */
  closeOnTab?: boolean;
  /** Focus leaving these targets for another element closes without focus return. */
  focusOutTargets?: readonly HTMLElement[];
  /** Outside-press dismissal, attached only while the menu is open. */
  outside?: MenuOutsideDismiss;
};

export type MenuController = {
  attachOutside(): void;
  detachOutside(): void;
  dispose(): void;
};

/** Focus the menu's opener after a close that asked for it. */
export function restoreMenuFocus(
  restoreFocus: boolean,
  target: () => HTMLElement | undefined,
  canFocus?: () => boolean,
): void {
  if (!restoreFocus) return;
  const el = target();
  if (el === undefined) return;
  if (!(canFocus?.() ?? true) || el.isConnected === false) return;
  el.focus();
}

export function createMenuController(opts: MenuControllerOptions): MenuController {
  const { menu, close } = opts;
  let disposed = false;
  let outsideAttached = false;

  function activeItem(items: readonly HTMLElement[]): HTMLElement | undefined {
    const active = typeof document === "undefined" ? null : (document.activeElement as HTMLElement | null);
    if (active === null) return undefined;
    return items.find((item) => item === active || item.contains(active));
  }

  const onMenuKeydown = (event: Event): void => {
    const key = (event as MenuEvent).key;
    if (key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      close(true);
      return;
    }
    if (key === "Tab" && opts.closeOnTab === true) {
      close(false);
      return;
    }
    const items = opts.items();
    if (items.length === 0) return;
    const active = activeItem(items);
    const at = active === undefined ? -1 : items.indexOf(active);
    if (opts.horizontal === true && (key === "ArrowLeft" || key === "ArrowRight")) {
      event.preventDefault();
      const delta = key === "ArrowRight" ? 1 : -1;
      const next = at < 0 ? 0 : (at + delta + items.length) % items.length;
      items[next]?.focus();
      return;
    }
    if (key === "Enter" || key === " ") {
      const target = active ?? items[0];
      if (target === undefined) return;
      event.preventDefault();
      (target as HTMLElement & { click(): void }).click();
      return;
    }
    const next = stepIndex(key ?? "", at, items.length, { wrap: true });
    if (next !== undefined) {
      event.preventDefault();
      items[next]?.focus();
    }
  };

  // A focus move to another control closes without pulling focus back; a null
  // related target (inert label press, window blur, Safari button press) is
  // ignored so an outside pointerdown handles it and clicks still fire.
  const onFocusOut = (event: Event): void => {
    const related = (event as MenuEvent).relatedTarget ?? null;
    if (related === null || menu.contains(related)) return;
    close(false);
  };

  const onOutside = (event: Event): void => {
    const outside = opts.outside;
    if (outside === undefined) return;
    const target = (event as Event & { target?: Node | null }).target ?? null;
    if (target !== null && outside.inside(target)) return;
    close(typeof outside.restoreFocus === "function" ? outside.restoreFocus() : outside.restoreFocus);
  };

  function attachOutside(): void {
    if (disposed || outsideAttached || opts.outside === undefined) return;
    const host = opts.outside.host();
    if (host === undefined) return;
    host.addEventListener(opts.outside.event, onOutside, opts.outside.capture === true);
    outsideAttached = true;
  }

  function detachOutside(): void {
    if (!outsideAttached || opts.outside === undefined) return;
    opts.outside.host()?.removeEventListener(opts.outside.event, onOutside, opts.outside.capture === true);
    outsideAttached = false;
  }

  menu.addEventListener("keydown", onMenuKeydown);
  for (const target of opts.focusOutTargets ?? []) target.addEventListener("focusout", onFocusOut);

  return {
    attachOutside,
    detachOutside,
    dispose(): void {
      if (disposed) return;
      disposed = true;
      detachOutside();
      menu.removeEventListener("keydown", onMenuKeydown);
      for (const target of opts.focusOutTargets ?? []) target.removeEventListener("focusout", onFocusOut);
    },
  };
}
