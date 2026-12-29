// Shared popup listbox for composer suggestions: the slash-command and
// file-reference popups share the aria listbox, option row markup and arrow
// step. Leaf module: no vscode, no node imports.

import { h } from "./dom.js";
import { createPopupState, stepIndex, type PopupState } from "./keyNav.js";

export type ListboxAnchor = { parent: HTMLElement; ref: HTMLElement | null };

export type ListboxPopupOptions<T> = {
  /** The popup's data-role. */
  role: string;
  ariaLabel: string;
  /** Prefix of each row id; the row index is appended. */
  idPrefix: string;
  /** The input whose combobox ARIA attributes track the popup. */
  input(): HTMLElement | undefined;
  /** Where to insert the popup; null skips it (or mounts after the input). */
  anchor(): ListboxAnchor | null;
  /** Mount after the input when anchor() is null; otherwise skip mounting. */
  afterInputWhenUnanchored?: boolean;
  /** Row content, without the shared option wrapper. */
  row(item: T, index: number): readonly Node[];
  /** Content shown when there are no items. */
  empty?(): Node | undefined;
  /** A row was chosen. */
  choose(item: T, index: number): void;
  /** Rows carry aria-selected (file references); slash relies on the active class. */
  ariaSelected?: boolean;
  /** The popup went from absent to present. */
  onOpened?(): void;
  /** The popup went from present to absent. */
  onClosed?(): void;
};

export type ListboxPopup<T> = {
  readonly open: boolean;
  /** Show the items with the active row, replacing the popup element. */
  show(items: readonly T[], active: number): void;
  /** Remove the popup and close the input's ARIA state. */
  hide(): void;
};

/** The wrapped arrow step both composer listboxes use. */
export function stepListboxKey(key: string, active: number, length: number): number | undefined {
  if (key !== "ArrowDown" && key !== "ArrowUp") return undefined;
  return stepIndex(key, active, length, { wrap: true });
}

export function createListboxPopup<T>(opts: ListboxPopupOptions<T>): ListboxPopup<T> {
  let popup: HTMLElement | undefined;
  let stateInput: HTMLElement | undefined;
  let state: PopupState | undefined;

  function stateFor(input: HTMLElement | undefined): PopupState | undefined {
    if (input === undefined) return undefined;
    if (state === undefined || stateInput !== input) {
      stateInput = input;
      state = createPopupState({ input, closed: "remove" });
    }
    return state;
  }

  function build(items: readonly T[], active: number): HTMLElement {
    const el = h("div");
    el.dataset.role = opts.role;
    el.setAttribute("role", "listbox");
    el.setAttribute("aria-label", opts.ariaLabel);
    if (items.length === 0) {
      const empty = opts.empty?.();
      if (empty !== undefined) el.appendChild(empty);
    }
    for (const [index, item] of items.entries()) {
      const row = h("div", index === active ? "slash-opt active" : "slash-opt");
      row.id = `${opts.idPrefix}-${index}`;
      row.setAttribute("role", "option");
      if (opts.ariaSelected === true) row.setAttribute("aria-selected", String(index === active));
      row.append(...opts.row(item, index));
      row.addEventListener("mousedown", (event: Event) => event.preventDefault()); // the message keeps the focus
      row.addEventListener("click", () => opts.choose(item, index));
      el.appendChild(row);
    }
    return el;
  }

  function show(items: readonly T[], active: number): void {
    const opened = popup === undefined;
    popup?.remove();
    const el = build(items, active);
    const anchor = opts.anchor();
    if (anchor !== null) anchor.parent.insertBefore(el, anchor.ref);
    else if (opts.afterInputWhenUnanchored === true) {
      const input = opts.input();
      if (input === undefined) return;
      input.after(el);
    } else {
      return;
    }
    popup = el;
    const state = stateFor(opts.input());
    state?.setOpen(true);
    state?.setActive(items.length > 0 ? `${opts.idPrefix}-${active}` : undefined);
    if (opened) opts.onOpened?.();
    if (items.length > 0) el.children[active]?.scrollIntoView?.({ block: "nearest" });
  }

  function hide(): void {
    if (popup === undefined) return;
    popup.remove();
    popup = undefined;
    stateFor(opts.input())?.setOpen(false);
    opts.onClosed?.();
  }

  return {
    get open() { return popup !== undefined; },
    show,
    hide,
  };
}
