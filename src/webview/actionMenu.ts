// Shared action menu: role/roving-focus/key-map/outside-click/focus-return
// behaviour for the agents row menu and the overview card menu. Leaf module:
// no vscode, no node imports.

import { h } from "./dom.js";
import { createMenuController, restoreMenuFocus } from "./menuController.js";

export interface ActionMenuItem {
  label: string;
  run(): void;
  /** Optional leading glyph; the label stays the accessible name. */
  icon?(): Node;
}

interface ActionMenuOptions {
  opener: HTMLElement;
  host: HTMLElement;
  items: readonly ActionMenuItem[];
  className: string;
  itemClassName: string;
  menuFor?: string;
  position?(menu: HTMLElement): void;
  outsideClickHost?: HTMLElement;
  /** Caller's disposed guard; focus returns only while it allows it. */
  canFocus?(): boolean;
  /** Whether an outside click returns focus to the opener (default true). */
  restoreFocusOnOutsideClick?: boolean;
  onClose?(): void;
}

export interface ActionMenu {
  close(restoreFocus?: boolean): void;
  element: HTMLElement;
  contains(node: Node | null): boolean;
}

export function createActionMenu(opts: ActionMenuOptions): ActionMenu {
  const {
    opener, host, items, className, itemClassName, menuFor,
    position, outsideClickHost, canFocus, restoreFocusOnOutsideClick = true, onClose,
  } = opts;
  const menu = h("div", className);
  menu.dataset.role = className;
  menu.setAttribute("role", "menu");
  if (menuFor !== undefined) menu.dataset.menuFor = menuFor;

  const buttons = items.map((item) => {
    const button = h("button", itemClassName) as HTMLButtonElement;
    button.dataset.role = itemClassName;
    button.type = "button";
    button.setAttribute("role", "menuitem");
    button.setAttribute("tabindex", "-1");
    if (item.icon === undefined) {
      button.textContent = item.label;
    } else {
      const glyph = h("span", "action-menu-icon");
      glyph.setAttribute("aria-hidden", "true");
      glyph.appendChild(item.icon());
      const label = h("span", "action-menu-label");
      label.textContent = item.label;
      button.append(glyph, label);
    }
    button.addEventListener("click", (event) => {
      event.stopPropagation(); // a menu choice never activates the owning row/card
      close();
      item.run();
    });
    menu.appendChild(button);
    return button;
  });

  let closed = false;
  function close(restoreFocus = true): void {
    if (closed) return;
    closed = true;
    controller.dispose();
    menu.remove();
    if (opener.hasAttribute("aria-haspopup")) opener.setAttribute("aria-expanded", "false");
    restoreMenuFocus(restoreFocus, () => opener, canFocus);
    onClose?.();
  }

  const controller = createMenuController({
    menu,
    items: () => buttons,
    close,
    closeOnTab: true,
    outside: {
      host: () => outsideClickHost,
      event: "click",
      inside: (target) => menu.contains(target),
      restoreFocus: restoreFocusOnOutsideClick,
    },
  });

  host.appendChild(menu);
  position?.(menu);
  if (opener.hasAttribute("aria-haspopup")) opener.setAttribute("aria-expanded", "true");
  controller.attachOutside();
  buttons[0]?.focus();

  return { close, element: menu, contains: (node) => menu.contains(node) };
}
