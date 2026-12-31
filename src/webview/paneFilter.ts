// The filter box above the rows of a pane: agents with their sessions, or
// chats. Letters typed in the rows go into it, so nobody has to go there first.

import { COMMAND_COPY } from "../presentation/commandCopy.js";
import { h, toggleHidden } from "./dom.js";

type PaneFilterTarget = {
  /** Show what has these words; false when nothing has them. */
  filter(query: string): boolean;
  /** Put the keyboard on the first entry that was found. */
  focusFirst(): void;
  /** Do what Enter does on that entry. */
  activateFirst(): void;
  /** Is this a row? Buttons and text fields inside a row keep their keys. */
  isRow(element: HTMLElement): boolean;
};

type PaneFilterOptions = {
  readonly name: "agents.filter" | "chat.filter";
  /** The button that shows the box. Without one the box is always there. */
  readonly toggle?: {
    readonly button: HTMLElement;
    /** The box came or went. */
    changed(open: boolean): void;
  };
};

export type PaneFilter = {
  readonly root: HTMLElement;
  query(): string;
  /** Any words open the box: a shortened list never looks like all of it. */
  set(query: string): void;
  isOpen(): boolean;
  /** Clear it and take the box away. */
  close(): void;
  /** The entries changed: filter them again. */
  apply(): void;
  /** Take the letters that are typed in the rows below `host`. */
  listen(host: HTMLElement): void;
};

const NOTHING_FOUND = {
  "agents.filter": "No entry has these words.",
  "chat.filter": "No chat has these words.",
};

export function createPaneFilter(target: PaneFilterTarget, options: PaneFilterOptions): PaneFilter {
  const { toggle } = options;
  const label = COMMAND_COPY[options.name].label;
  const root = h("div", "pane-filter");
  root.dataset.role = "pane-filter";
  const input = h("input", "pane-filter-input");
  input.dataset.role = "pane-filter-input";
  input.type = "text";
  input.placeholder = label;
  input.setAttribute("aria-label", label);
  input.setAttribute("autocomplete", "off");
  input.setAttribute("spellcheck", "false");
  const none = h("p", "pane-filter-none");
  none.dataset.role = "pane-filter-none";
  none.setAttribute("role", "status");
  toggleHidden(none, true);
  root.append(input, none);
  let open = toggle === undefined;
  toggleHidden(root, !open);
  toggle?.button.setAttribute("aria-expanded", "false");

  function show(on: boolean): void {
    if (toggle === undefined || open === on) return;
    open = on;
    toggleHidden(root, !on);
    toggle.button.setAttribute("aria-expanded", String(on));
    toggle.changed(on);
  }
  function apply(): void {
    const found = target.filter(input.value.trim());
    none.textContent = found ? "" : NOTHING_FOUND[options.name];
    toggleHidden(none, found);
  }
  function set(query: string): void {
    if (input.value === query) return;
    if (query !== "") show(true);
    input.value = query;
    apply();
  }
  function close(): void {
    set("");
    show(false);
  }
  /** Escape clears the words first, then takes the box away. */
  function escape(): boolean {
    if (input.value !== "") set("");
    else if (toggle !== undefined && open) {
      const typing = document.activeElement === input;
      close();
      if (typing) toggle.button.focus();
    } else return false;
    return true;
  }

  toggle?.button.addEventListener("click", () => {
    if (open) return close();
    show(true);
    input.focus();
  });
  input.addEventListener("input", apply);
  input.addEventListener("keydown", event => {
    if (event.isComposing) return;
    if (event.key === "Escape") {
      if (!escape()) return;
    } else if (event.key === "ArrowDown") target.focusFirst();
    else if (event.key === "Enter" && input.value.trim() !== "") target.activateFirst();
    else return;
    event.preventDefault();
    event.stopPropagation();
  });

  return {
    root, set, apply, close,
    query: () => input.value,
    isOpen: () => open,
    listen(host) {
      host.addEventListener("keydown", event => {
        if (event.defaultPrevented || !target.isRow(event.target as HTMLElement)) return;
        if (event.key === "Escape") {
          if (!escape()) return;
        } else if (event.key.length === 1 && event.key !== " " && !event.ctrlKey && !event.metaKey && !event.altKey) {
          show(true);
          input.focus();
          set(input.value + event.key);
        } else return;
        event.preventDefault();
        event.stopPropagation();
      });
    },
  };
}
