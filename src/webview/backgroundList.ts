// The background-work popover: what the agent still runs outside the turn. One
// instance per mounted chat, opened from either indicator (header line, status
// bar). Rows navigate; Stop is offered only where the host says it is.

import { BACKGROUND_KIND_LABELS } from "../presentation/backgroundText.js";
import { COMMAND_COPY, SHARED_TERMS } from "../presentation/commandCopy.js";
import { h } from "./dom.js";
import type { BackgroundItemView } from "../wire/protocol.js";

const HIDDEN_ROW_NOTE = "This item is hidden in the chat. Show tool calls in the View menu to see it.";
const EDGE = 8;

type BackgroundListPort = {
  /** The element the popover is mounted in; null while no chat is shown. */
  host(): HTMLElement | null;
  /** Open an item's timeline row and bring it into view; false when the row is not shown. */
  revealRow(rowId: string, terminalId?: string): boolean;
  openChild(childId: string): void;
  stop(rowId: string): void;
  /** The live indicator to return focus to: the bars rebuild their own. */
  openerFor(role: string): HTMLElement | null;
};

type BackgroundList = {
  toggle(opener: HTMLElement): void;
  update(items: readonly BackgroundItemView[]): void;
  close(restoreFocus?: boolean): void;
};

/** An indicator button; the text is the host's count. */
export function backgroundIndicator(role: string, text: string, onOpen: (opener: HTMLElement) => void): HTMLElement {
  const button = h("button", `${role} background-indicator`) as HTMLButtonElement;
  button.type = "button";
  button.dataset.role = role;
  button.title = COMMAND_COPY["panel.backgroundTasks"].tooltip;
  button.setAttribute("aria-haspopup", "dialog");
  button.textContent = text;
  button.addEventListener("click", () => onOpen(button));
  return button;
}

export function createBackgroundList(port: BackgroundListPort): BackgroundList {
  let items: readonly BackgroundItemView[] = [];
  let open: { root: HTMLElement; heading: HTMLElement; list: HTMLElement; note: HTMLElement; role: string } | undefined;

  function close(restoreFocus = false): void {
    if (open === undefined) return;
    const { root, role } = open;
    open = undefined;
    document.removeEventListener("pointerdown", onOutside, true);
    root.remove();
    if (restoreFocus) port.openerFor(role)?.focus();
  }

  function onOutside(event: Event): void {
    const target = event.target as Node | null;
    if (open === undefined || target === null || open.root.contains(target)) return;
    // The indicator's own click toggles; closing here would reopen it.
    if (port.openerFor(open.role)?.contains(target)) return;
    close();
  }

  function activate(item: BackgroundItemView): void {
    if (item.childId !== undefined) {
      close();
      port.openChild(item.childId);
      return;
    }
    if (item.rowId === undefined) return;
    if (port.revealRow(item.rowId, item.terminalId)) { close(true); return; }
    if (open !== undefined) open.note.textContent = HIDDEN_ROW_NOTE;
  }

  function buildRow(item: BackgroundItemView): HTMLElement {
    const row = h("li", "background-item");
    row.dataset.key = item.key;
    const opens = item.childId !== undefined || item.rowId !== undefined;
    const main = h(opens ? "button" : "div", "background-item-main");
    main.dataset.part = "main";
    const label = h("span", "background-item-label");
    label.textContent = item.label;
    label.title = item.label;
    const meta = h("span", "background-item-meta");
    meta.textContent = [BACKGROUND_KIND_LABELS[item.kind], item.status, ...(item.detail !== undefined ? [item.detail] : [])].join(" · ");
    main.append(label, meta);
    if (opens) {
      (main as HTMLButtonElement).type = "button";
      main.addEventListener("click", () => activate(item));
    }
    row.append(main);
    if (item.canStop === true && item.rowId !== undefined) {
      const rowId = item.rowId;
      const stop = h("button", "background-item-stop btn-secondary") as HTMLButtonElement;
      stop.type = "button";
      stop.dataset.part = "stop";
      stop.textContent = SHARED_TERMS.stop;
      stop.setAttribute("aria-label", SHARED_TERMS.stopAria.background({ label: item.label }));
      stop.addEventListener("click", () => port.stop(rowId));
      row.append(stop);
    }
    return row;
  }

  function render(): void {
    if (open === undefined) return;
    const { heading, list, root } = open;
    heading.textContent = SHARED_TERMS.counts.backgroundTasks({ count: items.length });
    // A live update must not take the keyboard position away.
    const active = document.activeElement as HTMLElement | null;
    const focused = active !== null && root.contains(active)
      ? { key: (active.parentElement as HTMLElement | null)?.dataset?.key, part: active.dataset.part }
      : undefined;
    list.replaceChildren(...items.map(buildRow));
    if (focused === undefined) return;
    const row = (Array.from(list.children) as HTMLElement[]).find((child) => child.dataset.key === focused.key);
    const parts = row === undefined ? [] : (Array.from(row.children) as HTMLElement[]);
    const target = parts.find((part) => part.dataset.part === focused.part) ?? parts[0];
    if (target !== undefined && target.tagName.toLowerCase() === "button") target.focus();
    else root.focus();
  }

  /** Fixed to the indicator, on whichever side of it has more room. */
  function place(root: HTMLElement, opener: HTMLElement): void {
    const rect = opener.getBoundingClientRect();
    const below = window.innerHeight - rect.bottom;
    if (below >= rect.top) root.style.top = `${rect.bottom + 4}px`;
    else root.style.bottom = `${window.innerHeight - rect.top + 4}px`;
    root.style.maxHeight = `${Math.max(120, Math.max(below, rect.top) - 4 - EDGE)}px`;
    const own = root.getBoundingClientRect();
    const left = Math.min(rect.left, window.innerWidth - (own.right - own.left) - EDGE);
    root.style.left = `${Math.max(EDGE, left)}px`;
  }

  return {
    close,
    toggle(opener) {
      const role = opener.dataset.role ?? "";
      const wasOpen = open !== undefined && open.root.isConnected !== false && open.role === role;
      close(wasOpen);
      const host = port.host();
      if (wasOpen || host === null || items.length === 0) return;
      const root = h("div", "background-list");
      root.dataset.role = "background-list";
      root.setAttribute("role", "dialog");
      root.setAttribute("aria-label", COMMAND_COPY["panel.backgroundTasks"].label);
      root.setAttribute("tabindex", "-1");
      const heading = h("div", "background-list-heading");
      const list = h("ul", "background-list-items");
      const note = h("div", "background-list-note");
      note.setAttribute("role", "status");
      root.append(heading, list, note);
      root.addEventListener("keydown", (event) => {
        if (event.key !== "Escape") return;
        event.preventDefault();
        event.stopPropagation(); // consumed here, never the turn
        close(true);
      });
      open = { root, heading, list, note, role };
      host.appendChild(root);
      render();
      place(root, opener);
      document.addEventListener("pointerdown", onOutside, true);
      root.focus();
    },
    update(next) {
      const hadFocus = open !== undefined && open.root.contains(document.activeElement);
      items = next;
      if (open === undefined) return;
      if (items.length === 0 || open.root.isConnected === false) close(hadFocus);
      else render();
    },
  };
}
