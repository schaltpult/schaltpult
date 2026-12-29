// The placeholder row (non-text blocks and image rejects). Moved out of
// createTimelineView; it reads only what its parameters carry.

import { h } from "../dom.js";
import type { Item, RowHandle } from "../timelineTypes.js";
import { rowId } from "../timelineTypes.js";

/** A labelled placeholder row; a reason-carrying one is an image reject. */
export function buildPlaceholderRow(item: Item): RowHandle {
  const id = rowId(item);
  // A reason-carrying placeholder is an image reject —
  // consume item.label verbatim; never format strings here.
  if (typeof item.reason === "string") {
    const reject = h("div", "row placeholder image-reject");
    reject.dataset.id = id;
    const label = String(item.label ?? "[unknown]");
    // The label ellipsizes inside its own span (full text on hover); the
    // row root carries the host timestamp.
    const clip = h("span", "clip-label");
    clip.textContent = label;
    clip.title = label;
    reject.appendChild(clip);
    return { el: reject };
  }
  // Labeled placeholder for non-text blocks
  const row = h("div", "row placeholder");
  row.dataset.id = id;
  row.textContent = String(item.label ?? "[unknown]");
  return { el: row };
}
