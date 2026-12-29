// The shell's slot menus (header More, narrow-strip More, chat-head More): one
// open-slot state machine and one declaration per menu.

import { createActionMenu, type ActionMenu, type ActionMenuItem } from "../webview/actionMenu.js";

export type ShellMenuSlot = "header" | "strip" | "chat";

export type ShellMenuSpec = {
  readonly slot: ShellMenuSlot;
  readonly opener: HTMLElement;
  readonly host: HTMLElement;
  readonly items: readonly ActionMenuItem[];
  readonly options: {
    readonly className: string;
    readonly menuId: string;
    readonly menuFor: string;
    readonly ariaLabel?: string;
  };
};

export function createShellMenus(specs: readonly ShellMenuSpec[]): void {
  let openMenuSlot: { slot: ShellMenuSlot; menu: ActionMenu } | undefined;

  function toggle(spec: ShellMenuSpec): void {
    if (openMenuSlot?.slot === spec.slot) {
      openMenuSlot.menu.close();
      return;
    }
    if (openMenuSlot !== undefined) openMenuSlot.menu.close(false);
    let menu: ActionMenu | undefined;
    menu = createActionMenu({
      opener: spec.opener,
      host: spec.host,
      items: spec.items,
      className: spec.options.className,
      itemClassName: "header-more-item",
      menuFor: spec.options.menuFor,
      outsideClickHost: document.body,
      restoreFocusOnOutsideClick: false,
      onClose: () => { if (menu !== undefined && openMenuSlot?.menu === menu) openMenuSlot = undefined; },
    });
    openMenuSlot = { slot: spec.slot, menu };
    menu.element.id = spec.options.menuId;
    if (spec.options.ariaLabel !== undefined) menu.element.setAttribute("aria-label", spec.options.ariaLabel);
  }

  for (const spec of specs) {
    spec.opener.addEventListener("click", event => {
      event.stopPropagation();
      toggle(spec);
    });
    spec.opener.addEventListener("keydown", event => {
      const key = (event as KeyboardEvent).key;
      if (key !== "ArrowDown" && key !== "ArrowUp") return;
      event.preventDefault();
      if (openMenuSlot?.slot === spec.slot) return;
      toggle(spec);
    });
  }
}
