// The plan row (one per user turn). Moved out of createTimelineView; it reads
// only what its parameters carry.

import { SHARED_TERMS } from "../../presentation/commandCopy.js";
import { icon } from "../icons.js";
import { h } from "../dom.js";
import { createHtmlBody } from "../htmlBody.js";
import { fieldsOf } from "../../util/guards.js";
import type { Item, RowHandle } from "../timelineTypes.js";
import { rowId } from "../timelineTypes.js";

/** 3d.4: one icon per plan entry status (the host glyph stays in the DOM). */
function planIcon(status: unknown): "check" | "circle-dot" | "circle" | "circle-slash" {
  if (status === "completed") return "check";
  if (status === "in_progress") return "circle-dot";
  if (status === "cancelled") return "circle-slash";
  return "circle";
}

/** One plan row per user turn. Everything is host-built —
 * content is textContent only, labels/glyphs are consumed verbatim. */
export function buildPlanRow(item: Item): RowHandle {
  const id = rowId(item);
  const row = h("div", "row plan");
  row.dataset.id = id;
  // 3d.4: the browser plan card — one header with the done count and a thin
  // progress bar. The native row keeps its bare list.
  let head: HTMLElement | null = null;
  let count: HTMLElement | null = null;
  let progress: HTMLElement | null = null;
  row.classList.add("acp-card");
  head = h("div", "plan-head");
  const title = h("span", "plan-title");
  title.textContent = SHARED_TERMS.sidebar.plan;
  const sep = h("span", "plan-sep");
  sep.setAttribute("aria-hidden", "true");
  sep.textContent = " · ";
  count = h("span", "plan-count tnum");
  head.append(title, sep, count);
  progress = h("div", "plan-progress");
  progress.setAttribute("role", "progressbar");
  progress.setAttribute("aria-label", "Plan progress");
  progress.setAttribute("aria-valuemin", "0");
  progress.appendChild(h("div", "plan-progress-bar"));
  row.append(head, progress);
  const list = h("ul", "plan-entries");
  list.setAttribute("aria-label", SHARED_TERMS.sidebar.plan);
  /** Where the agent keeps a Markdown plan. */
  const path = h("div", "plan-path");
  /** v2 markdown plans replace the item list in place. */
  let markdown: HTMLElement | null = null;
  let showHtml: ((html: string) => void) | undefined;
  // Local item view: patch ops arrive as full snapshots, but the view never
  // mutates the message object it was handed.
  let current: Item = { ...item };
  const render = (): void => {
    const markdownHtml = typeof current.markdownHtml === "string" ? current.markdownHtml : undefined;
    if (markdownHtml !== undefined) {
      if (markdown === null) markdown = h("div", "md plan-markdown");
      showHtml ??= createHtmlBody(markdown);
      showHtml(markdownHtml);
      path.textContent = typeof current.path === "string" ? current.path : "";
      if (path.textContent === "") path.remove();
      else if (path.parentElement !== row) row.insertBefore(path, markdown.parentElement === row ? markdown : null);
      if (markdown.parentElement !== row) row.appendChild(markdown);
      list.remove();
      if (head !== null && progress !== null) {
        head.hidden = true;
        progress.hidden = true;
      }
      return;
    }
    markdown?.remove();
    path.remove();
    if (list.parentElement !== row) row.appendChild(list);
    list.textContent = "";
    const entries = Array.isArray(current.entries) ? current.entries : [];
    if (entries.length === 0) {
      const empty = h("li", "plan-entry plan-entry--empty");
      empty.textContent = String(current.emptyLabel ?? "");
      list.appendChild(empty);
      if (head !== null && progress !== null) {
        head.hidden = true;
        progress.hidden = true;
      }
      return;
    }
    if (head !== null && count !== null && progress !== null) {
      const done = entries.filter(
        (raw) => fieldsOf(raw).status === "completed",
      ).length;
      head.hidden = false;
      progress.hidden = false;
      count.textContent = `${done} / ${entries.length}`;
      progress.style.setProperty("--done", String(done / entries.length));
      progress.setAttribute("aria-valuemax", String(entries.length));
      progress.setAttribute("aria-valuenow", String(done));
    }
    for (const raw of entries) {
      const entry = fieldsOf(raw);
      const statusKnown = entry.statusKnown !== false;
      const priorityKnown = entry.priorityKnown !== false;
      const li = h("li", `plan-entry plan-entry--${statusKnown ? String(entry.status ?? "") : "unknown"}`);
      if (typeof entry.priorityLabel === "string" && entry.priorityLabel !== "") li.title = entry.priorityLabel;
      const status = h("span", "plan-status");
      status.setAttribute("role", "img");
      status.setAttribute("aria-label", String(entry.statusLabel ?? ""));
      const glyph = h("span", "plan-glyph sr-only");
      glyph.setAttribute("aria-hidden", "true");
      glyph.textContent = String(entry.glyph ?? "");
      // 3d.4: the icon carries the state; the host glyph stays as the
      // forced-colors / no-colour cue (revealed by the stylesheet).
      status.append(icon(planIcon(entry.status), 14), glyph);
      const content = h("span", "plan-content");
      content.textContent = String(entry.content ?? "");
      li.append(status, content);
      // v2 open enums: an unknown value stays visible as raw text.
      if (!statusKnown) {
        const rawStatus = h("span", "plan-status-raw acp-chip");
        rawStatus.textContent = String(entry.status ?? "");
        li.appendChild(rawStatus);
      }
      if (!priorityKnown) {
        const rawPriority = h("span", "plan-priority-raw acp-chip");
        rawPriority.textContent = String(entry.priority ?? "");
        li.appendChild(rawPriority);
      }
      list.appendChild(li);
    }
  };
  render();
  if (markdown === null) row.appendChild(list);
  return {
    el: row,
    update(next) {
      current = { ...next };
      render();
    },
  };
}
