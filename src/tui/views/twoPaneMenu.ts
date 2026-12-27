// A menu with two levels in view at once: the left pane selects a group and
// the right pane shows its entries. Typing filters the whole menu, one list.

import { matchesKey, truncateToWidth, type Component, type Focusable, type TuiMouseEvent, type TuiMouseEventResult } from "@earendil-works/pi-tui";
import type { Theme } from "../theme.js";
import { ListView, type ListRow } from "./listView.js";

export type TwoPanePane = {
  readonly id: string;
  readonly label: string;
  readonly mark?: string;
  readonly rows: readonly ListRow[];
};

export type TwoPaneOptions = {
  readonly theme: Theme;
  readonly title: string;
  scrollbars(): boolean;
  /** The whole body, the title line included. */
  height(): number;
  panes(): readonly TwoPanePane[];
  onOpenPane(paneId: string, entryId: string): void;
  onTogglePane?(paneId: string, entryId: string): void;
  onMenuPane?(paneId: string, entryId: string, at?: { readonly x: number; readonly y: number }): void;
  searchRows(): readonly ListRow[];
  onSearchOpen(id: string): void;
  onSearchToggle?(id: string): void;
  onSearchMenu?(id: string, at?: { readonly x: number; readonly y: number }): void;
};

const DIVIDER_WIDTH = 3;
const LIST_KEYS = ["up", "down", "pageUp", "pageDown", "home", "end"] as const;

export class TwoPaneMenu implements Component, Focusable {
  private readonly left: ListView;
  private readonly right: ListView;
  private readonly results: ListView;
  private active: "left" | "right" = "left";
  private paneId: string | undefined;
  private onFocus = false;

  constructor(private readonly options: TwoPaneOptions) {
    const { theme } = options;
    const bodyHeight = (): number => Math.max(1, options.height() - 1);
    this.left = new ListView({
      theme, scrollbars: options.scrollbars, title: "", empty: "", height: bodyHeight,
      onOpen: () => { this.sync(); },
    });
    this.right = new ListView({
      theme, scrollbars: options.scrollbars, title: "", empty: "", height: bodyHeight,
      onOpen: id => { if (this.paneId !== undefined) options.onOpenPane(this.paneId, id); },
      ...(options.onTogglePane === undefined ? {} : { onToggle: (id: string) => { if (this.paneId !== undefined) options.onTogglePane!(this.paneId, id); } }),
      ...(options.onMenuPane === undefined ? {} : { onMenu: (id: string, at?: { readonly x: number; readonly y: number }) => { if (this.paneId !== undefined) options.onMenuPane!(this.paneId, id, at); } }),
    });
    this.results = new ListView({
      theme, scrollbars: options.scrollbars, title: "", empty: "", height: bodyHeight,
      filter: { all: () => options.searchRows() },
      onOpen: id => options.onSearchOpen(id),
      ...(options.onSearchToggle === undefined ? {} : { onToggle: (id: string) => options.onSearchToggle!(id) }),
      ...(options.onSearchMenu === undefined ? {} : { onMenu: (id: string, at?: { readonly x: number; readonly y: number }) => options.onSearchMenu!(id, at) }),
    });
    this.refresh();
  }

  get focused(): boolean { return this.onFocus; }
  set focused(value: boolean) { this.onFocus = value; this.applyFocus(); }

  invalidate(): void {
    this.left.invalidate();
    this.right.invalidate();
    this.results.invalidate();
  }

  /** Re-read the panes and the entries of the chosen one. */
  refresh(): void {
    const panes = this.options.panes();
    this.left.setRows(panes.map(pane => ({
      id: pane.id, label: pane.label,
      ...(pane.mark === undefined || pane.mark === "" ? {} : { mark: pane.mark }),
    })));
    this.sync(panes);
    if (this.query() !== "") this.results.setRows([]);
    this.applyFocus();
  }

  search(query: string): void {
    if (query === "") return;
    this.results.search(query);
    this.applyFocus();
  }

  openRowMenu(): void {
    if (this.query() !== "") this.results.openRowMenu();
    else if (this.active === "right") this.right.openRowMenu();
    else this.left.openRowMenu();
  }

  private query(): string { return this.results.place().query; }

  private sync(panes = this.options.panes()): void {
    const pane = panes.find(entry => entry.id === this.left.selectedId()) ?? panes[0];
    if (pane === undefined) {
      this.paneId = undefined;
      this.right.setRows([]);
      return;
    }
    if (pane.id !== this.paneId) {
      this.paneId = pane.id;
      this.right.restore({ selected: undefined, top: 0, detached: false, query: "" });
    }
    this.right.setRows(pane.rows);
  }

  private focusRight(): void {
    this.sync();
    this.active = "right";
    this.applyFocus();
  }

  private applyFocus(): void {
    this.left.focused = this.onFocus;
    this.right.focused = this.onFocus && this.active === "right";
    this.results.focused = this.onFocus;
  }

  handleInput(data: string): void {
    if (this.query() !== "") {
      this.results.handleInput(data);
      return;
    }
    if (matchesKey(data, "tab")) {
      this.active = this.active === "left" ? "right" : "left";
      this.applyFocus();
      return;
    }
    if (matchesKey(data, "right")) { this.focusRight(); return; }
    if (matchesKey(data, "left")) { this.active = "left"; this.applyFocus(); return; }
    if (this.active === "left") {
      if (matchesKey(data, "enter")) { this.focusRight(); return; }
      if (LIST_KEYS.some(key => matchesKey(data, key))) {
        this.left.handleInput(data);
        this.sync();
        this.applyFocus();
        return;
      }
    } else if (matchesKey(data, "enter") || matchesKey(data, "ctrl+f") || LIST_KEYS.some(key => matchesKey(data, key))) {
      this.right.handleInput(data);
      return;
    }
    this.results.handleInput(data);
  }

  handleMouse(event: TuiMouseEvent): TuiMouseEventResult | undefined {
    const y = event.y - 1;
    if (y < 0) return undefined;
    if (this.query() !== "") {
      return this.results.handleMouse({ ...event, y, width: event.width });
    }
    const { leftWidth, rightWidth } = this.columns(event.width);
    if (event.x < leftWidth) {
      if (event.type === "click" || event.type === "press") this.active = "left";
      this.applyFocus();
      const result = this.left.handleMouse({ ...event, y, width: leftWidth });
      this.sync();
      return result;
    }
    if (event.x < leftWidth + DIVIDER_WIDTH) return undefined;
    if (event.type === "click" || event.type === "press") this.active = "right";
    this.applyFocus();
    return this.right.handleMouse({ ...event, x: event.x - leftWidth - DIVIDER_WIDTH, y, width: rightWidth });
  }

  private columns(width: number): { leftWidth: number; rightWidth: number } {
    const wanted = Math.max(14, Math.min(30, Math.round(width * 0.34)));
    const leftWidth = Math.min(wanted, Math.max(10, width - DIVIDER_WIDTH - 16));
    return { leftWidth, rightWidth: Math.max(1, width - leftWidth - DIVIDER_WIDTH) };
  }

  render(width: number): string[] {
    const { theme } = this.options;
    const heading = truncateToWidth(this.options.title, width);
    const lines = [this.onFocus ? theme.bold(theme.accent(heading)) : theme.bold(heading)];
    if (this.query() !== "") return [...lines, ...this.results.render(width)];
    const { leftWidth, rightWidth } = this.columns(width);
    const left = this.left.render(leftWidth);
    const right = this.right.render(rightWidth);
    const divider = ` ${theme.border("│")} `;
    for (let index = 0; index < Math.max(left.length, right.length); index++) {
      const leftLine = index < left.length ? truncateToWidth(left[index]!, leftWidth, "…", true) : " ".repeat(leftWidth);
      lines.push(`${leftLine}${divider}${index < right.length ? right[index]! : ""}`);
    }
    return lines;
  }
}
