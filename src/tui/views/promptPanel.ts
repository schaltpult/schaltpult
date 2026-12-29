// The one question panel above the message box. It never takes the focus while
// the user types, and it never hides text without saying so: what does not fit
// is counted and can be scrolled.

import { decodePrintableKey, Input, matchesKey, truncateToWidth, visibleWidth, wrapTextWithAnsi, type Component, type Focusable, type TuiMouseEvent, type TuiMouseEventResult } from "@earendil-works/pi-tui";
import { clickOf } from "./quickClick.js";
import type { PressedKey } from "../keymap.js";
import type { Theme } from "../theme.js";

/** All text is cleaned and may be styled. */
export type PromptRow =
  | { readonly kind: "text"; readonly text: string }
  | { readonly kind: "choice"; readonly label: string; run(): void }
  | {
    readonly kind: "option"; readonly label: string; readonly mark: string;
    /** A dim explanation below it. */
    readonly about?: string;
    /** The key that chooses it. */
    readonly number?: number;
    /** The selection begins here. */
    readonly start?: boolean;
    run(): void;
  }
  /** `id` keeps the typed text while the prompt is rebuilt. */
  | {
    readonly kind: "input"; readonly id: string; readonly value: string; set(value: string): void;
    readonly number?: number; readonly mark?: string;
    /** Stands there while the row is empty and not selected. */
    readonly placeholder?: string;
    /** What Enter does; "first": back to the first answer. Absent: the next row. */
    readonly enter?: "first" | (() => void);
  };

/** An answer in the line of keys. A letter is text in a text field. */
export type PromptShortcut = { readonly key: string; readonly label: string; run(): void };

export type PromptModel = {
  /** Another key is another question. */
  readonly key: string;
  readonly title: string;
  readonly rows: readonly PromptRow[];
  /** Left and Right go to another part of the same question. */
  readonly pages?: { readonly at: number; turn(by: -1 | 1): void };
  /** One question: Enter answers it. With `several` an option is only ticked by
   * its number or Space, and Enter is `submit`. */
  readonly question?: { readonly verb: string; readonly several: boolean; submit(): void };
  readonly shortcuts?: readonly PromptShortcut[];
  /** The question is which key; every key except Esc comes here. */
  press?(key: PressedKey): void;
};

/** An Enter or a click meant for something else must not answer a new question. */
export const GUARD_MS = 400;
const PINNED_CHOICES = 8;

/** A frame in less than this would leave too little room for the question. */
const MIN_FRAME_WIDTH = 44;
const MAX_INPUT_WIDTH = 60;
const HINT_GAP = "   ";
const BACK = "Esc: back";

type Line = { readonly text: string; readonly row: number };
type Hint = { readonly text: string; readonly shortcut?: PromptShortcut };
type HintSpot = { readonly y: number; readonly from: number; readonly to: number; readonly shortcut: PromptShortcut };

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
  /** The value each had at the last look: a dialog's never changes. */
  private readonly values = new Map<string, string>();
  /** Row per drawn line, for the mouse. */
  private drawn: (number | undefined)[] = [];
  private spots: readonly HintSpot[] = [];

  constructor(private readonly options: {
    theme: Theme;
    model(): PromptModel | undefined;
    maxHeight(): number;
    now(): number;
    /** Stands between other text and needs a frame of its own. */
    framed?: boolean;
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
      this.values.clear();
      this.selectedAnswer = this.startAt(model);
      // Also without the focus: a click needs none.
      this.guard();
    } else if (model.pages?.at !== this.pageAt) {
      this.pageAt = model.pages?.at;
      this.top = 0;
      this.selectedAnswer = this.startAt(model);
    } else {
      this.selectedAnswer = Math.min(this.selectedAnswer, Math.max(0, this.answers.length - 1));
    }
  }

  private startAt(model: PromptModel): number {
    return Math.max(0, this.answers.findIndex(index => { const row = model.rows[index]!; return row.kind === "option" && row.start === true; }));
  }

  private input(row: Extract<PromptRow, { kind: "input" }>): Input {
    let input = this.inputs.get(row.id);
    if (input === undefined) {
      input = new Input({ prompt: "" });
      input.setValue(row.value);
      this.inputs.set(row.id, input);
    } else if (row.value === "" && (this.values.get(row.id) ?? "") !== "" && input.getValue().trim() !== "") input.setValue(""); // another answer took its place
    this.values.set(row.id, row.value);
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
    const ready = this.options.now() >= this.guardUntil;
    if (row === undefined || row.kind === "text") return;
    if (row.kind === "input") {
      if (matchesKey(data, "enter")) {
        if (row.enter === undefined) return this.move(1);
        if (row.enter === "first") { this.selectedAnswer = 0; this.follow = true; } else if (ready) row.enter();
        return;
      }
      const input = this.input(row);
      input.handleInput(data);
      row.set(input.getValue());
      return;
    }
    const space = row.kind === "option" && matchesKey(data, "space");
    if (matchesKey(data, "enter") || space) {
      if (!ready) return;
      if (!space && row.kind === "option" && model.question?.several === true) model.question.submit(); else row.run();
      return;
    }
    const typed = decodePrintableKey(data) ?? data;
    const shortcut = model.shortcuts?.find(({ key }) => key === typed);
    if (shortcut !== undefined) { if (ready) shortcut.run(); return; }
    const numbered = /^[1-9]$/.test(typed) ? this.answers.findIndex(index => numberOf(model.rows[index]!) === Number(typed)) : -1;
    if (numbered === -1) return;
    const target = model.rows[this.answers[numbered]!]!;
    this.selectedAnswer = numbered;
    this.follow = true;
    if (target.kind === "option" && ready) target.run();
  }

  handleMouse(event: TuiMouseEvent): TuiMouseEventResult | undefined {
    const model = this.options.model();
    if (event.type === "wheel") {
      this.top += Math.sign(event.wheelDelta ?? 0) * 2;
      return { handled: true };
    }
    const click = clickOf(event);
    if (model === undefined || click === undefined) return undefined;
    const spot = this.spots.find(({ y, from, to }) => y === event.y && event.x >= from && event.x < to);
    if (spot !== undefined) {
      if (click !== "claim" && this.options.now() >= this.guardUntil) spot.shortcut.run();
      return { handled: true, focus: true };
    }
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

  private lines(row: PromptRow, index: number, width: number, numbers: boolean): Line[] {
    const { theme } = this.options;
    if (row.kind === "text") return wrapTextWithAnsi(row.text, width).map(text => ({ text, row: index }));
    const current = index === this.selected;
    const lead = `${current ? "❯" : " "} ${numbers ? `${numberOf(row) ?? " "} ` : ""}`;
    const style = (text: string): string => current && this.isFocused ? theme.selected(text) : text;
    if (row.kind === "input") {
      const mark = row.mark === undefined ? numbers ? " " : "" : `${row.mark} `;
      if (row.placeholder !== undefined && !(current && this.isFocused)) {
        return [{ text: `${lead}${mark}${row.value === "" ? theme.dim(row.placeholder) : row.value}`, row: index }];
      }
      const input = this.input(row);
      input.focused = current && this.isFocused;
      const room = Math.max(1, Math.min(MAX_INPUT_WIDTH, width - visibleWidth(lead) - visibleWidth(mark) - 2));
      const [text = ""] = input.render(room);
      return [{ text: `${lead}${mark}[${truncateToWidth(text, room, "", true)}]`, row: index }];
    }
    const mark = row.kind !== "option" ? "" : row.mark === "" ? numbers ? " " : "" : `${row.mark} `;
    const indent = " ".repeat(visibleWidth(lead) + (row.kind === "option" ? visibleWidth(mark) : 0));
    const room = Math.max(1, width - indent.length);
    return [
      ...wrapTextWithAnsi(row.label, room).map((text, line) => ({ text: line === 0 ? `${lead}${style(`${mark}${text}`)}` : `${indent}${style(text)}`, row: index })),
      ...(row.kind !== "option" || row.about === undefined ? [] : wrapTextWithAnsi(row.about, room).map(text => ({ text: `${indent}${theme.dim(text)}`, row: index }))),
    ];
  }

  /** What the keys do now. */
  private hints(model: PromptModel): Hint[] {
    const { question, pages, rows } = model;
    const row = rows[this.selected];
    const writes = row?.kind === "input";
    const keys = this.isFocused && !writes;
    const shortcuts = (model.shortcuts ?? []).map((shortcut): Hint => ({ text: keys ? `${shortcut.key}: ${shortcut.label}` : shortcut.label, shortcut }));
    if (!this.isFocused) return [{ text: "Tab: answer" }, ...shortcuts];
    const last = Math.max(0, ...rows.map(entry => numberOf(entry) ?? 0));
    const numbers = last > 1 ? `1-${last}` : String(last);
    const usual = writes
      ? [`Enter: ${row.enter === undefined ? "next" : row.enter === "first" ? "back to the choices" : question?.verb ?? "send"}`, "Up/Down"]
      : question === undefined || last === 0 ? ["Up/Down, Enter"]
      : question.several ? [`${numbers} or Space: tick`, `Enter: ${question.verb}`] : [`${numbers} or Enter: ${question.verb}`];
    return [
      ...usual.map(text => ({ text })),
      ...(pages === undefined || writes ? [] : [{ text: "Left/Right: question" }]),
      ...shortcuts, { text: BACK },
    ];
  }

  /** The body with what does not fit counted. */
  private body(model: PromptModel, width: number, height: number): { text: string; row?: number }[] {
    const { theme } = this.options;
    const { rows } = model;
    const numbers = rows.some(row => numberOf(row) !== undefined);
    const all = rows.flatMap((row, index) => this.lines(row, index, width, numbers));
    // The answers stay in view under a long text; many answers scroll with it.
    const from = (first: number): Line[] => all.filter(line => line.row >= first);
    const afterText = lastIndex(rows, row => row.kind === "text") + 1;
    const buttons = lastIndex(rows, row => row.kind !== "choice") + 1;
    const everyAnswer = from(afterText);
    const firstPinned = model.question !== undefined && everyAnswer.length <= PINNED_CHOICES && everyAnswer.length + 3 <= height ? afterText : buttons;
    const answers = from(firstPinned);
    const pinned = answers.length <= PINNED_CHOICES ? answers : [];
    const body = pinned.length === 0 ? all : all.filter(line => line.row < firstPinned);
    const room = Math.max(1, height - pinned.length);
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
    return [
      ...(this.overflow ? [{ text: theme.dim(this.top > 0 ? `↑ ${this.top} more lines (PgUp)` : "") }] : []),
      ...body.slice(this.top, this.top + shown),
      ...(this.overflow ? [{ text: below > 0 ? theme.warning(`↓ ${below} more lines (PgDn)`) : "" }] : []),
      ...pinned,
    ];
  }

  render(width: number): string[] {
    const model = this.options.model();
    if (model === undefined) {
      this.key = undefined;
      this.overflow = false;
      this.spots = [];
      return [];
    }
    this.sync(model);
    const drawn = this.options.framed === true ? this.framed(model, width) : this.plain(model, width);
    this.drawn = drawn.map(line => line.row);
    return drawn.map(line => truncateToWidth(line.text, width));
  }

  /** In a window, which has a frame already. */
  private plain(model: PromptModel, width: number): { text: string; row?: number }[] {
    const { theme } = this.options;
    const hint = this.hints(model).map(({ text }) => text).join("  ");
    const title = truncateToWidth(model.title, Math.max(1, width - hint.length - 6));
    return [
      { text: `${theme.warning("──")} ${theme.bold(title)} ${theme.dim(`(${hint})`)}` },
      ...this.body(model, width, this.options.maxHeight() - 1),
    ];
  }

  /** A frame with the title and the keys in it; where that is too wide, a bar
   * at the left edge. */
  private framed(model: PromptModel, width: number): { text: string; row?: number }[] {
    const { theme } = this.options;
    const frame = width >= MIN_FRAME_WIDTH;
    const inner = Math.max(1, width - (frame ? 4 : 2));
    const edge = theme.warning;
    // One line in the frame, or as many as they need inside it.
    const hints: Hint[][] = [[]];
    const wide = (list: readonly Hint[]): number => visibleWidth(list.map(({ text }) => text).join(HINT_GAP));
    const every = this.hints(model);
    const usual = every.filter(({ text }) => text !== BACK);
    // Esc is the same everywhere, so it goes first when one line is too short.
    for (const hint of wide(every) > inner && wide(usual) <= inner ? usual : every) {
      const line = hints[hints.length - 1]!;
      if (line.length > 0 && wide([...line, hint]) > inner) hints.push([hint]);
      else line.push(hint);
    }
    const inBorder = frame && hints.length === 1;
    const chrome = 1 + hints.length + (frame && !inBorder ? 1 : 0);
    const body = this.body(model, inner, Math.max(1, this.options.maxHeight() - chrome));
    const hintLine = (line: readonly Hint[]): string => theme.dim(line.map(({ text }) => text).join(HINT_GAP));
    const inside = (text: string): string => frame ? `${edge("│")} ${truncateToWidth(text, inner, "…", true)} ${edge("│")}` : `${edge("▌")} ${text}`;
    const title = truncateToWidth(model.title, inner - (frame ? 1 : 0), "…");
    const [only = []] = hints;
    const onlyWidth = wide(only);
    const firstHint = 1 + body.length;
    this.spots = hints.flatMap((line, at) => {
      let from = 2;
      return line.flatMap(({ text, shortcut }): HintSpot[] => {
        const spot = { y: firstHint + at, from, to: from + visibleWidth(text) };
        from = spot.to + HINT_GAP.length;
        return shortcut === undefined ? [] : [{ ...spot, shortcut }];
      });
    });
    return [
      { text: frame ? `${edge("┌")} ${theme.bold(title)} ${edge(`${"─".repeat(Math.max(0, width - 4 - visibleWidth(title)))}┐`)}` : inside(theme.bold(title)) },
      ...body.map(line => ({ ...line, text: inside(line.text) })),
      ...(inBorder
        ? [{ text: `${edge("└")} ${hintLine(only)} ${edge(`${"─".repeat(Math.max(0, width - 4 - onlyWidth))}┘`)}` }]
        : hints.map(line => ({ text: inside(hintLine(line)) }))),
      ...(frame && !inBorder ? [{ text: edge(`└${"─".repeat(width - 2)}┘`) }] : []),
    ];
  }
}

const numberOf = (row: PromptRow): number | undefined => row.kind === "option" || row.kind === "input" ? row.number : undefined;

function lastIndex<T>(list: readonly T[], matches: (entry: T) => boolean): number {
  for (let index = list.length - 1; index >= 0; index--) if (matches(list[index]!)) return index;
  return -1;
}
