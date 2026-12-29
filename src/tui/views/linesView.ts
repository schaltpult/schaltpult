// Lines in a window that scrolls. They are drawn again on every change, so a
// diff that is still being written stays current.

import { clickOf } from "./quickClick.js";
import { matchesKey, type Component, type Focusable, type TuiMouseEvent, type TuiMouseEventResult } from "@earendil-works/pi-tui";
import { stripVTControlCharacters } from "node:util";
import type { Theme } from "../theme.js";
import { Scrollbar } from "./scrollbar.js";

/** The row a drawn line shows, when the user can choose it. A choice stays
 * within one group. */
export type Pickable = { readonly pick: number; readonly group: number } | undefined;
type LinePicker = {
  /** By line of the last `lines()`. */
  picks(): readonly Pickable[];
  /** Enter on the chosen rows, first and last included. */
  onPick(first: number, last: number): void;
};

export class LinesView implements Component, Focusable {
  focused = false;
  readonly capturesViewportInput = true;
  private top = 0;
  private count = 0;
  /** Contents lines drawn last, the indicator excluded. */
  private room = 0;
  private readonly bar: Scrollbar;
  private picks: readonly Pickable[] = [];
  /** The row with the keyboard, and the other end of the choice. */
  private cursor: number | undefined;
  private anchor: number | undefined;

  constructor(private readonly options: { theme: Theme; lines(width: number): string[]; height(): number; scrollbars(): boolean; onKey(data: string): void; picker?: LinePicker }) { this.bar = new Scrollbar(options.theme, options.scrollbars); }

  private get page(): number { return Math.max(1, this.options.height() - 2); }

  private choose(pick: number, extend: boolean): void {
    this.cursor = pick;
    if (!extend || this.anchor === undefined) this.anchor = pick;
  }

  /** Move the choice; false when the next row is further away than a page. */
  private step(step: 1 | -1, extend: boolean): boolean {
    const at = this.picks.findIndex(row => row !== undefined && row.pick === this.cursor);
    const isNext = (row: Pickable, line: number): boolean => {
      if (row === undefined || row.pick === this.cursor) return false;
      if (this.cursor === undefined) return line >= this.top;
      return step === 1 ? line > at : line < at;
    };
    const fits = this.picks.flatMap((row, index) => isNext(row, index) ? [index] : []);
    const line = (step === 1 || this.cursor === undefined ? fits[0] : fits[fits.length - 1]) ?? -1;
    if (line === -1) return false;
    const next = this.picks[line]!;
    if (extend && at !== -1 && this.picks[at]!.group !== next.group) return true;
    const from = this.picks.findIndex(row => row?.pick === next.pick);
    if (from < this.top - this.page || from >= this.top + 2 * this.page) return false;
    this.choose(next.pick, extend);
    if (from < this.top) this.top = from;
    else if (from >= this.top + this.page) this.top = from - this.page + 1;
    return true;
  }

  private get chosen(): { first: number; last: number } | undefined {
    if (this.cursor === undefined || this.anchor === undefined) return undefined;
    return { first: Math.min(this.cursor, this.anchor), last: Math.max(this.cursor, this.anchor) };
  }

  handleInput(data: string): void {
    const { picker } = this.options;
    if (picker !== undefined) {
      if (matchesKey(data, "enter")) {
        const { chosen } = this;
        if (chosen !== undefined) picker.onPick(chosen.first, chosen.last);
        return;
      }
      for (const [key, step] of [["up", -1], ["down", 1]] as const) {
        const extend = matchesKey(data, `shift+${key}`);
        if (!extend && !matchesKey(data, key)) continue;
        if (!this.step(step, extend)) this.top += step;
        return;
      }
    }
    if (matchesKey(data, "up")) this.top--;
    else if (matchesKey(data, "down")) this.top++;
    else if (matchesKey(data, "pageUp")) this.top -= this.page;
    else if (matchesKey(data, "pageDown") || matchesKey(data, "space")) this.top += this.page;
    else if (matchesKey(data, "home")) this.top = 0;
    else if (matchesKey(data, "end")) this.top = this.count;
    else this.options.onKey(data);
  }

  handleMouse(event: TuiMouseEvent): TuiMouseEventResult | undefined {
    const bar = this.bar.mouse(event);
    if (bar !== undefined) {
      this.top = bar.top ?? this.top;
      return { handled: true, render: true, ...(event.type === "press" ? { capture: true } : {}) };
    }
    const click = clickOf(event);
    if (click !== undefined) {
      const row = this.picks[this.top + event.y];
      if (row === undefined || event.y >= this.room) return undefined;
      if (click === "click") this.choose(row.pick, false);
      return { handled: true, render: true };
    }
    if (event.type !== "wheel") return undefined;
    this.top += Math.sign(event.wheelDelta ?? 0) * 3;
    return { handled: true };
  }

  invalidate(): void {}

  render(width: number): string[] {
    const height = Math.max(2, this.options.height());
    // One column less can only make more lines.
    let lines = this.options.lines(width);
    const inner = this.bar.room(width, lines.length > height);
    if (inner < width) lines = this.options.lines(inner);
    this.count = lines.length;
    if (this.options.picker !== undefined) {
      this.picks = this.options.picker.picks();
      const { chosen } = this;
      if (chosen !== undefined) {
        lines = lines.map((line, index) => {
          const row = this.picks[index];
          return row === undefined || row.pick < chosen.first || row.pick > chosen.last ? line : this.options.theme.selected(stripVTControlCharacters(line));
        });
      }
    }
    // The last line counts what is below, so nothing is cut unseen.
    const room = lines.length > height ? height - 1 : height;
    this.room = room;
    this.top = Math.min(Math.max(this.top, 0), Math.max(0, lines.length - room));
    const below = lines.length - this.top - room;
    return [
      ...this.bar.draw(lines.slice(this.top, this.top + room), 0, { total: lines.length, fit: room, top: this.top }),
      ...(lines.length > height ? [this.options.theme.dim(below > 0 ? `↓ ${below} more lines` : "End")] : []),
    ];
  }
}
