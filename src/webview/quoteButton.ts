// "Quote in message": appears beside text the user selected in the transcript
// and puts it into the message box as a quote.

import { QUOTE_COPY } from "../presentation/messageParts.js";
import { h } from "./dom.js";

/** The room it needs above the selection. */
const HEIGHT = 32;

export type QuoteButton = { dispose(): void };

export function createQuoteButton(env: {
  /** Holds the button; positioned like the transcript. */
  readonly container: HTMLElement;
  readonly transcript: HTMLElement;
  quote(text: string): void;
}): QuoteButton {
  const { container, transcript } = env;
  const button = h("button", "btn-secondary quote-button");
  button.type = "button";
  button.dataset.role = "quote-selection";
  button.textContent = QUOTE_COPY.action;
  button.title = QUOTE_COPY.help;
  button.hidden = true;

  function selected(): Selection | undefined {
    const selection = document.getSelection?.() ?? null;
    if (selection === null || selection.isCollapsed || selection.rangeCount === 0 || transcript.hasAttribute("inert")) return undefined;
    if (!transcript.contains(selection.anchorNode) || !transcript.contains(selection.focusNode)) return undefined;
    return selection.toString().trim() === "" ? undefined : selection;
  }

  function place(): void {
    const selection = selected();
    button.hidden = selection === undefined;
    if (selection === undefined) return;
    const box = container.getBoundingClientRect();
    const rows = selection.getRangeAt(0).getBoundingClientRect();
    const above = rows.top - box.top - HEIGHT;
    // Below a selection that begins at the top edge, and never out of sight.
    const top = above >= 0 ? above : rows.bottom - box.top + 4;
    button.style.top = `${Math.max(0, Math.min(top, box.height - HEIGHT))}px`;
    button.style.left = `${Math.max(8, Math.min(rows.left - box.left, box.width - button.offsetWidth - 8))}px`;
  }

  button.addEventListener("mousedown", (event: Event) => event.preventDefault()); // keeps the selection
  button.addEventListener("click", () => {
    const selection = selected();
    const text = selection?.toString();
    button.hidden = true;
    if (text === undefined) return;
    selection?.removeAllRanges();
    env.quote(text);
  });
  document.addEventListener("selectionchange", place);
  transcript.addEventListener("scroll", place, { passive: true });
  container.append(button);
  return {
    dispose() {
      document.removeEventListener("selectionchange", place);
      transcript.removeEventListener("scroll", place);
      button.remove();
    },
  };
}
