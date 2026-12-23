// Lines in a window that scrolls. They are drawn again on every change, so a
// diff that is still being written stays current.

import { matchesKey, type Component, type Focusable, type TuiMouseEvent, type TuiMouseEventResult } from "@earendil-works/pi-tui";
import type { Theme } from "../theme.js";

export class LinesView implements Component, Focusable {
  focused = false;
  readonly capturesViewportInput = true;
  private top = 0;
  private count = 0;

  constructor(private readonly options: { theme: Theme; lines(width: number): string[]; height(): number; onKey(data: string): void }) {}

  private get page(): number { return Math.max(1, this.options.height() - 2); }

  handleInput(data: string): void {
    if (matchesKey(data, "up")) this.top--;
    else if (matchesKey(data, "down")) this.top++;
    else if (matchesKey(data, "pageUp")) this.top -= this.page;
    else if (matchesKey(data, "pageDown") || matchesKey(data, "space")) this.top += this.page;
    else if (matchesKey(data, "home")) this.top = 0;
    else if (matchesKey(data, "end")) this.top = this.count;
    else this.options.onKey(data);
  }

  handleMouse(event: TuiMouseEvent): TuiMouseEventResult | undefined {
    if (event.type !== "wheel") return undefined;
    this.top += Math.sign(event.wheelDelta ?? 0) * 3;
    return { handled: true };
  }

  invalidate(): void {}

  render(width: number): string[] {
    const lines = this.options.lines(width);
    this.count = lines.length;
    const height = Math.max(2, this.options.height());
    // The last line counts what is below, so nothing is cut unseen.
    const room = lines.length > height ? height - 1 : height;
    this.top = Math.min(Math.max(this.top, 0), Math.max(0, lines.length - room));
    const below = lines.length - this.top - room;
    return [
      ...lines.slice(this.top, this.top + room),
      ...(lines.length > height ? [this.options.theme.dim(below > 0 ? `↓ ${below} more lines` : "End")] : []),
    ];
  }
}
