// The user row. Moved out of createTimelineView; it reads only what its
// parameters carry.

import { h } from "../dom.js";
import { JOINED_TEXT } from "../../presentation/queueText.js";
import type { Item, RowActionEnv, RowHandle } from "../timelineTypes.js";
import { rowId } from "../timelineTypes.js";
import { appendRowActions } from "./rowActions.js";

/** A user message row: plain text, an attachment summary and validated image previews. */
export function buildUserRow(item: Item, env: RowActionEnv): RowHandle {
  const id = rowId(item);
  const row = h("div", "row user");
  row.dataset.role = "row-user";
  row.dataset.id = id;
  row.textContent = String(item.text ?? ""); // user content: plain text only
  if ((item as { joined?: unknown }).joined === true) {
    const note = h("div", "joined-note");
    note.textContent = JOINED_TEXT;
    row.appendChild(note);
  }
  // Attachment summary — labels only, textContent only
  // (never paths, never rendered content).
  const labels = (item as { attachments?: { name: string }[] }).attachments;
  if (Array.isArray(labels) && labels.length > 0) {
    const shown = labels.slice(0, 3).map((a) => a.name).join(", ");
    const extra = labels.length > 3 ? `, +${labels.length - 3} more` : "";
    const summary = h("div", "attachments");
    summary.textContent = `Attached: ${shown}${extra}`;
    row.appendChild(summary);
  }
  // Validated image previews render inline under the
  // user row — every attribute consumed verbatim from the preview
  // object exactly as case "image" (never format src).
  const previews = (item as {
    attachments?: { preview?: { src: string; alt: string; title?: string; width: number; height: number } }[];
  }).attachments;
  const shownPreviews = Array.isArray(previews) ? previews.filter((a) => a.preview !== undefined) : [];
  for (const a of shownPreviews) {
    const p = a.preview!;
    const img = h("img", "image-frame");
    img.setAttribute("src", String(p.src ?? ""));
    img.setAttribute("alt", String(p.alt ?? ""));
    if (typeof p.title === "string" && p.title.length > 0) img.setAttribute("title", p.title);
    img.setAttribute("width", String(p.width ?? ""));
    img.setAttribute("height", String(p.height ?? ""));
    img.setAttribute("loading", "lazy");
    img.setAttribute("decoding", "async");
    row.appendChild(img);
  }
  appendRowActions(row, item, env);
  return { el: row };
}
