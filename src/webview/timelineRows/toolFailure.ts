// The one line a failed tool call keeps while tool calls are hidden: failure
// output is never silently discarded.

import { h } from "../dom.js";
import { icon } from "../icons.js";
import type { Item, RowHandle } from "../timelineTypes.js";
import { rowId } from "../timelineTypes.js";

export function buildToolFailureRow(item: Item): RowHandle {
  // Constant prefix + host title verbatim, via textContent only.
  const row = h("div", "row tool-failure");
  row.dataset.id = rowId(item);
  // 3b.4: the icon carries the failure in colour; the glyph stays in the DOM
  // as the forced-colors cue, hidden visually while the icon shows.
  const glyph = h("span", "tool-failure-glyph sr-only");
  glyph.setAttribute("aria-hidden", "true");
  glyph.textContent = "✗"; // U+2717 — reads without color in high contrast
  const text = h("span", "tool-failure-text");
  const update = (next: Item): void => { text.textContent = `Tool call failed: ${String(next.title ?? "")}`; };
  update(item);
  row.append(icon("circle-x", 14), glyph, text);
  return { el: row, update };
}
