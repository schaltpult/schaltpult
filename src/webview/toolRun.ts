// Runs of finished tool calls fold into one summary row in Auto-collapse and
// Collapsed; the original rows stay mounted inside the group's body. The
// summary's disclosure state lives in the shared ViewPreferences store, keyed
// by the run's first tool row id.

import { h } from "./dom.js";
import { allocateDomId } from "./domId.js";
import { applyDisclosureOpen } from "./disclosure.js";
import { createDisclosureGlyph, type DisclosureGlyph } from "./disclosureGlyph.js";
import { cssEscape } from "./cssEscape.js";
import { icon } from "./icons.js";
import { diffTotals } from "../presentation/diffView.js";
import type { ToolRowItem } from "./toolRowTypes.js";

export interface ToolRunGroup {
  /** First member row id — the ViewPreferences item id and anchor id. */
  key: string;
  container: HTMLElement;
  summary: HTMLButtonElement;
  glyph: DisclosureGlyph;
  content: HTMLElement;
  body: HTMLElement;
  open: boolean;
  summarySig: string;
}

export function createToolRunGroup(key: string, open: boolean): ToolRunGroup {
  const container = h("div", "row tool-run");
  container.dataset.runId = key;
  const summary = h("button", "tool-run-summary") as HTMLButtonElement;
  summary.type = "button";
  const bodyId = allocateDomId("tool-run");
  summary.setAttribute("aria-controls", bodyId);
  const glyph = createDisclosureGlyph(12);
  const content = h("span", "tool-run-content");
  summary.append(glyph.el, icon("layers", 16), content);
  const body = h("div", "tool-run-rows");
  body.id = bodyId;
  container.append(summary, body);
  const group: ToolRunGroup = { key, container, summary, glyph, content, body, open: false, summarySig: "" };
  setToolRunOpen(group, open);
  return group;
}

export function setToolRunOpen(group: ToolRunGroup, open: boolean): void {
  group.open = open;
  applyDisclosureOpen(open, group.container, group.summary, group.glyph, group.body);
}

/** Update the summary in place; the summary button node itself is never
 * replaced, so its identity survives a growing run. */
export function updateToolRunSummary(group: ToolRunGroup, items: readonly ToolRowItem[]): void {
  const count = items.length;
  let added = 0;
  let removed = 0;
  let hasDiff = false;
  for (const item of items) {
    const totals = diffTotals(item);
    if (totals.added > 0 || totals.removed > 0) hasDiff = true;
    added += totals.added;
    removed += totals.removed;
  }
  const showDiff = hasDiff && (added > 0 || removed > 0);
  const kinds = kindBreakdown(items);
  const signature = `${count}|${showDiff ? `${added}/${removed}` : ""}|${kinds}`;
  if (group.summarySig === signature) return;
  group.summarySig = signature;
  const countEl = h("span", "tool-run-count");
  countEl.textContent = `${count} tool call${count === 1 ? "" : "s"}`;
  const parts: (HTMLElement | string)[] = [countEl];
  if (showDiff) {
    const stat = h("span", "tool-diffstat");
    stat.setAttribute("role", "img");
    stat.setAttribute("aria-label", `${added} line${added === 1 ? "" : "s"} added, ${removed} removed`);
    const add = h("span", "diffstat-add tnum");
    add.textContent = `+${added}`;
    const del = h("span", "diffstat-del tnum");
    del.textContent = `−${removed}`;
    // Literal space text node keeps textContent readable ("+3 −3") without CSS.
    stat.append(add, " ", del);
    parts.push(" · ", stat);
  }
  if (kinds !== "") {
    const span = h("span", "tool-run-kinds");
    span.textContent = kinds;
    parts.push(" · ", span);
  }
  group.content.textContent = "";
  group.content.append(...parts);
}

function kindBreakdown(items: readonly ToolRowItem[]): string {
  const counts = new Map<string, number>();
  for (const item of items) {
    const raw = typeof item.kind === "string" ? item.kind.trim() : "";
    if (raw === "") continue;
    counts.set(raw, (counts.get(raw) ?? 0) + 1);
  }
  if (counts.size === 0 || counts.size > 3) return "";
  const parts: string[] = [];
  for (const [kind, count] of counts) parts.push(`${count} ${kindWord(kind, count)}`);
  const text = parts.join(" · ");
  return text.length <= 40 ? text : "";
}

function kindWord(kind: string, count: number): string {
  if (count === 1) return kind;
  if (/(?:s|x|z|ch|sh)$/i.test(kind)) return `${kind}es`;
  if (/[^aeiou]y$/i.test(kind)) return `${kind.slice(0, -1)}ies`;
  return `${kind}s`;
}

export function isToolRunContainer(node: Element | null | undefined): boolean {
  return node != null && (node as HTMLElement).classList.contains("tool-run");
}

export function toolRunBody(container: HTMLElement): HTMLElement | undefined {
  for (const child of Array.from(container.children) as HTMLElement[]) {
    if (child.classList.contains("tool-run-rows")) return child;
  }
  return undefined;
}

/** The element a saved/read anchor id resolves to: a row inside a folded
 * group anchors on its summary container. */
export function resolveAnchorRow(root: HTMLElement, id: string): HTMLElement | null {
  const row = root.querySelector<HTMLElement>(`[data-id="${cssEscape(id)}"]`);
  if (row == null) return null;
  const group = typeof row.closest === "function" ? row.closest<HTMLElement>(".tool-run") : null;
  if (group != null && !group.classList.contains("open")) return group;
  return row;
}

const resyncers = new WeakMap<HTMLElement, () => void>();

/** timelineView registers its row-regroup pass here so an out-of-band row
 * splice (a question/settled card moving into or out of the timeline) can
 * re-evaluate runs without the two modules importing each other. */
export function registerTimelineToolRunSync(root: HTMLElement, sync: (() => void) | null): void {
  if (sync === null) resyncers.delete(root);
  else resyncers.set(root, sync);
}

export function resyncTimelineToolRuns(root: HTMLElement): void {
  resyncers.get(root)?.();
}
