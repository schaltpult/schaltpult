// A searchable list over the transcript: the user picks one text for the
// message box. "Search earlier messages" and "Saved prompts" are both this.
// It uses the frame of the review panel (styles and the covered transcript).

import { allocateDomId } from "./domId.js";
import { h } from "./dom.js";
import { isImeComposing } from "./ime.js";
import { stepIndex } from "./keyNav.js";
import { createWaitingBanner, type WaitingBanner } from "./waitingBanner.js";

/** More rows than this help nobody; typing narrows them. */
const MAX_ROWS = 100;
const NOT_CONNECTED = "Not connected to the server.";

export type PickPanelEnv<T> = {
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

export function createPickPanel<T>(container: HTMLElement, env: PickPanelEnv<T>): PickPanel<T> {
  const { role, copy } = env;
  let root: HTMLElement | undefined;
  let refs: { input: HTMLInputElement; list: HTMLElement; note: HTMLElement; banner: WaitingBanner } | undefined;
  let items: readonly T[] | undefined;
  let waiting = false;
  let rows: { item: T; el: HTMLElement }[] = [];
  let active = 0;

  function mark(next: number): void {
    rows[active]?.el.setAttribute("aria-selected", "false");
    active = next;
    const row = rows[active];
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
    unmount();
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

  function ask(): void {
    if (refs === undefined) return;
    refs.note.textContent = env.request() ? copy.loading : NOT_CONNECTED;
  }

  function render(): void {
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

  function build(): HTMLElement {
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
    back.textContent = "Back to chat";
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
    el.addEventListener("keydown", (event: KeyboardEvent) => {
      if (event.key !== "Escape" || isImeComposing(event)) return;
      event.preventDefault();
      event.stopPropagation(); // not also "stop the agent"
      close();
    });
    refs = { input, list, note, banner };
    return el;
  }

  function open(): void {
    if (root === undefined) {
      items = undefined;
      root = build();
      container.append(root);
      env.transcript.setAttribute("inert", "");
      ask();
    }
    refs?.input.focus();
  }

  function unmount(): void {
    if (root === undefined) return;
    root.remove();
    root = undefined;
    refs = undefined;
    rows = [];
    items = undefined; // full texts are not kept behind a closed panel
    env.transcript.removeAttribute("inert");
  }

  function close(): void {
    if (root === undefined) return;
    unmount();
    env.restoreFocus();
  }

  return {
    open, close,
    isOpen: () => root !== undefined,
    show(next) {
      if (root === undefined) return;
      items = next;
      render();
    },
    setConnectionLive(live) {
      if (root === undefined || items !== undefined) return;
      if (live) ask();
      else refs!.note.textContent = NOT_CONNECTED;
    },
    setWaiting(next) {
      waiting = next;
      refs?.banner.setWaiting(waiting);
    },
    dispose: unmount,
  };
}
