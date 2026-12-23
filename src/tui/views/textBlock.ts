// Lines computed on every frame from current facts: titles, the message bar,
// the status line. Each is a few cells of text, so nothing is cached.

import { truncateToWidth, type Component } from "@earendil-works/pi-tui";

export class TextBlock implements Component {
  constructor(private readonly lines: (width: number) => readonly string[]) {}
  invalidate(): void {}
  render(width: number): string[] {
    return this.lines(width).map(line => truncateToWidth(line, width));
  }
}
