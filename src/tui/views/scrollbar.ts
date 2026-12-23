// The bar at the right edge of a list or a text: it shows how much is above and
// below, and can be clicked and dragged. Without anything to scroll there is none.

import { visibleWidth, type TuiMouseEvent } from "@earendil-works/pi-tui";
import type { Theme } from "../theme.js";

export type ScrollRange = {
  /** Entries in all, entries on the screen, and the first of these. */
  readonly total: number;
  readonly fit: number;
  readonly top: number;
};

const THUMB = "┃";
const MIN_WIDTH = 8;

export class Scrollbar {
  private visible = false;
  private width = 0;
  /** Where the bar is among the lines of its owner. */
  private first = 0;
  private height = 0;
  private range: ScrollRange = { total: 0, fit: 0, top: 0 };
  /** Lines between the top of the thumb and the pointer that holds it. */
  private grab: number | undefined;

  constructor(private readonly theme: Theme, private readonly wanted: () => boolean) {}

  /** The width that is left for the content; ask before drawing it. */
  room(width: number, overflows: boolean): number {
    this.width = width;
    this.visible = overflows && width >= MIN_WIDTH && this.wanted();
    return this.visible ? width - 1 : width;
  }

  /** `lines` from `first` on with the bar beside them. */
  draw(lines: readonly string[], first: number, range: ScrollRange): string[] {
    this.first = first;
    this.height = lines.length - first;
    this.range = range;
    if (!this.visible) return [...lines];
    const { at, size } = this.thumb();
    return lines.map((line, index) => {
      const y = index - first;
      if (y < at || y >= at + size) return line;
      return `${line}${" ".repeat(Math.max(0, this.width - 1 - visibleWidth(line)))}${this.theme.accent(THUMB)}`;
    });
  }

  private thumb(): { at: number; size: number } {
    const { total, fit, top } = this.range;
    const size = Math.min(this.height, Math.max(1, Math.round((this.height * fit) / Math.max(1, total))));
    const last = Math.max(1, total - fit);
    return { size, at: Math.round((Math.min(top, last) / last) * (this.height - size)) };
  }

  /** Undefined: not for the bar. Otherwise it is, and `top` is the entry to
   * begin with from now on, if that changes. */
  mouse(event: TuiMouseEvent): { readonly top?: number } | undefined {
    const y = event.y - this.first;
    if (event.type === "press") {
      this.grab = undefined;
      if (!this.visible || event.button !== "left" || event.x !== this.width - 1 || y < 0 || y >= this.height) return undefined;
      const { at, size } = this.thumb();
      this.grab = y >= at && y < at + size ? y - at : Math.floor(size / 2);
      return this.follow(y);
    }
    if (event.type === "drag" && this.grab !== undefined) return this.follow(y);
    if (event.type === "release" && this.grab !== undefined) {
      this.grab = undefined;
      return {};
    }
    return event.type === "click" && this.visible && event.x === this.width - 1 && y >= 0 && y < this.height ? {} : undefined;
  }

  private follow(y: number): { readonly top?: number } {
    const { at, size } = this.thumb();
    const to = Math.min(Math.max(y - (this.grab ?? 0), 0), this.height - size);
    if (to === at) return {};
    const { total, fit } = this.range;
    return { top: Math.round((to / Math.max(1, this.height - size)) * (total - fit)) };
  }
}
