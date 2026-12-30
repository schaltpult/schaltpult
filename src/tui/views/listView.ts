// A keyboard list that draws only the rows that fit. The host says how tall it
// may be, so the same list works in a pane and in an overlay.

import { clickOf } from "./quickClick.js";
import { stripVTControlCharacters } from "node:util";
import { decodePrintableKey, matchesKey, truncateToWidth, visibleWidth, type Component, type Focusable, type TuiMouseEvent, type TuiMouseEventResult } from "@earendil-works/pi-tui";
import { filterTokens, matchesTokens } from "../../presentation/textFilter.js";
import { filterTree } from "../../presentation/treeFilter.js";
import { foldSign } from "../foldSign.js";
import { cleanLine } from "../sanitize.js";
import type { Theme } from "../theme.js";
import { Scrollbar } from "./scrollbar.js";

export type ListRow = {
  readonly id: string;
  /** Cleaned text. */
  readonly label: string;
  /** Extra words the filter finds without showing them. */
  readonly keywords?: string;
  /** Right-aligned state, already styled; `markWidth` cells wide. */
  readonly mark?: string;
  /** A dim second line. */
  readonly detail?: string;
  /** An empty line before it. It belongs to no row: a click on it does nothing. */
  readonly gap?: boolean;
  /** The mark is a switch: a click on it or Ctrl+F reports it. */
  readonly toggles?: boolean;
  /** For the filter "tree": the row belongs to the last row before it with a
   * lower level. */
  readonly level?: number;
  /** Stays in the filter "tree": what it stands for is not in the list yet. */
  readonly unlisted?: boolean;
};

/** Cells before a label. */
const LEAD = 2;

type RowLine = { readonly row: ListRow; readonly part: "gap" | "label" | "detail" };

export type ListPlace = { readonly selected: string | undefined; readonly top: number; readonly detached: boolean; readonly query: string };

/** A heading above the rows that folds them away. Its own focus position is
 * not a row: filtering, paging and setRows leave it alone. */
export type ListHeading = {
  /** Cleaned text, without the fold sign. */
  label(): string;
  folded(): boolean;
  onToggle(): void;
  /** False: no heading line and no focus position. */
  shown?(): boolean;
};

type ListViewOptions = {
  theme: Theme;
  title: string | (() => string);
  /** A foldable heading above the rows, below title, notes and filter. */
  heading?: ListHeading;
  empty: string | (() => string);
  height(): number;
  /** Whether a list that is longer than its place has a scrollbar. */
  scrollbars(): boolean;
  /** No empty lines, and the detail beside the label where both fit. */
  dense?(): boolean;
  onOpen(id: string): void;
  onToggle?(id: string): void;
  /** A right click on a row, or the key for its menu (then without a place). */
  onMenu?(id: string, at?: { readonly x: number; readonly y: number }): void;
  /** Lines below the title. */
  note?(width: number): readonly string[];
  /** Letters filter the rows. "tree" also finds words of the rows above an
   * entry and keeps those rows; with `all` it also finds rows that are folded
   * away. A function finds the rows itself. */
  filter?: true | "tree" | { all(): readonly ListRow[] } | ((query: string) => readonly ListRow[]);
};

/** What a key or a paste adds to the filter. */
function typed(data: string): string {
  if (data.startsWith("\x1b[200~")) return cleanLine(data.slice(6).replace("\x1b[201~", ""));
  const text = decodePrintableKey(data) ?? data;
  return /[\x00-\x1f\x7f-\x9f]/.test(text) ? "" : text;
}

function foundInTree(all: readonly ListRow[], query: string): { readonly rows: readonly ListRow[]; readonly first: string | undefined } {
  const { shown, first } = filterTree(all.map(row => ({ level: row.level ?? 0, words: `${stripVTControlCharacters(row.label)}${row.keywords === undefined ? "" : ` ${row.keywords}`}`, unlisted: row.unlisted })), filterTokens(query));
  const rows = all.filter((_, at) => shown[at]);
  return { rows, first: (first === undefined ? rows[0] : all[first])?.id };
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
  /** The focus position is the heading, not a row. */
  private onHeading = false;
  /** The first line in view, counted over the lines of all rows. */
  private top = 0;
  /** The wheel moved the view away from the selection, until a key or another
   * open entry brings it back. */
  private detached = false;
  /** Row id per rendered line, for the mouse. */
  private lineIds: (string | undefined)[] = [];
  /** The rendered lines that have the label and the mark of a row. */
  private labelLines = new Set<number>();
  /** The rendered line of the heading, for the mouse. */
  private headingLine: number | undefined;

  private readonly bar: Scrollbar;

  constructor(private readonly options: ListViewOptions) { this.bar = new Scrollbar(options.theme, options.scrollbars); }

  /** `current` is the open entry; the selection follows it until the user moves. */
  setRows(rows: readonly ListRow[], current?: string): void {
    const previous = this.index();
    if (current !== this.current) {
      this.selected = current;
      this.detached = false;
    }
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
    if (filter === "tree") return foundInTree(this.all, this.query).rows;
    if (typeof filter === "object") return foundInTree(filter.all(), this.query).rows;
    if (filter !== true) return filter(this.query);
    const tokens = filterTokens(this.query);
    return this.all.filter(row => matchesTokens([row.label, row.detail ?? "", row.keywords ?? ""], tokens));
  }

  /** Is this key part of the filter? Then the first match is selected. */
  private edit(data: string): void {
    if (this.options.filter === undefined) return;
    const next = matchesKey(data, "backspace") ? [...this.query].slice(0, -1).join("") : matchesKey(data, "ctrl+u") ? "" : this.query + typed(data);
    if (next === this.query) return;
    this.detached = false;
    this.query = next;
    this.rows = this.filtered();
    const { filter } = this.options;
    if (filter !== "tree" && typeof filter !== "object") this.selected = this.rows[0]?.id;
    // Without a filter the entry that was found stays selected.
    else if (next.trim() !== "") this.selected = foundInTree(filter === "tree" ? this.all : filter.all(), next).first;
  }

  /** Filter as if the user had typed `query`. */
  search(query: string): void { this.edit(query); }

  /** Show everything again; false when nothing was filtered. */
  clearFilter(): boolean {
    if (this.query === "") return false;
    this.query = "";
    this.detached = false;
    this.rows = this.filtered();
    return true;
  }

  private toggle(id: string | undefined): boolean {
    if (id === undefined || this.options.onToggle === undefined || this.rows.find(row => row.id === id)?.toggles !== true) return false;
    this.options.onToggle(id);
    return true;
  }

  /** Where the user was in the list, for the list that takes its place. */
  place(): ListPlace { return { selected: this.selected, top: this.top, detached: this.detached, query: this.query }; }
  /** Before the first rows. */
  restore({ selected, top, detached, query }: ListPlace): void {
    this.query = query;
    this.selected = selected;
    this.top = top;
    this.detached = detached;
  }

  /** The menu of the selected row. */
  openRowMenu(): void { if (this.selected !== undefined) this.options.onMenu?.(this.selected); }

  selectedId(): string | undefined { return this.selected; }

  private index(): number { return this.rows.findIndex(row => row.id === this.selected); }

  private move(to: number): void {
    this.onHeading = false;
    this.detached = false;
    this.selected = this.rows[Math.min(Math.max(to, 0), this.rows.length - 1)]?.id;
  }

  private headingShown(): boolean { return this.options.heading !== undefined && (this.options.heading.shown?.() ?? true); }
  private headingFolded(): boolean { return this.headingShown() && this.options.heading!.folded(); }
  private atHeading(): boolean { return this.headingShown() && (this.onHeading || this.headingFolded()); }

  /** Would `data` change the filter? Then a folded heading unfolds first. */
  private edits(data: string): boolean {
    if (this.options.filter === undefined) return false;
    return matchesKey(data, "backspace") || matchesKey(data, "ctrl+u") || typed(data) !== "";
  }

  handleInput(data: string): void {
    const at = this.index();
    const onHeading = this.atHeading();
    const heading = this.options.heading;
    if (matchesKey(data, "up")) {
      if (onHeading) return;
      if (at <= 0 && this.headingShown()) { this.onHeading = true; this.detached = false; return; }
      this.move(at - 1);
    } else if (matchesKey(data, "down")) {
      if (onHeading) {
        if (!this.headingFolded() && this.rows.length > 0) { this.onHeading = false; this.move(0); }
        return;
      }
      this.move(at + 1);
    } else if (matchesKey(data, "pageUp")) { if (!onHeading) this.move(this.pageFrom(at, -1)); }
    else if (matchesKey(data, "pageDown")) { if (!onHeading) this.move(this.pageFrom(at, 1)); }
    else if (matchesKey(data, "home")) { if (!onHeading) this.move(0); }
    else if (matchesKey(data, "end")) { if (!onHeading) this.move(this.rows.length - 1); }
    else if (matchesKey(data, "enter")) {
      if (onHeading && heading !== undefined) heading.onToggle();
      else if (this.selected !== undefined) this.options.onOpen(this.selected);
    } else if (!matchesKey(data, "ctrl+f") || onHeading || !this.toggle(this.selected)) {
      if (heading !== undefined && this.headingFolded() && this.edits(data)) heading.onToggle();
      this.edit(data);
    }
  }

  handleMouse(event: TuiMouseEvent): TuiMouseEventResult | undefined {
    const bar = this.bar.mouse(event);
    if (bar !== undefined) {
      if (bar.top !== undefined) {
        this.detached = true;
        this.top = bar.top;
      }
      return { handled: true, render: true, ...(event.type === "press" ? { capture: true } : {}) };
    }
    if (event.type === "wheel") {
      this.detached = true;
      this.top += Math.sign(event.wheelDelta ?? 0) * 2;
      return { handled: true };
    }
    if (this.headingLine !== undefined && event.y === this.headingLine) {
      const click = clickOf(event);
      if (click === undefined) return undefined;
      if (click === "claim") return { handled: true };
      this.onHeading = true;
      this.detached = false;
      this.options.heading?.onToggle();
      return { handled: true };
    }
    const id = this.lineIds[event.y];
    if (event.button === "right" && event.type === "press" && id !== undefined && this.options.onMenu !== undefined) {
      this.selected = id;
      this.options.onMenu(id, { x: event.screenX, y: event.screenY });
      return { handled: true };
    }
    const click = clickOf(event);
    if (click === undefined || id === undefined) return undefined;
    if (click === "claim") return { handled: true };
    this.selected = id;
    // The mark is one cell at the right edge; its neighbour is easy to hit.
    if (event.x >= this.width - 2 && this.labelLines.has(event.y) && this.toggle(id)) return { handled: true };
    // Opening decides where the keys go next, so the list does not take them.
    this.options.onOpen(id);
    return { handled: true };
  }

  invalidate(): void {}

  /** Dense: the detail joins the label, unless that would cut one of them. */
  private oneLine(row: ListRow, width: number): ListRow {
    const detail = row.detail?.trim() ?? "";
    if (detail === "") return row;
    const label = `${row.label}  ${this.options.theme.dim(detail)}`;
    const mark = row.mark === undefined || row.mark === "" ? 0 : visibleWidth(row.mark) + 1;
    if (LEAD + visibleWidth(label) + mark > width) return row;
    const { detail: _detail, ...rest } = row;
    return { ...rest, label };
  }

  /** Every line of the rows: the gap before a row, its label, its detail. */
  private layout(width = this.width): RowLine[] {
    const dense = this.options.dense?.() === true;
    const rows = dense ? this.rows.map(row => this.oneLine(row, width)) : this.rows;
    return rows.flatMap((row, at): RowLine[] => [
      ...(row.gap === true && at > 0 && !dense ? [{ row, part: "gap" as const }] : []),
      { row, part: "label" },
      ...(row.detail === undefined || row.detail.trim() === "" ? [] : [{ row, part: "detail" as const }]),
    ]);
  }

  /** The row about one page of lines away, and at least the next one. */
  private pageFrom(at: number, by: -1 | 1): number {
    const page = Math.max(1, this.options.height() - 1);
    const lines = this.layout();
    const starts = lines.flatMap(({ part }, line) => part === "label" ? [line] : []);
    const from = starts[at] ?? 0;
    let to = at + by;
    while (starts[to + by] !== undefined && Math.abs(starts[to + by]! - from) <= page) to += by;
    return to;
  }

  render(width: number): string[] {
    const { theme } = this.options;
    const title = typeof this.options.title === "string" ? this.options.title : this.options.title();
    const empty = typeof this.options.empty === "string" ? this.options.empty : this.options.empty();
    const height = Math.max(1, this.options.height());
    const folded = this.headingFolded();
    const heading = truncateToWidth(title, width);
    const lines = title === "" ? [] : [this.focused ? theme.bold(theme.accent(heading)) : theme.bold(heading)];
    this.lineIds = title === "" ? [] : [undefined];
    // A folded pane is only its heading; notes and filter wait below it.
    if (!folded) {
      for (const line of this.options.note?.(width) ?? []) {
        lines.push(line);
        this.lineIds.push(undefined);
      }
      if (this.query !== "") {
        lines.push(truncateToWidth(`Filter: ${this.query}${theme.reverse(" ")}`, width));
        this.lineIds.push(undefined);
      }
    }
    this.headingLine = undefined;
    const foldable = this.options.heading;
    if (foldable !== undefined && this.headingShown()) {
      const text = truncateToWidth(`${foldSign(!foldable.folded())}${cleanLine(foldable.label())}`, width);
      this.headingLine = lines.length;
      lines.push(this.focused ? theme.bold(theme.accent(text)) : theme.bold(text));
      this.lineIds.push(undefined);
    }
    if (!folded && this.rows.length === 0) lines.push(theme.dim(truncateToWidth(this.query === "" ? empty : "No entry has these words.", width)));
    // With room for the scrollbar: whether there is one depends on these lines.
    const all = folded ? [] : this.layout(this.bar.room(width, true));
    const fit = Math.max(1, height - lines.length);
    const isSelected = ({ row, part }: RowLine): boolean => part !== "gap" && row.id === this.selected;
    const at = Math.max(0, all.findIndex(isSelected));
    const end = at + (all[at + 1] !== undefined && isSelected(all[at + 1]!) ? 1 : 0);
    const first = lines.length;
    const inner = this.bar.room(width, all.length > fit);
    this.width = inner;
    // Without rows there is no place to keep the view at yet.
    const last = folded || this.rows.length === 0 ? this.top : Math.max(0, all.length - fit);
    if (this.detached) this.top = Math.min(Math.max(this.top, 0), last);
    else if (!folded && this.rows.length > 0) this.top = Math.min(Math.max(this.top, end - fit + 1, 0), at, last);
    this.labelLines = new Set();
    for (const { row, part } of all.slice(this.top, this.top + fit)) {
      this.lineIds.push(part === "gap" ? undefined : row.id);
      if (part !== "label") {
        lines.push(part === "gap" ? "" : theme.dim(truncateToWidth(`  ${row.detail ?? ""}`, inner)));
        continue;
      }
      this.labelLines.add(lines.length);
      // `>` marks the open entry; the selection is reversed, or bold on the theme's bed.
      const lead = row.id === this.current ? "> " : "  ";
      // A long mark is cut before the label loses more than half of the row.
      const labelMin = Math.min(visibleWidth(row.label), Math.floor((inner - lead.length) / 2));
      const mark = truncateToWidth(row.mark ?? "", Math.max(1, inner - lead.length - labelMin - 1), "…");
      const markWidth = mark === "" ? 0 : visibleWidth(mark) + 1;
      const room = Math.max(1, inner - lead.length - markWidth);
      const label = truncateToWidth(row.label, room, "…", true);
      const selected = row.id === this.selected && this.focused;
      lines.push(`${selected ? theme.selected(lead + label) : lead + label}${mark === "" ? "" : ` ${mark}`}`);
    }
    const drawn = lines.slice(0, height).map((line, index) => truncateToWidth(line, index < first ? width : inner));
    return this.bar.draw(drawn, Math.min(first, drawn.length), { total: all.length, fit, top: this.top });
  }
}
