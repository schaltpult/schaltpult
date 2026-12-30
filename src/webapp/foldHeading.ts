// The one fold toggle of the web app: a quiet, borderless button with a
// decorative chevron and the section label. Used by "This chat" and the left
// panes; the caller places it inside the heading.

import { h } from "../webview/dom.js";
import { icon } from "../webview/icons.js";

export type FoldHeadingOptions = {
  /** Stable across redraws, so the existing focus restore finds it again. */
  readonly key: string;
  readonly label: string;
  readonly expanded: boolean;
  /** The id of the body it shows or hides. */
  readonly controls: string;
  /** Right-aligned fact. Never part of the accessible name (aria-label). */
  readonly fact?: string;
  /** Shown beside the label only while folded; amber. */
  readonly warning?: string;
  onToggle(): void;
};

export function foldHeadingButton({ key, label, expanded, controls, fact, warning, onToggle }: FoldHeadingOptions): HTMLButtonElement {
  const button = h("button", "fold-toggle");
  button.type = "button";
  button.dataset.key = key;
  button.setAttribute("aria-expanded", String(expanded));
  button.setAttribute("aria-controls", controls);
  // The fact and warning stay out of the toggle's accessible name.
  button.setAttribute("aria-label", label);
  const chevron = icon("chevron-right", 14);
  const text = h("span", "fold-toggle-label");
  text.textContent = label;
  button.append(chevron, text);
  if (warning !== undefined && warning !== "") {
    const warn = h("span", "chat-sidebar-warning");
    warn.textContent = warning;
    button.append(warn);
  }
  if (fact !== undefined) {
    const node = h("span", "chat-sidebar-fact");
    node.textContent = fact;
    button.append(node);
  }
  button.addEventListener("click", onToggle);
  return button;
}
