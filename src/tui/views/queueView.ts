// The messages that wait, above the message box, with their buttons. Tab goes
// to them; the arrow keys choose one and Enter presses it.

import { matchesKey, truncateToWidth, visibleWidth, type Component, type Focusable, type TuiMouseEvent, type TuiMouseEventResult } from "@earendil-works/pi-tui";
import type { Theme } from "../theme.js";
import { buttonAt, buttonRow, buttonsWidth, MANAGE_QUEUE, type ButtonSpot, type QueueButton } from "./buttonRow.js";
import { clickOf } from "./quickClick.js";

/** The text is cleaned and may be styled. */
export type QueueLine = { readonly text: string; readonly actions: readonly QueueButton[] };
/** `more`: messages wait that are not listed. */
export type QueueLines = { readonly lines: readonly QueueLine[]; readonly more: boolean };

/** What a message needs of its line beside the buttons. With less, one button
 * for the list of the whole queue replaces them. */
const MIN_TEXT = 24;

export class QueueView implements Component, Focusable {
  focused = false;
  private chosen = 0;
  private spots: readonly (readonly ButtonSpot[])[] = [];

  constructor(private readonly options: { theme: Theme; content(): QueueLines; onAction(run: QueueButton["run"]): void }) {}

  invalidate(): void {}
  private width = 0;

  /** With the buttons this width has room for. */
  private lines(): readonly QueueLine[] {
    const { lines, more } = this.options.content();
    const first = lines.findIndex(line => line.actions.length > 0);
    if (first === -1) return lines;
    const tight = lines.some(({ actions }) => actions.length > 0 && this.width - buttonsWidth(actions) < MIN_TEXT);
    if (!tight && !more) return lines;
    return lines.map((line, at) => ({
      text: line.text,
      actions: at === first ? [...(tight ? [] : line.actions), MANAGE_QUEUE] : tight ? [] : line.actions,
    }));
  }
  private actions(): QueueButton[] { return this.lines().flatMap(line => line.actions); }
  /** There is something to press. */
  open(): boolean { return this.actions().length > 0; }

  handleInput(data: string): void {
    const actions = this.actions();
    const last = Math.max(0, actions.length - 1);
    const at = Math.min(this.chosen, last);
    if (matchesKey(data, "left") || matchesKey(data, "up")) this.chosen = Math.max(0, at - 1);
    else if (matchesKey(data, "right") || matchesKey(data, "down")) this.chosen = Math.min(last, at + 1);
    else if (matchesKey(data, "enter") && actions[at] !== undefined) this.options.onAction(actions[at].run);
  }

  handleMouse(event: TuiMouseEvent): TuiMouseEventResult | undefined {
    const at = buttonAt(this.spots[event.y] ?? [], event.x);
    const action = at === undefined ? undefined : this.actions()[at];
    const click = action === undefined ? undefined : clickOf(event);
    if (action === undefined || click === undefined) return undefined;
    if (click === "click") this.options.onAction(action.run);
    return { handled: true, render: true };
  }

  render(width: number): string[] {
    const { theme } = this.options;
    this.width = width;
    const lines = this.lines();
    const chosen = Math.min(this.chosen, Math.max(0, this.actions().length - 1));
    let before = 0;
    const drawn = lines.map(({ text, actions }) => {
      const first = before;
      before += actions.length;
      if (actions.length === 0) return { text: truncateToWidth(text, width), spots: [] };
      const labels = actions.map(({ label }) => label);
      const shown = truncateToWidth(text, Math.max(1, width - buttonsWidth(actions)), "…");
      const row = buttonRow(theme, labels, visibleWidth(shown) + 2, this.focused ? chosen - first : undefined);
      return { text: truncateToWidth(`${shown}  ${row.text}`, width), spots: row.spots.map(spot => ({ ...spot, at: first + spot.at })) };
    });
    this.spots = drawn.map(({ spots }) => spots);
    return drawn.map(({ text }) => text);
  }
}
