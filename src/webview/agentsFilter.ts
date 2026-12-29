// The filter box above the agents and their sessions. Letters typed in the list
// below go into it, so nobody has to go there first.

import { h, toggleHidden } from "./dom.js";

type AgentsFilterTarget = {
  /** Show what has these words; false when nothing has them. */
  filter(query: string): boolean;
  /** Put the keyboard on the first entry that was found. */
  focusFirst(): void;
  /** Do what Enter does on that entry. */
  activateFirst(): void;
};

type AgentsFilter = {
  readonly root: HTMLElement;
  query(): string;
  set(query: string): void;
  /** The entries changed: filter them again. */
  apply(): void;
  /** Take the letters that are typed in the rows below `host`. */
  listen(host: HTMLElement): void;
};

export function createAgentsFilter(target: AgentsFilterTarget): AgentsFilter {
  const root = h("div", "agents-filter");
  root.dataset.role = "agents-filter";
  const input = h("input", "agents-filter-input");
  input.dataset.role = "agents-filter-input";
  input.type = "text";
  input.placeholder = "Filter agents and sessions";
  input.setAttribute("aria-label", "Filter agents and sessions");
  input.setAttribute("autocomplete", "off");
  input.setAttribute("spellcheck", "false");
  const none = h("p", "agents-filter-none");
  none.dataset.role = "agents-filter-none";
  none.setAttribute("role", "status");
  toggleHidden(none, true);
  root.append(input, none);

  function apply(): void {
    const found = target.filter(input.value.trim());
    none.textContent = found ? "" : "No entry has these words.";
    toggleHidden(none, found);
  }
  function set(query: string): void {
    if (input.value === query) return;
    input.value = query;
    apply();
  }

  input.addEventListener("input", apply);
  input.addEventListener("keydown", event => {
    if (event.isComposing) return;
    if (event.key === "Escape" && input.value !== "") set("");
    else if (event.key === "ArrowDown") target.focusFirst();
    else if (event.key === "Enter" && input.value.trim() !== "") target.activateFirst();
    else return;
    event.preventDefault();
    event.stopPropagation();
  });

  return {
    root, set, apply,
    query: () => input.value,
    listen(host) {
      host.addEventListener("keydown", event => {
        // Buttons and text fields inside a row keep their keys.
        const from = event.target as HTMLElement;
        if (event.defaultPrevented || (from.dataset.rowId === undefined && !from.classList.contains("agent-group-toggle"))) return;
        if (event.key === "Escape" && input.value !== "") set("");
        else if (event.key.length === 1 && event.key !== " " && !event.ctrlKey && !event.metaKey && !event.altKey) {
          input.focus();
          set(input.value + event.key);
        } else return;
        event.preventDefault();
        event.stopPropagation();
      });
    },
  };
}
