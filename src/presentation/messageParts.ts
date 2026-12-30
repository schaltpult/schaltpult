// Texts that other places put into the message box: a quote, a selection, a
// problem, the notes of a review. One wording for every client.

import { COMMAND_COPY } from "./commandCopy.js";
import { fenced, fileReference, type LineRange } from "./fileReferences.js";

const quote = COMMAND_COPY["transcript.quote"];

export const QUOTE_COPY = {
  action: quote.label,
  help: quote.help,
} as const;

/** Markdown blockquote lines (`> …`, empty lines as `>`), without trailing spacing. */
export function quoteBlock(text: string): string {
  return text.split("\n").map(line => line === "" ? ">" : `> ${line}`).join("\n");
}

/** Markdown quote; the answer to it starts below. Normalizes CRLF and outer blank space. */
export function quoted(text: string): string {
  const lines = text.replace(/\r\n?/g, "\n").replace(/^\n+|\s+$/g, "").split("\n");
  return lines.join("") === "" ? "" : `${quoteBlock(lines.join("\n"))}\n\n`;
}

/** The draft with a part added on a line of its own at the end. */
export function withPart(draft: string, part: string): string {
  if (draft.trim() === "") return part;
  return `${draft.replace(/\s+$/, "")}\n\n${part}`;
}

export function selectionPart(path: string, lines: LineRange, text: string, language: string): string {
  return `${fileReference(path, lines)}\n${fenced(text, language)}\n`;
}

export function filePart(paths: readonly string[]): string {
  return `${paths.map(path => fileReference(path)).join(" ")} `;
}

export type Problem = { readonly severity: string; readonly message: string; readonly source?: string; readonly lines: LineRange };

export function problemPart(path: string, problems: readonly Problem[]): string {
  return `${problems.map(problem =>
    `${fileReference(path, problem.lines)}: ${problem.severity}${problem.source === undefined ? "" : ` (${problem.source})`}: ${problem.message.replace(/\s+/g, " ").trim()}`).join("\n")}\n`;
}
