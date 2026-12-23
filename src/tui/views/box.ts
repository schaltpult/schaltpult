// A framed overlay: the frame is what separates it from the text behind it.

import { truncateToWidth, visibleWidth, type Component, type Focusable, type TuiMouseEvent, type TuiMouseEventResult } from "@earendil-works/pi-tui";
import type { Theme } from "../theme.js";

export class BoxedOverlay implements Component, Focusable {
  constructor(private readonly theme: Theme, private readonly title: string, private readonly content: Component & Partial<Focusable>) {}

  get focused(): boolean { return this.content.focused ?? false; }
  set focused(value: boolean) { if (this.content.focused !== undefined) this.content.focused = value; }
  get capturesViewportInput(): boolean { return true; }

  handleInput(data: string): void { this.content.handleInput?.(data); }
  /** The content sees positions inside the frame. */
  handleMouse(event: TuiMouseEvent): TuiMouseEventResult | undefined {
    const result = this.content.handleMouse?.({ ...event, x: event.x - 2, y: event.y - 1, width: Math.max(1, event.width - 4), height: Math.max(1, event.height - 2) });
    // The frame has the focus and passes keys on; its content never takes it.
    if (result === undefined) return undefined;
    return { handled: true, ...(result.capture === true ? { capture: true } : {}) };
  }
  invalidate(): void { this.content.invalidate(); }

  render(width: number): string[] {
    const inner = Math.max(1, width - 4);
    const title = this.title === "" ? "" : truncateToWidth(` ${this.title} `, inner);
    const top = `┌${title}${"─".repeat(Math.max(0, width - 2 - visibleWidth(title)))}┐`;
    const side = this.theme.dim("│");
    return [
      this.theme.dim(top),
      ...this.content.render(inner).map(line => `${side} ${truncateToWidth(line, inner, "…", true)} ${side}`),
      this.theme.dim(`└${"─".repeat(Math.max(0, width - 2))}┘`),
    ];
  }
}
