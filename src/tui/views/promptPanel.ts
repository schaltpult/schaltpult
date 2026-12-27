// The one question panel above the message box. It never takes the focus while
// the user types, and it never hides text without saying so: what does not fit
// is counted and can be scrolled.

import { Input, matchesKey, truncateToWidth, wrapTextWithAnsi, type Component, type Focusable, type TuiMouseEvent, type TuiMouseEventResult } from "@earendil-works/pi-tui";
import { clickOf } from "./quickClick.js";
import type { PressedKey } from "../keymap.js";
import type { Theme } from "../theme.js";

/** All text is cleaned and may be styled. */
export type PromptRow =
  | { readonly kind: "text"; readonly text: string }
  | { readonly kind: "choice"; readonly label: string; run(): void }
  | { readonly kind: "option"; readonly label: string; readonly mark: string; run(): void }
  /** `id` keeps the typed text while the prompt is rebuilt. */
  | { readonly kind: "input"; readonly id: string; readonly value: string; set(value: string): void };

export type PromptModel = {
  /** Another key is another question. */
  readonly key: string;
  readonly title: string;
  readonly rows: readonly PromptRow[];
  /** Left and Right go to another part of the same question. */
  readonly pages?: { readonly at: number; turn(by: -1 | 1): void };
  /** The question is which key; every key except Esc comes here. */
  press?(key: PressedKey): void;
};

/** An Enter or a click meant for something else must not answer a new question. */
const GUARD_MS = 400;
const PINNED_CHOICES = 8;

type Line = { readonly text: string; readonly row: number };

export class PromptPanel implements Component, Focusable {
  private isFocused = false;
  private key: string | undefined;
  private pageAt: number | undefined;
  /** The selected answer, counted without the text rows: an error line that
   * appears above it must not move the selection. */
  private selectedAnswer = 0;
  private top = 0;
  private page = 1;
  private overflow = false;
  private guardUntil = 0;
  private readonly inputs = new Map<string, Input>();
  /** Row per drawn line, for the mouse. */
  private drawn: (number | undefined)[] = [];

  constructor(private readonly options: {
    theme: Theme;
    model(): PromptModel | undefined;
    maxHeight(): number;
    now(): number;
  }) {}

  get focused(): boolean { return this.isFocused; }
  set focused(value: boolean) { this.isFocused = value; }
  get capturesViewportInput(): boolean { return this.overflow; }

  open(): boolean { return this.options.model() !== undefined; }

  /** The panel got the focus without the user asking for it. */
  guard(): void { this.guardUntil = this.options.now() + GUARD_MS; }

  private selectable(model: PromptModel): number[] {
    return model.rows.flatMap((row, index) => row.kind === "text" ? [] : [index]);
  }

  /** Its row, or -1 when there is nothing to select. */
  private get selected(): number { return this.answers[this.selectedAnswer] ?? -1; }
  private answers: readonly number[] = [];

  private sync(model: PromptModel): void {
    this.answers = this.selectable(model);
    if (model.key !== this.key) {
      this.key = model.key;
      this.pageAt = model.pages?.at;
      this.top = 0;
      this.inputs.clear();
      this.selectedAnswer = 0;
      // Also without the focus: a click needs none.
      this.guard();
    } else if (model.pages?.at !== this.pageAt) {
      this.pageAt = model.pages?.at;
      this.top = 0;
      this.selectedAnswer = 0;
    } else {
      this.selectedAnswer = Math.min(this.selectedAnswer, Math.max(0, this.answers.length - 1));
    }
  }

  private input(row: Extract<PromptRow, { kind: "input" }>): Input {
    let input = this.inputs.get(row.id);
    if (input === undefined) {
      input = new Input({ prompt: "" });
      input.setValue(row.value);
      this.inputs.set(row.id, input);
    }
    return input;
  }

  private move(by: number): void {
    const count = this.answers.length;
    if (count === 0) return;
    this.selectedAnswer = (this.selectedAnswer + by + count) % count;
    this.follow = true;
  }

  /** Scroll the selected row into view on the next draw. */
  private follow = false;

  handleInput(data: string): void {
    const model = this.options.model();
    if (model === undefined) return;
    this.sync(model);
    const row = model.rows[this.selected];
    if (matchesKey(data, "up")) return this.move(-1);
    if (matchesKey(data, "down")) return this.move(1);
    if (matchesKey(data, "pageUp")) { this.top -= this.page; return; }
    if (matchesKey(data, "pageDown")) { this.top += this.page; return; }
    // In a text field they move the cursor.
    if (model.pages !== undefined && row?.kind !== "input") {
      if (matchesKey(data, "left")) return model.pages.turn(-1);
      if (matchesKey(data, "right")) return model.pages.turn(1);
    }
    if (row === undefined || row.kind === "text") return;
    if (row.kind === "input") {
      if (matchesKey(data, "enter")) return this.move(1);
      const input = this.input(row);
      input.handleInput(data);
      row.set(input.getValue());
      return;
    }
    if (!matchesKey(data, "enter") && !(row.kind === "option" && matchesKey(data, "space"))) return;
    if (this.options.now() >= this.guardUntil) row.run();
  }

  handleMouse(event: TuiMouseEvent): TuiMouseEventResult | undefined {
    const model = this.options.model();
    if (event.type === "wheel") {
      this.top += Math.sign(event.wheelDelta ?? 0) * 2;
      return { handled: true };
    }
    const click = clickOf(event);
    if (model === undefined || click === undefined) return undefined;
    const index = this.drawn[event.y];
    const row = index === undefined ? undefined : model.rows[index];
    if (click === "claim") return row === undefined || row.kind === "text" ? undefined : { handled: true, focus: true };
    if (index === undefined || row === undefined || row.kind === "text") return { handled: true, focus: true };
    this.sync(model);
    this.selectedAnswer = this.answers.indexOf(index);
    if (row.kind !== "input" && this.options.now() >= this.guardUntil) row.run();
    return { handled: true, focus: true };
  }

  invalidate(): void {}

  private lines(row: PromptRow, index: number, width: number): Line[] {
    const { theme } = this.options;
    if (row.kind === "text") return wrapTextWithAnsi(row.text, width).map(text => ({ text, row: index }));
    const current = index === this.selected;
    const lead = current ? "> " : "  ";
    if (row.kind === "input") {
      const input = this.input(row);
      input.focused = current && this.isFocused;
      const [text = ""] = input.render(Math.max(1, width - 4));
      return [{ text: `${lead}[${truncateToWidth(text, Math.max(1, width - 4), "", true)}]`, row: index }];
    }
    const label = row.kind === "option" ? `${row.mark} ${row.label}` : row.label;
    return wrapTextWithAnsi(label, Math.max(1, width - 2)).map((text, line) => ({
      text: `${line === 0 ? lead : "  "}${current && this.isFocused ? theme.selected(text) : text}`, row: index,
    }));
  }

  render(width: number): string[] {
    const model = this.options.model();
    if (model === undefined) {
      this.key = undefined;
      this.overflow = false;
      return [];
    }
    this.sync(model);
    const { theme } = this.options;
    const hint = this.isFocused ? `Up/Down, Enter${model.pages === undefined ? "" : "  Left/Right: question"}  Esc: back` : "Tab: answer";
    const title = truncateToWidth(model.title, Math.max(1, width - hint.length - 6));
    const all = model.rows.flatMap((row, index) => this.lines(row, index, width));
    // The answers stay in view under a long text; many answers scroll with it.
    const firstPinned = lastIndex(model.rows, row => row.kind !== "choice") + 1;
    const answers = all.filter(line => line.row >= firstPinned);
    const pinned = answers.length <= PINNED_CHOICES ? answers : [];
    const body = pinned.length === 0 ? all : all.filter(line => line.row < firstPinned);
    const room = Math.max(1, this.options.maxHeight() - 1 - pinned.length);
    this.overflow = body.length > room;
    // Two lines name what is hidden above and below.
    const shown = this.overflow ? Math.max(1, room - 2) : body.length;
    this.page = Math.max(1, shown - 1);
    if (this.follow) {
      this.follow = false;
      const first = body.findIndex(line => line.row === this.selected);
      const last = lastIndex(body, line => line.row === this.selected);
      if (first !== -1) this.top = Math.min(Math.max(this.top, last - shown + 1), first);
    }
    this.top = Math.min(Math.max(this.top, 0), Math.max(0, body.length - shown));
    const below = body.length - this.top - shown;
    const visible: { text: string; row?: number }[] = [
      { text: `${theme.warning("──")} ${theme.bold(title)} ${theme.dim(`(${hint})`)}` },
      ...(this.overflow ? [{ text: theme.dim(this.top > 0 ? `↑ ${this.top} more lines (PgUp)` : "") }] : []),
      ...body.slice(this.top, this.top + shown),
      ...(this.overflow ? [{ text: below > 0 ? theme.warning(`↓ ${below} more lines (PgDn)`) : "" }] : []),
      ...pinned,
    ];
    this.drawn = visible.map(line => line.row);
    return visible.map(line => truncateToWidth(line.text, width));
  }
}

function lastIndex<T>(list: readonly T[], matches: (entry: T) => boolean): number {
  for (let index = list.length - 1; index >= 0; index--) if (matches(list[index]!)) return index;
  return -1;
}
