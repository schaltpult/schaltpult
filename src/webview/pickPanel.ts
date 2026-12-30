// A searchable list over the transcript: the user picks one text for the
// message box. "Search earlier messages" and "Saved prompts" are both this.
// It uses the frame of the review panel (styles and the covered transcript).

import { COMMAND_COPY } from "../presentation/commandCopy.js";
import { allocateDomId } from "./domId.js";
import { h } from "./dom.js";
import { stepIndex } from "./keyNav.js";
import { createOverlayPanel, type OverlayPanel } from "./overlayPanel.js";
import { createWaitingBanner, type WaitingBanner } from "./waitingBanner.js";

/** More rows than this help nobody; typing narrows them. */
const MAX_ROWS = 100;
/** Longest row text shown; the rest is reachable by searching only. */
export const MAX_SHOWN_TEXT = 400;
const NOT_CONNECTED = "Not connected to the server.";

export type PickNoteOptions = {
  /** Singular/plural noun for the count line. */
  readonly noun: { readonly one: string; readonly many: string };
  /** Word in the truncated line; default "first". */
  readonly order?: "first" | "newest";
  /** Nothing exists to search. */
  empty(): string;
  /** Items exist but none match the query. */
  noMatch(): string;
};

/** The status line under a pick list, shared by the three pick panels. */
export function pickNote(
  { found, shown, total }: { readonly found: number; readonly shown: number; readonly total: number },
  copy: PickNoteOptions,
): string {
  if (found === 0) return total === 0 ? copy.empty() : copy.noMatch();
  if (found > shown) return `The ${copy.order ?? "first"} ${shown} of ${found} are shown.`;
  return `${found} ${found === 1 ? copy.noun.one : copy.noun.many}`;
}

type PickPanelEnv<T> = {
  /** The panel's `data-role`, and the beginning of its parts' roles. */
  readonly role: string;
  readonly copy: { readonly title: string; readonly label: string; readonly placeholder: string; readonly loading: string };
  /** Ask the host; it answers through `show`. False when there is no connection. */
  request(): boolean;
  search(items: readonly T[], query: string): readonly T[];
  /** What a row shows. */
  row(item: T): readonly HTMLElement[];
  note(count: { readonly found: number; readonly shown: number; readonly total: number }): string;
  choose(item: T): void;
  /** Built with the panel, between its head and the field. */
  above?(): HTMLElement;
  readonly transcript: HTMLElement;
  restoreFocus(): void;
};

export type PickPanel<T> = {
  open(): void;
  close(): void;
  isOpen(): boolean;
  show(items: readonly T[]): void;
  setConnectionLive(live: boolean): void;
  /** The transcript behind the panel holds an unanswered question. */
  setWaiting(waiting: boolean): void;
  dispose(): void;
};

type PickRefs = { input: HTMLInputElement; list: HTMLElement; note: HTMLElement; banner: WaitingBanner };

export function createPickPanel<T>(container: HTMLElement, env: PickPanelEnv<T>): PickPanel<T> {
  const { role, copy } = env;
  let panel!: OverlayPanel<PickRefs>;
  let items: readonly T[] | undefined;
  let waiting = false;
  let rows: { item: T; el: HTMLElement }[] = [];
  let active = 0;

  function mark(next: number): void {
    rows[active]?.el.setAttribute("aria-selected", "false");
    active = next;
    const row = rows[active];
    const refs = panel.refs;
    if (refs === undefined) return;
    if (row === undefined) {
      refs.input.removeAttribute("aria-activedescendant");
      return;
    }
    row.el.setAttribute("aria-selected", "true");
    refs.input.setAttribute("aria-activedescendant", row.el.id);
    row.el.scrollIntoView?.({ block: "nearest" });
  }

  function choose(item: T): void {
    panel.dispose();
    env.choose(item);
  }

  function rowOf(item: T): HTMLElement {
    const el = h("div", "prompt-row");
    el.id = allocateDomId("prompt-row");
    el.setAttribute("role", "option");
    el.setAttribute("aria-selected", "false");
    el.append(...env.row(item));
    el.addEventListener("mousedown", (event: Event) => event.preventDefault()); // the field keeps the focus
    el.addEventListener("click", () => choose(item));
    return el;
  }

  function ask(refs: PickRefs): void {
    refs.note.textContent = env.request() ? copy.loading : NOT_CONNECTED;
  }

  function render(): void {
    const refs = panel.refs;
    if (refs === undefined) return;
    refs.list.textContent = "";
    rows = [];
    if (items === undefined) return;
    const found = env.search(items, refs.input.value);
    rows = found.slice(0, MAX_ROWS).map(item => ({ item, el: rowOf(item) }));
    refs.list.append(...rows.map(row => row.el));
    refs.note.textContent = env.note({ found: found.length, shown: rows.length, total: items.length });
    mark(0);
  }

  function build(close: () => void): { root: HTMLElement; refs: PickRefs } {
    const el = h("div", "review-panel prompt-search");
    el.dataset.role = role;
    el.setAttribute("role", "region");
    el.setAttribute("aria-label", copy.title);
    const head = h("div", "review-head");
    const title = h("h2", "review-title");
    title.textContent = copy.title;
    const back = h("button", "btn-secondary review-back");
    back.type = "button";
    back.dataset.role = `${role}-back`;
    back.textContent = COMMAND_COPY["transcript.reviewChanges"].back;
    back.addEventListener("click", close);
    head.append(title, back);
    const banner = createWaitingBanner(waiting);
    const input = h("input", "prompt-search-input") as HTMLInputElement;
    const list = h("div", "prompt-rows");
    list.id = allocateDomId("prompt-rows");
    list.setAttribute("role", "listbox");
    list.setAttribute("aria-label", copy.title);
    input.type = "text";
    input.placeholder = copy.placeholder;
    input.setAttribute("autocomplete", "off");
    input.setAttribute("role", "combobox");
    input.setAttribute("aria-label", copy.label);
    input.setAttribute("aria-expanded", "true");
    input.setAttribute("aria-controls", list.id);
    input.addEventListener("input", render);
    input.addEventListener("keydown", (event: KeyboardEvent) => {
      if (event.isComposing === true) return;
      const row = rows[active];
      if (event.key === "Enter" && row !== undefined) {
        event.preventDefault();
        choose(row.item);
        return;
      }
      // Home and End belong to the text.
      const next = event.key === "ArrowUp" || event.key === "ArrowDown" ? stepIndex(event.key, active, rows.length, { wrap: true }) : undefined;
      if (next === undefined) return;
      event.preventDefault();
      mark(next);
    });
    const note = h("p", "review-note");
    note.dataset.role = `${role}-note`;
    note.setAttribute("role", "status");
    const scroller = h("div", "review-scroll");
    scroller.append(list);
    const above = env.above?.();
    el.append(head, banner.el, ...(above === undefined ? [] : [above]), input, note, scroller);
    return { root: el, refs: { input, list, note, banner } };
  }

  panel = createOverlayPanel<PickRefs>({
    container,
    inert: env.transcript,
    ignoreImeOnEscape: true,
    build,
    onOpen: (refs) => { ask(refs); },
    onUnmount: () => {
      rows = [];
      items = undefined; // full texts are not kept behind a closed panel
    },
    restoreFocus: env.restoreFocus,
  });

  function open(): void {
    if (!panel.isOpen()) items = undefined;
    panel.open();
    panel.refs?.input.focus();
  }

  return {
    open,
    close: panel.close,
    isOpen: panel.isOpen,
    show(next) {
      if (!panel.isOpen()) return;
      items = next;
      render();
    },
    setConnectionLive(live) {
      const refs = panel.refs;
      if (refs === undefined || items !== undefined) return;
      if (live) ask(refs);
      else refs.note.textContent = NOT_CONNECTED;
    },
    setWaiting(next) {
      waiting = next;
      panel.refs?.banner.setWaiting(waiting);
    },
    dispose: panel.dispose,
  };
}
