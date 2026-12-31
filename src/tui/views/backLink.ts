// The terminal's "Back to last seen" line at the bottom of the chat.

import { truncateToWidth, type Component, type TuiMouseEvent, type TuiMouseEventResult } from "@earendil-works/pi-tui";
import type { Theme } from "../theme.js";
import { clickOf } from "./quickClick.js";

export class BackLinkView implements Component {
  private visible = false;

  constructor(private readonly options: {
    theme: Theme;
    /** The catalog label while the link is offered; undefined: none. */
    label(): string | undefined;
    /** There is room for the line while leaving the transcript a row. */
    room(shown: boolean): boolean;
    onActivate(): void;
  }) {}

  invalidate(): void {}

  /** Whether the line was drawn in the last frame. */
  isShown(): boolean { return this.visible; }

  handleMouse(event: TuiMouseEvent): TuiMouseEventResult | undefined {
    if (!this.visible) return undefined;
    const click = clickOf(event);
    if (click === undefined) return undefined;
    if (click === "click") this.options.onActivate();
    return { handled: true };
  }

  render(width: number): string[] {
    const label = this.options.label();
    if (label === undefined || !this.options.room(this.visible)) {
      this.visible = false;
      return [];
    }
    this.visible = true;
    return [truncateToWidth(` ${this.options.theme.accent(label)}`, width)];
  }
}
