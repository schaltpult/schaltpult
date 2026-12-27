// The notice row. Moved out of createTimelineView; it reads only what its
// parameters carry.

import { h } from "../dom.js";
import type { Item, RowHandle } from "../timelineView.js";

/** A notice row with an optional sub-line. */
export function buildNoticeRow(item: Item): RowHandle {
  const id = typeof item.id === "string" ? item.id : "";
  const tone = item.tone === "error" || item.tone === "warning" ? ` tone-${item.tone}` : "";
  const row = h("div", `row notice${tone}`);
  row.dataset.id = id;
  row.textContent = String(item.text ?? "");
  if (typeof item.subLine === "string" && item.subLine.length > 0) {
    // 11px sub-line (resume notice copy line 2).
    const sub = h("div", "notice-sub");
    sub.textContent = item.subLine;
    row.appendChild(sub);
  }
  return { el: row };
}
