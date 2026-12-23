// A keyboard list that draws only the rows that fit. The host says how tall it
// may be, so the same list works in a pane and in an overlay.

import { decodePrintableKey, matchesKey, truncateToWidth, visibleWidth, type Component, type Focusable, type TuiMouseEvent, type TuiMouseEventResult } from "@earendil-works/pi-tui";
import { filterTokens, matchesTokens } from "../../presentation/textFilter.js";
import { cleanLine } from "../sanitize.js";
import type { Theme } from "../theme.js";

export type ListRow = {
  readonly id: string;
  /** Cleaned text. */
  readonly label: string;
  /** Right-aligned state, already styled; `markWidth` cells wide. */
  readonly mark?: string;
  /** A dim second line. */
  readonly detail?: string;
  /** The mark is a switch: a click on it or Ctrl+F reports it. */
  readonly toggles?: boolean;
};

export type ListViewOptions = {
  theme: Theme;
  title: string;
  empty: string | (() => string);
  height(): number;
  onOpen(id: string): void;
  onToggle?(id: string): void;
  /** Lines below the title. */
  note?(width: number): readonly string[];
  /** Letters filter the rows. A function finds the rows itself. */
  filter?: true | ((query: string) => readonly ListRow[]);
};

/** What a key or a paste adds to the filter. */
function typed(data: string): string {
  if (data.startsWith("\x1b[200~")) return cleanLine(data.slice(6).replace("\x1b[201~", ""));
  const text = decodePrintableKey(data) ?? data;
  return /[\x00-\x1f\x7f-\x9f]/.test(text) ? "" : text;
}

export class ListView implements Component, Focusable {
  focused = false;
  /** Page keys move this list, not the transcript behind it. */
  readonly capturesViewportInput = true;
  /** Everything, and what the filter leaves of it. */
  private all: readonly ListRow[] = [];
  private rows: readonly ListRow[] = [];
  private query = "";
  private width = 0;
  private selected: string | undefined;
  private current: string | undefined;
  private top = 0;
  /** Row id per rendered line, for the mouse. */
  private lineIds: (string | undefined)[] = [];

  constructor(private readonly options: ListViewOptions) {}

  /** `current` is the open entry; the selection follows it until the user moves. */
  setRows(rows: readonly ListRow[], current?: string): void {
    const previous = this.index();
    if (current !== this.current) this.selected = current;
    this.current = current;
    this.all = rows;
    this.rows = this.filtered();
    if (!this.rows.some(row => row.id === this.selected)) {
      this.selected = this.rows[Math.min(Math.max(previous, 0), this.rows.length - 1)]?.id;
    }
  }

  private filtered(): readonly ListRow[] {
    const { filter } = this.options;
    if (filter === undefined || this.query.trim() === "") return this.all;
    if (filter !== true) return filter(this.query);
    const tokens = filterTokens(this.query);
    return this.all.filter(row => matchesTokens([row.label, row.detail ?? ""], tokens));
  }

  /** Is this key part of the filter? Then the first match is selected. */
  private edit(data: string): void {
    if (this.options.filter === undefined) return;
    const next = matchesKey(data, "backspace") ? [...this.query].slice(0, -1).join("") : matchesKey(data, "ctrl+u") ? "" : this.query + typed(data);
    if (next === this.query) return;
    this.query = next;
    this.rows = this.filtered();
    this.selected = this.rows[0]?.id;
  }

  private toggle(id: string | undefined): boolean {
    if (id === undefined || this.options.onToggle === undefined || this.rows.find(row => row.id === id)?.toggles !== true) return false;
    this.options.onToggle(id);
    return true;
  }

  selectedId(): string | undefined { return this.selected; }

  private index(): number { return this.rows.findIndex(row => row.id === this.selected); }

  private move(to: number): void {
    this.selected = this.rows[Math.min(Math.max(to, 0), this.rows.length - 1)]?.id;
  }

  handleInput(data: string): void {
    const at = this.index();
    const page = Math.max(1, Math.floor((this.options.height() - 1) / this.rowHeight()));
    if (matchesKey(data, "up")) this.move(at - 1);
    else if (matchesKey(data, "down")) this.move(at + 1);
    else if (matchesKey(data, "pageUp")) this.move(at - page);
    else if (matchesKey(data, "pageDown")) this.move(at + page);
    else if (matchesKey(data, "home")) this.move(0);
    else if (matchesKey(data, "end")) this.move(this.rows.length - 1);
    else if (matchesKey(data, "enter")) { if (this.selected !== undefined) this.options.onOpen(this.selected); }
    else if (!matchesKey(data, "ctrl+f") || !this.toggle(this.selected)) this.edit(data);
  }

  handleMouse(event: TuiMouseEvent): TuiMouseEventResult | undefined {
    if (event.type === "wheel") {
      this.move(this.index() + Math.sign(event.wheelDelta ?? 0));
      return { handled: true };
    }
    if (event.type !== "click" || event.button !== "left") return undefined;
    const id = this.lineIds[event.y];
    if (id === undefined) return undefined;
    this.selected = id;
    // The mark is one cell at the right edge; its neighbour is easy to hit.
    if (event.x >= this.width - 2 && this.lineIds[event.y - 1] !== id && this.toggle(id)) return { handled: true };
    // Opening decides where the keys go next, so the list does not take them.
    this.options.onOpen(id);
    return { handled: true };
  }

  invalidate(): void {}

  private rowHeight(): number { return this.rows.some(row => row.detail !== undefined) ? 2 : 1; }

  render(width: number): string[] {
    const { theme, title } = this.options;
    const empty = typeof this.options.empty === "string" ? this.options.empty : this.options.empty();
    this.width = width;
    const height = Math.max(1, this.options.height());
    const heading = truncateToWidth(title, width);
    const lines = [this.focused ? theme.bold(theme.accent(heading)) : theme.bold(heading)];
    this.lineIds = [undefined];
    for (const line of this.options.note?.(width) ?? []) {
      lines.push(line);
      this.lineIds.push(undefined);
    }
    if (this.query !== "") {
      lines.push(truncateToWidth(`Filter: ${this.query}${theme.reverse(" ")}`, width));
      this.lineIds.push(undefined);
    }
    if (this.rows.length === 0) lines.push(theme.dim(truncateToWidth(this.query === "" ? empty : "No entry has these words.", width)));
    const rowHeight = this.rowHeight();
    const fit = Math.max(1, Math.floor((height - lines.length) / rowHeight));
    const at = Math.max(0, this.index());
    this.top = Math.min(Math.max(this.top, at - fit + 1, 0), at, Math.max(0, this.rows.length - fit));
    for (const row of this.rows.slice(this.top, this.top + fit)) {
      const mark = row.mark ?? "";
      const markWidth = mark === "" ? 0 : visibleWidth(mark) + 1;
      // `>` marks the open entry and reverse the selection: neither is colour only.
      const lead = row.id === this.current ? "> " : "  ";
      const room = Math.max(1, width - lead.length - markWidth);
      const label = truncateToWidth(row.label, room, "…", true);
      const selected = row.id === this.selected && this.focused;
      lines.push(`${selected ? theme.reverse(lead + label) : lead + label}${mark === "" ? "" : ` ${mark}`}`);
      this.lineIds.push(row.id);
      if (rowHeight === 2) {
        lines.push(theme.dim(truncateToWidth(`  ${row.detail ?? ""}`, width)));
        this.lineIds.push(row.id);
      }
    }
    return lines.slice(0, height).map(line => truncateToWidth(line, width));
  }
}
