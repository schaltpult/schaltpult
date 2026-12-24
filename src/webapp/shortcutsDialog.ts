// The list of keys, a dialog in the palette's frame. Its rows come from the
// table the key handlers match from (`src/webview/shortcuts.ts`).

import { shortcutGroups } from "../webview/shortcuts.js";

export const SHORTCUTS_COPY = { title: "Keyboard shortcuts", help: "All keys of the web app" } as const;

export type ShortcutsDialog = {
  open(): void;
  close(restoreFocus?: boolean): void;
  isOpen(): boolean;
  dispose(): void;
};

export function createShortcutsDialog(options: { onRequestClose(): void; readonly doc?: Document }): ShortcutsDialog {
  const doc = options.doc ?? document;
  let shown: { backdrop: HTMLElement; restore: HTMLElement | undefined } | undefined;

  function build(): { backdrop: HTMLElement; list: HTMLElement } {
    const make = <K extends keyof HTMLElementTagNameMap>(tag: K, className: string, text?: string): HTMLElementTagNameMap[K] => {
      const el = doc.createElement(tag);
      el.className = className;
      if (text !== undefined) el.textContent = text;
      return el;
    };
    const backdrop = make("div", "palette-backdrop");
    const dialog = make("div", "palette shortcuts-dialog");
    dialog.id = "shortcuts-dialog";
    dialog.setAttribute("role", "dialog");
    dialog.setAttribute("aria-modal", "true");
    dialog.setAttribute("aria-labelledby", "shortcuts-title");
    const head = make("div", "shortcuts-head");
    const title = make("h2", "shortcuts-title", SHORTCUTS_COPY.title);
    title.id = "shortcuts-title";
    const close = make("button", "acp-btn", "Close");
    close.type = "button";
    close.dataset.variant = "ghost";
    close.addEventListener("click", () => options.onRequestClose());
    head.append(title, close);
    // It scrolls, so the arrow keys must reach it.
    const list = make("div", "shortcuts-list");
    list.setAttribute("tabindex", "0");
    list.setAttribute("role", "group");
    list.setAttribute("aria-labelledby", "shortcuts-title");
    for (const group of shortcutGroups()) {
      const rows = make("dl", "shortcuts-rows");
      for (const { keys, help } of group.rows) {
        const term = make("dt", "");
        term.append(make("kbd", "shortcuts-key", keys));
        rows.append(term, make("dd", "", help));
      }
      list.append(make("h3", "shortcuts-group", group.title), rows);
    }
    dialog.append(head, list);
    dialog.addEventListener("keydown", event => {
      if (event.key !== "Tab") return;
      event.preventDefault(); // two stops, and none behind the dialog
      (doc.activeElement === list ? close : list).focus();
    });
    backdrop.append(dialog);
    backdrop.addEventListener("click", event => { if (event.target === backdrop) options.onRequestClose(); });
    return { backdrop, list };
  }

  function close(restoreFocus = true): void {
    if (shown === undefined) return;
    const { backdrop, restore } = shown;
    shown = undefined;
    backdrop.remove();
    if (restoreFocus && restore?.isConnected === true) restore.focus();
  }

  return {
    open() {
      if (shown !== undefined) return;
      const restore = doc.activeElement instanceof HTMLElement ? doc.activeElement : undefined;
      const { backdrop, list } = build();
      shown = { backdrop, restore };
      doc.body.append(backdrop);
      list.focus();
    },
    close,
    isOpen: () => shown !== undefined,
    dispose: () => close(false),
  };
}
