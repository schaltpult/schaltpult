// The session options below the message box, where the other clients have their
// pickers. A click on one opens its values; the arrow points up, away from the
// bottom of the screen.

import { truncateToWidth, visibleWidth, type Component, type TuiMouseEvent, type TuiMouseEventResult } from "@earendil-works/pi-tui";
import type { Theme } from "../theme.js";
import { clickOf } from "./quickClick.js";

/** Texts are already safe to draw. */
export type Setting = { readonly id: string; readonly name: string; readonly value: string; readonly changing: boolean };

const GAP = "   ";

export class SettingsLine implements Component {
  private targets: { from: number; to: number; id: string }[] = [];
  constructor(private readonly theme: Theme, private readonly settings: () => readonly Setting[], private readonly onOpen: (id: string) => void) {}
  invalidate(): void {}

  handleMouse(event: TuiMouseEvent): TuiMouseEventResult | undefined {
    const target = this.targets.find(({ from, to }) => event.x >= from && event.x < to);
    const click = target === undefined ? undefined : clickOf(event);
    if (click === undefined) return undefined;
    if (click === "click") this.onOpen(target!.id);
    return { handled: true, render: true };
  }

  render(width: number): string[] {
    const settings = this.settings();
    this.targets = [];
    if (settings.length === 0) return [];
    const plain = (named: boolean) => settings.map(({ name, value }) => `${named ? `${name}: ` : ""}${value} ▴`);
    // Without room for the names the values stay; they mostly speak for themselves.
    const named = visibleWidth(plain(true).join(GAP)) <= width;
    let at = 0;
    const parts = plain(named).map((text, index) => {
      const { id, name, value, changing } = settings[index]!;
      const from = at;
      at += visibleWidth(text) + GAP.length;
      this.targets.push({ from, to: at - GAP.length, id });
      return `${named ? this.theme.dim(`${name}: `) : ""}${changing ? this.theme.dim(value) : value}${this.theme.dim(" ▴")}`;
    });
    return [truncateToWidth(parts.join(GAP), width)];
  }
}
