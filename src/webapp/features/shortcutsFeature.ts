// The list of keys: `?`, the palette and the header menu open it.

import { isImeComposing } from "../../webview/ime.js";
import { pressed } from "../../webview/shortcuts.js";
import type { EscapeStack } from "../escapeStack.js";
import { createShortcutsDialog, type ShortcutsDialog } from "../shortcutsDialog.js";

const TEXT_FIELDS = "input, textarea, select, [contenteditable]:not([contenteditable='false'])";

export function createShortcutsFeature(ctx: { readonly signal: AbortSignal; readonly escapeStack: EscapeStack }): ShortcutsDialog {
  const dialog = createShortcutsDialog({ onRequestClose: () => close() });

  function open(): void {
    if (dialog.isOpen()) return;
    ctx.escapeStack.open("shortcuts", () => close());
    dialog.open();
  }

  function close(restoreFocus = true): void {
    ctx.escapeStack.close("shortcuts");
    dialog.close(restoreFocus);
  }

  document.addEventListener("keydown", event => {
    if (event.defaultPrevented || isImeComposing(event) || !pressed("shortcuts", event)) return;
    if (event.target instanceof Element && event.target.closest(TEXT_FIELDS) !== null) return;
    // Another dialog is on top.
    if (document.querySelector("[aria-modal='true']")?.checkVisibility() === true) return;
    event.preventDefault();
    open();
  }, { signal: ctx.signal });

  return { ...dialog, open, close };
}
