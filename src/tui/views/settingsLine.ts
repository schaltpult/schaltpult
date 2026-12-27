// The session options below the message box, where the other clients have their
// pickers. A click on one opens its values; the arrow points up, away from the
// bottom of the screen.

import { truncateToWidth, visibleWidth, type Component, type TuiMouseEvent, type TuiMouseEventResult } from "@earendil-works/pi-tui";
import type { Theme } from "../theme.js";
import { clickOf } from "./quickClick.js";

/** Texts are already safe to draw. */
export type Setting = { readonly id: string; readonly name: string; readonly value: string; readonly changing: boolean };

const GAP = "   ";

const chipLabel = (count: number): string => `+${count} more`;

export class SettingsLine implements Component {
  private targets: { from: number; to: number; run(): void }[] = [];
  constructor(
    private readonly theme: Theme,
    private readonly settings: () => readonly Setting[],
    private readonly onOpen: (id: string) => void,
    private readonly onOpenAll: () => void,
  ) {}
  invalidate(): void {}

  handleMouse(event: TuiMouseEvent): TuiMouseEventResult | undefined {
    const target = this.targets.find(({ from, to }) => event.x >= from && event.x < to);
    const click = target === undefined ? undefined : clickOf(event);
    if (target === undefined || click === undefined) return undefined;
    if (click === "click") target.run();
    return { handled: true, render: true };
  }

  render(width: number): string[] {
    const settings = this.settings();
    this.targets = [];
    if (settings.length === 0) return [];
    // Without room for the names the values stay; they mostly speak for themselves.
    const named = visibleWidth(settings.map(({ name, value }) => `${name}: ${value} ▴`).join(GAP)) <= width;
    const texts = settings.map(({ name, value, changing }) =>
      `${named ? this.theme.dim(`${name}: `) : ""}${changing ? this.theme.dim(value) : value}${this.theme.dim(" ▴")}`);
    const widths = texts.map(text => visibleWidth(text));
    const prefix = widths.reduce<number[]>((sums, value) => [...sums, sums[sums.length - 1]! + value], [0]);
    if (prefix[settings.length]! + GAP.length * (settings.length - 1) <= width) {
      const parts = texts.map((text, index) => {
        this.place(text, () => this.onOpen(settings[index]!.id));
        return text;
      });
      return [parts.join(GAP)];
    }
    // What fits stays; the rest becomes one target that opens the full list.
    let shown = -1;
    for (let count = settings.length - 1; count >= 0; count--) {
      if (prefix[count]! + GAP.length * count + visibleWidth(`${chipLabel(settings.length - count)} ▴`) <= width) {
        shown = count;
        break;
      }
    }
    if (shown < 0) {
      texts.forEach((text, index) => this.place(text, () => this.onOpen(settings[index]!.id)));
      return [truncateToWidth(texts.join(GAP), width)];
    }
    const parts: string[] = [];
    for (let index = 0; index < shown; index++) {
      const text = texts[index]!;
      this.place(text, () => this.onOpen(settings[index]!.id));
      parts.push(text);
    }
    const chip = `${chipLabel(settings.length - shown)}${this.theme.dim(" ▴")}`;
    this.place(chip, this.onOpenAll);
    parts.push(chip);
    return [parts.join(GAP)];
  }

  private place(text: string, run: () => void): void {
    const from = this.targets.length === 0 ? 0 : this.targets[this.targets.length - 1]!.to + GAP.length;
    this.targets.push({ from, to: from + visibleWidth(text), run });
  }
}
