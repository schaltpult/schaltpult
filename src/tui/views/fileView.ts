// A read-only look at one project file.

import { matchesKey, wrapTextWithAnsi, type Component, type Focusable, type TuiMouseEvent, type TuiMouseEventResult } from "@earendil-works/pi-tui";
import { cleanText } from "../sanitize.js";
import type { Theme } from "../theme.js";
import { Scrollbar } from "./scrollbar.js";

export class FileView implements Component, Focusable {
  focused = false;
  readonly capturesViewportInput = true;
  private readonly lines: readonly string[];
  /** First source line on the screen. */
  private top = 0;
  private readonly bar: Scrollbar;

  constructor(private readonly theme: Theme, text: string, private readonly height: () => number, scrollbars: () => boolean, private readonly onKey: (data: string) => void) {
    this.bar = new Scrollbar(theme, scrollbars);
    this.lines = cleanText(text).split("\n");
  }

  private scroll(to: number): void { this.top = Math.min(Math.max(to, 0), Math.max(0, this.lines.length - 1)); }

  handleInput(data: string): void {
    const page = Math.max(1, this.height() - 2);
    if (matchesKey(data, "up")) this.scroll(this.top - 1);
    else if (matchesKey(data, "down")) this.scroll(this.top + 1);
    else if (matchesKey(data, "pageUp")) this.scroll(this.top - page);
    else if (matchesKey(data, "pageDown") || matchesKey(data, "space")) this.scroll(this.top + page);
    else if (matchesKey(data, "home")) this.scroll(0);
    else if (matchesKey(data, "end")) this.scroll(this.lines.length - page);
    else this.onKey(data);
  }

  handleMouse(event: TuiMouseEvent): TuiMouseEventResult | undefined {
    const bar = this.bar.mouse(event);
    if (bar !== undefined) {
      if (bar.top !== undefined) this.scroll(bar.top);
      return { handled: true, render: true, ...(event.type === "press" ? { capture: true } : {}) };
    }
    if (event.type !== "wheel") return undefined;
    this.scroll(this.top + Math.sign(event.wheelDelta ?? 0) * 3);
    return { handled: true };
  }

  invalidate(): void {}

  render(width: number): string[] {
    const height = Math.max(1, this.height());
    const digits = String(this.lines.length).length;
    const inner = this.bar.room(width, this.lines.length > height);
    const shown: string[] = [];
    for (let at = this.top; at < this.lines.length && shown.length < height; at++) {
      const parts = wrapTextWithAnsi(this.lines[at] || " ", Math.max(1, inner - digits - 1));
      shown.push(...parts.map((part, index) => `${this.theme.dim((index === 0 ? String(at + 1) : "").padStart(digits))} ${part}`));
    }
    // Long lines wrap; the bar counts the lines of the file.
    return this.bar.draw(shown.slice(0, height), 0, { total: this.lines.length, fit: Math.min(height, this.lines.length), top: this.top });
  }
}
