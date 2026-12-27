// A read-only look at one project file: numbered lines, long ones wrapped.

import { wrapTextWithAnsi } from "@earendil-works/pi-tui";
import { cleanText } from "../sanitize.js";
import type { Theme } from "../theme.js";
import { LinesView } from "./linesView.js";

export function createFileView(options: { theme: Theme; text: string; height(): number; scrollbars(): boolean; onKey(data: string): void }): LinesView {
  const { theme, text, ...rest } = options;
  const source = cleanText(text).split("\n");
  const digits = String(source.length).length;
  /** The file never changes, so each width is wrapped once: with and without the scrollbar. */
  const drawn = new Map<number, string[]>();
  const wrap = (width: number): string[] => source.flatMap((line, at) => {
    const parts = line.length <= width && /^[ -~]*$/.test(line) ? [line] : wrapTextWithAnsi(line || " ", width);
    return parts.map((part, index) => `${theme.dim((index === 0 ? String(at + 1) : "").padStart(digits))} ${part}`);
  });
  return new LinesView({
    ...rest, theme,
    lines(width) {
      const known = drawn.get(width);
      if (known !== undefined) return known;
      if (drawn.size > 1) drawn.clear();
      const lines = wrap(Math.max(1, width - digits - 1));
      drawn.set(width, lines);
      return lines;
    },
  });
}
