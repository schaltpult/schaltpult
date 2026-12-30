// "Find in this chat": a bar over the transcript that goes from match to match
// and unfolds what a match is folded in. A row that was only passed is folded
// again; the one where the search ends stays open.

import { COMMAND_COPY } from "../presentation/commandCopy.js";
import { FIND_COPY, findPattern, findPlaceText, rowHolds } from "../presentation/findInChat.js";
import { rowOf } from "./timelineDom.js";
import { h } from "./dom.js";
import { icon, type IconName } from "./icons.js";
import { clearMarks, isShown, markMatches, scrollToPlace, textMatches } from "./textMatches.js";
import { createOverlayPanel, type OverlayPanel } from "./overlayPanel.js";
import type { ViewPreferences } from "./viewPreferences.js";

/** Rows change with every streamed word. */
const REFRESH_MS = 250;
/** More marks than this help nobody. */
const MAX_MARKS = 1_000;

type FindBarEnv = {
  items(): readonly { readonly id?: string }[];
  /** The first row on the screen; the search begins there. */
  position(): string | undefined;
  readonly prefs: ViewPreferences;
  readonly transcript: HTMLElement;
  restoreFocus(): void;
};

export type FindBar = {
  open(): void;
  close(): void;
  isOpen(): boolean;
  dispose(): void;
};

type FindRefs = { input: HTMLInputElement; count: HTMLElement };

export function createFindBar(container: HTMLElement, env: FindBarEnv): FindBar {
  const { transcript } = env;
  let panel!: OverlayPanel<FindRefs>;
  let pattern: RegExp | undefined;
  /** Rows with the text that are on the page, in their order. */
  let rows: readonly string[] = [];
  let hidden = 0;
  let current: { id: string; match: number } | undefined;
  /** Where the user was when the bar opened. */
  let began: string | undefined;
  let refold: (() => void) | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let observer: MutationObserver | undefined;

  const rowOfIn = (id: string): HTMLElement | null => rowOf(transcript, id);
  const shownMatches = (id: string): Range[] => {
    const row = rowOfIn(id);
    return row === null || pattern === undefined ? [] : textMatches(row, pattern).filter(isShown);
  };

  function collect(): void {
    const mounted = new Set([...transcript.querySelectorAll<HTMLElement>("[data-id]")].map(row => row.dataset.id));
    const wanted = pattern;
    const found = wanted === undefined ? [] : env.items().filter(item => item.id !== undefined && rowHolds(item, wanted)).map(item => item.id!);
    rows = found.filter(id => mounted.has(id));
    hidden = found.length - rows.length;
  }

  /** The controls that fold a part of the row holding the text, outermost first. */
  function* foldedBy(id: string): Generator<HTMLElement> {
    const row = rowOfIn(id);
    if (row === null || pattern === undefined) return;
    const run = row.closest(".tool-run:not(.open)")?.querySelector<HTMLElement>(".tool-run-summary");
    if (run != null) yield run;
    // The first of a run of log rows folds all of them.
    let head: Element | null = row;
    while (head instanceof HTMLElement && head.hidden) head = head.previousElementSibling;
    const headToggle = head === row ? null : head?.querySelector<HTMLElement>("button[aria-expanded=false]");
    if (headToggle != null) yield headToggle;
    for (const toggle of row.querySelectorAll<HTMLElement>("button[aria-expanded=false][aria-controls]")) {
      const part = document.getElementById(toggle.getAttribute("aria-controls")!.split(" ")[0]!);
      if (part !== null && row.contains(part) && textMatches(part, pattern).length > 0) yield toggle;
    }
  }

  function unfold(id: string): void {
    const toggles: HTMLElement[] = [];
    const forget = env.prefs.remember(() => {
      for (const toggle of foldedBy(id)) { toggle.click(); toggles.push(toggle); }
    });
    refold = toggles.length === 0 ? undefined : () => {
      for (const toggle of toggles.reverse()) if (toggle.isConnected && toggle.getAttribute("aria-expanded") === "true") toggle.click();
      forget();
    };
  }

  /** Mark what is found and say where the search is; moves nothing. */
  function paint(count: HTMLElement): Range | undefined {
    for (const row of transcript.querySelectorAll("[data-find-row]")) row.removeAttribute("data-find-row");
    if (pattern === undefined) {
      clearMarks();
      count.textContent = "";
      return undefined;
    }
    const here = current === undefined ? [] : shownMatches(current.id);
    if (current !== undefined) current.match = Math.max(0, Math.min(current.match, here.length - 1));
    const at = current === undefined ? undefined : here[current.match];
    const all: Range[] = [];
    for (const id of rows) {
      if (all.length >= MAX_MARKS) break;
      if (id !== current?.id) all.push(...textMatches(rowOfIn(id)!, pattern));
    }
    // A row whose text looks different on the page is marked as a whole.
    const marked = markMatches([...here, ...all.slice(0, MAX_MARKS)], at);
    if (current !== undefined && (!marked || at === undefined)) rowOfIn(current.id)?.setAttribute("data-find-row", "");
    count.textContent = findPlaceText({
      row: current === undefined ? 0 : rows.indexOf(current.id) + 1, rows: rows.length,
      match: (current?.match ?? 0) + 1, matches: here.length, hidden,
    });
    return at;
  }

  function show(id: string | undefined, last = false): void {
    refold?.();
    refold = undefined;
    if (id !== undefined) unfold(id);
    current = id === undefined ? undefined : { id, match: last ? Number.MAX_SAFE_INTEGER : 0 };
    reveal();
  }

  function reveal(): void {
    const refs = panel.refs;
    if (refs === undefined) return;
    const at = paint(refs.count);
    const place = at ?? (current === undefined ? null : rowOfIn(current.id));
    if (place !== null) scrollToPlace(place, transcript);
  }

  function search(): void {
    const input = panel.refs?.input;
    if (input === undefined) return;
    env.position(); // rows that wait for the next frame are placed now
    pattern = findPattern(input.value);
    collect();
    const order = env.items().map(item => item.id);
    const from = order.indexOf(current?.id ?? began);
    const next = rows.find(id => order.indexOf(id) >= from) ?? rows[0];
    // Another text in the same row can be folded in another part of it.
    show(next);
  }

  function step(by: 1 | -1): void {
    env.position();
    collect();
    if (rows.length === 0) { show(undefined); return; }
    if (current !== undefined && rows.includes(current.id)) {
      const match = current.match + by;
      if (match >= 0 && match < shownMatches(current.id).length) {
        current.match = match;
        reveal();
        return;
      }
    }
    const at = current === undefined ? -1 : rows.indexOf(current.id);
    const next = rows[(Math.max(at, by === 1 ? -1 : 0) + by + rows.length) % rows.length]!;
    if (next === current?.id) { current.match = by === 1 ? 0 : Number.MAX_SAFE_INTEGER; reveal(); }
    else show(next, by === -1);
  }

  function changed(): void {
    timer ??= setTimeout(() => {
      timer = undefined;
      const refs = panel.refs;
      if (refs === undefined || pattern === undefined) return;
      collect();
      // The row went; the next step begins where the search did.
      if (current !== undefined && !rows.includes(current.id)) { current = undefined; refold = undefined; }
      paint(refs.count);
    }, REFRESH_MS);
  }

  function button(role: string, label: string, name: IconName, run: () => void): HTMLElement {
    const el = h("button", "find-button");
    el.type = "button";
    el.dataset.role = role;
    el.title = label;
    el.setAttribute("aria-label", label);
    el.append(icon(name, 16));
    el.addEventListener("click", run);
    return el;
  }

  function build(close: () => void): { root: HTMLElement; refs: FindRefs } {
    began = env.position();
    const el = h("div", "find-bar");
    el.dataset.role = "find-bar";
    el.setAttribute("role", "search");
    el.setAttribute("aria-label", COMMAND_COPY["transcript.find"].label);
    const input = h("input", "find-input") as HTMLInputElement;
    input.type = "text";
    input.placeholder = COMMAND_COPY["transcript.find"].label;
    input.setAttribute("aria-label", COMMAND_COPY["transcript.find"].label);
    input.setAttribute("autocomplete", "off");
    input.setAttribute("spellcheck", "false");
    input.addEventListener("input", search);
    const count = h("span", "find-count tnum");
    count.dataset.role = "find-count";
    count.setAttribute("role", "status");
    el.append(
      input, count,
      button("find-previous", FIND_COPY.previous, "arrow-up", () => step(-1)),
      button("find-next", FIND_COPY.next, "arrow-down", () => step(1)),
      button("find-close", FIND_COPY.close, "x", close),
    );
    // Escape is the overlay's; Enter is the bar's own step.
    el.addEventListener("keydown", (event: KeyboardEvent) => {
      if (event.isComposing === true) return;
      if (event.key !== "Enter" || event.target !== input) return;
      step(event.shiftKey ? -1 : 1);
      event.preventDefault();
      event.stopPropagation(); // not also "stop the agent"
    });
    return { root: el, refs: { input, count } };
  }

  panel = createOverlayPanel<FindRefs>({
    container,
    ignoreImeOnEscape: true,
    build,
    onOpen: () => {
      observer = new MutationObserver(changed);
      observer.observe(transcript, { childList: true, characterData: true, subtree: true });
    },
    onUnmount: (refs) => {
      observer?.disconnect();
      clearTimeout(timer);
      timer = undefined;
      pattern = undefined;
      paint(refs.count);
      rows = [];
      current = undefined;
      refold = undefined;
    },
    restoreFocus: env.restoreFocus,
  });

  function open(): void {
    panel.open();
    panel.refs?.input.focus();
    panel.refs?.input.select();
  }

  return { open, close: panel.close, isOpen: panel.isOpen, dispose: panel.dispose };
}
