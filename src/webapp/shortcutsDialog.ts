// The list of keys, a dialog in the palette's frame. Its rows come from the
// table the key handlers match from (`src/webview/shortcuts.ts`).

import { COMMAND_COPY } from "../presentation/commandCopy.js";
import { shortcutGroups } from "../webview/shortcuts.js";
import { createModal, type Modal } from "./modal.js";

export const SHORTCUTS_COPY = {
  title: COMMAND_COPY["panel.keyboardShortcuts"].label,
  help: COMMAND_COPY["panel.keyboardShortcuts"].help,
} as const;

export type ShortcutsDialog = {
  open(): void;
  close(restoreFocus?: boolean): void;
  isOpen(): boolean;
  dispose(): void;
};

export function createShortcutsDialog(options: { onRequestClose(): void; readonly doc?: Document }): ShortcutsDialog {
  const doc = options.doc ?? document;
  let shown: Modal | undefined;

  function build(): { modal: Modal; list: HTMLElement } {
    const make = <K extends keyof HTMLElementTagNameMap>(tag: K, className: string, text?: string): HTMLElementTagNameMap[K] => {
      const el = doc.createElement(tag);
      el.className = className;
      if (text !== undefined) el.textContent = text;
      return el;
    };
    let list: HTMLDivElement;
    let close: HTMLButtonElement;
    const modal = createModal({
      doc,
      role: "dialog",
      backdropClassName: "palette-backdrop",
      dialogClassName: "palette shortcuts-dialog",
      dialogId: "shortcuts-dialog",
      labelledBy: "shortcuts-title",
      onRequestClose: () => options.onRequestClose(),
      tabStops: () => [close, list],
    });
    const dialog = modal.dialog;
    const head = make("div", "shortcuts-head");
    const title = make("h2", "shortcuts-title", SHORTCUTS_COPY.title);
    title.id = "shortcuts-title";
    close = make("button", "acp-btn", "Close");
    close.type = "button";
    close.dataset.variant = "ghost";
    close.addEventListener("click", () => options.onRequestClose());
    head.append(title, close);
    // It scrolls, so the arrow keys must reach it.
    list = make("div", "shortcuts-list");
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
    return { modal, list };
  }

  function close(restoreFocus = true): void {
    if (shown === undefined) return;
    const modal = shown;
    shown = undefined;
    modal.close(restoreFocus);
  }

  return {
    open() {
      if (shown !== undefined) return;
      const { modal, list } = build();
      shown = modal;
      modal.open();
      list.focus();
    },
    close,
    isOpen: () => shown !== undefined,
    dispose: () => close(false),
  };
}
