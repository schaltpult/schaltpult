// "Find in this chat": which rows of a transcript hold a text, folded parts
// included. Every client asks here; how a row unfolds and how a match is marked
// is the client's own. Rows come from the wire unchecked.

import { fieldsOf } from "../util/guards.js";
import { structuredChanges, structuredFiles } from "./diffView.js";
import { lineDiff } from "./lineDiff.js";

export const FIND_COPY = {
  action: "Find in this chat…",
  help: "Search the messages and the tools, folded ones too",
  label: "Find in this chat",
  previous: "Previous match",
  next: "Next match",
  close: "Close",
  none: "Nothing found",
} as const;

/** The text as it was typed, in any case; a blank stands for any blanks and
 * line breaks. Undefined for a query without a text. */
export function findPattern(query: string): RegExp | undefined {
  const words = query.trim().split(/\s+/).filter(word => word !== "").map(word => word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  return words.length === 0 ? undefined : new RegExp(words.join("\\s+"), "iu");
}

const textOf = (value: unknown): string => typeof value === "string" ? value : "";
const listOf = (value: unknown): readonly Record<string, unknown>[] => Array.isArray(value) ? value.map(fieldsOf) : [];

type Holds = (...texts: readonly unknown[]) => boolean;

/** Only the lines a diff shows, not the rest of the file. */
function diffHolds(block: Record<string, unknown>, holds: Holds): boolean {
  if (holds(block.path)) return true;
  const changes = structuredChanges(block);
  if (changes !== undefined) {
    if (changes.some(change => holds(change.label, change.oldPath, change.path))) return true;
    if (block.patchInvalid === true) return holds(block.patchText);
    return structuredFiles(block).some(file => file.hunks.some(hunk => holds(hunk.lines.map(line => line.text).join("\n"))));
  }
  if (typeof block.newText !== "string" || block.oldTruncated === true || block.newTruncated === true) return false;
  // Comparing two files takes long; most hold the text nowhere.
  if (!holds(block.oldText, block.newText)) return false;
  const diff = lineDiff(typeof block.oldText === "string" ? block.oldText : null, block.newText);
  return !("tooLarge" in diff) && diff.hunks.some(hunk => holds(hunk.lines.map(line => line.text).join("\n")));
}

export function rowHolds(item: object, pattern: RegExp): boolean {
  const row = fieldsOf(item);
  const holds: Holds = (...texts) => texts.some(text => pattern.test(textOf(text)));
  switch (row.type) {
    case "user": return holds(row.text) || listOf(row.attachments).some(file => holds(file.name));
    case "tool":
      return holds(row.title, row.content, row.rawInput, row.rawOutput)
        || listOf(row.locations).some(place => holds(place.path))
        || listOf(row.blocks).some(block => holds(block.label))
        || listOf(row.terminals).some(terminal => holds(terminal.command, terminal.text))
        || listOf(row.diffs).some(block => diffHolds(block, holds));
    case "plan": return holds(row.markdown) || listOf(row.entries).some(entry => holds(entry.content));
    case "sessionMessage": return holds(row.label, row.content);
    case "image": return holds(row.alt, row.title);
    case "placeholder": return holds(row.label);
    default: return holds(row.text, row.subLine);
  }
}

export type FindPlace = {
  /** Rows with the text, and which of them this is, from 1. */
  readonly row: number;
  readonly rows: number;
  /** The same for the places inside this row. */
  readonly match: number;
  readonly matches: number;
  /** Rows with the text that a display mode hides. */
  readonly hidden: number;
};

export function findPlaceText({ row, rows, match, matches, hidden }: FindPlace): string {
  const more = hidden === 0 ? "" : ` (${hidden} hidden)`;
  if (rows === 0) return FIND_COPY.none + more;
  return `${row} of ${rows}${matches > 1 ? `, place ${match} of ${matches}` : ""}${more}`;
}
