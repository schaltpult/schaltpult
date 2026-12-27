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
import { toolRunFacts } from "../presentation/toolRuns.js";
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
  const { count, lines, kinds: kindList } = toolRunFacts(items);
  const kinds = kindList.join(" · ");
  const signature = `${count}|${lines === undefined ? "" : `${lines.added}/${lines.removed}`}|${kinds}`;
  if (group.summarySig === signature) return;
  group.summarySig = signature;
  const countEl = h("span", "tool-run-count");
  countEl.textContent = count;
  const parts: (HTMLElement | string)[] = [countEl];
  if (lines !== undefined) {
    const { added, removed } = lines;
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
