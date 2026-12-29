// One question at a time, answered in one line. A secret is drawn as dots.

import { CURSOR_MARKER, Input, renderFakeCursor, wrapTextWithAnsi, type Component, type Focusable } from "@earendil-works/pi-tui";
import { cleanLine } from "../sanitize.js";
import type { Theme } from "../theme.js";

export type Question = {
  /** Cleaned lines above the field. */
  readonly intro: readonly string[];
  readonly label: string;
  /** Why the last answer was refused. */
  readonly problem?: string;
  secret?(value: string): boolean;
  mayBeEmpty?: boolean;
  answer(value: string): void;
};

const MAX_DOTS = 40;

export class PromptView implements Component, Focusable {
  focused = false;
  private readonly input = new Input({ prompt: "> " });
  private question: Question | undefined;
  private busy: string | undefined;

  constructor(private readonly theme: Theme) {
    this.input.onSubmit = value => {
      if (this.busy !== undefined || this.question === undefined) return;
      if (value.trim() !== "" || this.question.mayBeEmpty === true) this.question.answer(value);
    };
  }

  ask(question: Question): void {
    this.busy = undefined;
    this.question = question;
    this.input.setValue("");
  }

  /** The answer is on its way; keys are ignored until the next question. */
  wait(text: string): void {
    this.busy = text;
    this.input.setValue("");
  }

  handleInput(data: string): void {
    if (this.busy === undefined) this.input.handleInput(data);
  }

  invalidate(): void { this.input.invalidate(); }

  render(width: number): string[] {
    const { theme, question } = this;
    if (this.busy !== undefined || question === undefined) return ["", this.busy ?? ""];
    const value = this.input.getValue();
    this.input.focused = this.focused;
    const field = question.secret?.(value) === true
      ? [`> ${"•".repeat(Math.min(value.length, MAX_DOTS, Math.max(0, width - 4)))}${this.focused ? CURSOR_MARKER + renderFakeCursor(" ") : ""}`]
      : this.input.render(width);
    return [
      "",
      ...question.intro.flatMap(line => wrapTextWithAnsi(line, width)),
      "",
      ...(question.problem === undefined ? [] : [...wrapTextWithAnsi(theme.error(cleanLine(question.problem)), width), ""]),
      theme.bold(question.label),
      ...field,
    ];
  }
}
