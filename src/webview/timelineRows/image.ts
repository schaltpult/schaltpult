// The image row. Moved out of createTimelineView; it reads only what its
// parameters carry. `buildRow` is passed in because the click-to-play button
// rebuilds the row through the dispatcher.

import { h } from "../dom.js";
import type { Item, RowCacheState } from "../timelineView.js";

/** An inline image row, or the click-to-play gate for a GIF under reduced motion. */
export function buildImageRow(
  item: Item,
  rowCache: RowCacheState,
  reducedMotion: () => boolean,
  buildRow: (item: Item) => HTMLElement | null,
): HTMLElement {
  const id = typeof item.id === "string" ? item.id : "";
  // Under reduced motion a GIF gates behind a native
  // click-to-play button; activation swaps in the img one-way. Keys off
  // the host-built item.animated only — the renderer never parses src.
  if (item.animated === true && reducedMotion() && !rowCache.played.has(id)) {
    const row = h("div", "row placeholder image-reject");
    row.dataset.id = id;
    const label = String(item.playLabel ?? "");
    const btn = h("button", "image-play");
    btn.textContent = label;
    btn.title = label; // same ellipsis+title overflow treatment as .image-reject
    btn.setAttribute("aria-label", label);
    btn.addEventListener("click", () => {
      rowCache.played.add(id);
      const next = buildRow(item);
      if (next) row.replaceWith(next);
    });
    row.appendChild(btn);
    return row;
  }
  // Validated images render inline. Every
  // attribute is consumed verbatim from the item — the renderer never
  // formats strings. The GIF/reduced-motion branch
  //  slots in ahead of this default without rework.
  const row = h("div", "row image");
  if (typeof item.hash === "string" && item.hash !== "") {
    rowCache.rowHashById.set(id, item.hash);
    rowCache.rowMotionById.set(id, reducedMotion());
  }
  row.dataset.id = id;
  const img = h("img", "image-frame");
  img.setAttribute("src", String(item.src ?? ""));
  img.setAttribute("alt", String(item.alt ?? ""));
  if (typeof item.title === "string" && item.title.length > 0) img.setAttribute("title", item.title);
  img.setAttribute("width", String(item.width ?? ""));
  img.setAttribute("height", String(item.height ?? ""));
  img.setAttribute("loading", "lazy");
  img.setAttribute("decoding", "async");
  // Non-interactive: no tabindex, no click handler, no cursor (v2 IMG-F03).
  row.appendChild(img);
  return row;
}
