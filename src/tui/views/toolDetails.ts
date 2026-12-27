// What an opened tool row shows: files, input, text, diffs, terminals, output.

import { truncateToWidth, wrapTextWithAnsi } from "@earendil-works/pi-tui";
import { blockDiff, structuredChanges, structuredFiles, structuredResult } from "../../presentation/diffView.js";
import { type DiffLine } from "../../presentation/lineDiff.js";
import type { ToolItem } from "../../timeline/types.js";
import { cleanLine, cleanText } from "../sanitize.js";
import type { Theme } from "../theme.js";

const INDENT = "  ";

/** Click this to copy `text`. */
export type CopyTarget = { readonly line: number; readonly from: number; readonly text: string };
/** Click this line to go to the conversation; without a childId the root one. */
export type SessionLine = { readonly line: number; readonly childId?: string };
export const COPY_WORD = "copy";
export type ToolDetails = { readonly lines: string[]; readonly copies: readonly CopyTarget[]; readonly sessions: readonly SessionLine[] };

/** One captured diff; every line starts with the indent. `onLine` learns which
 * of the returned lines, `to` excluded, show a line of the file. */
export function diffLines(block: Record<string, unknown>, theme: Theme, width: number, onLine?: (line: DiffLine, from: number, to: number) => void): string[] {
  const inner = Math.max(1, width - INDENT.length);
  const lines: string[] = [];
  const add = (...added: readonly string[]): void => { lines.push(...added.map(line => INDENT + line)); };
  const plain = (text: string): void => add(...wrapTextWithAnsi(cleanText(text).trimEnd(), inner));
  const note = (text: string): void => add(theme.warning(truncateToWidth(text, inner)));
  const word = (value: unknown): string => typeof value === "string" ? value : "";

  function diffLine(line: DiffLine): void {
    const number = String(line.newNo ?? line.oldNo ?? "").padStart(5);
    const style = line.op === "+" ? theme.added : line.op === "-" ? theme.removed : (text: string) => text;
    // A cut line would hide a change, so long lines wrap below their number.
    const from = lines.length;
    const [first = "", ...rest] = wrapTextWithAnsi(cleanText(line.text) || " ", Math.max(1, inner - 8));
    add(`${theme.dim(number)} ${style(`${line.op} ${first}`)}`, ...rest.map(part => `${" ".repeat(5)} ${style(`  ${part}`)}`));
    onLine?.(line, from, lines.length);
  }

  function hunks(list: readonly { lines: readonly DiffLine[] }[]): void {
    list.forEach((hunk, index) => {
      if (index > 0) add(theme.dim("   …"));
      hunk.lines.forEach(diffLine);
    });
  }

  const changes = structuredChanges(block);
  if (changes !== undefined) {
    for (const change of changes) {
      const moved = change.oldPath ? `${change.oldPath} → ` : "";
      add(theme.bold(truncateToWidth(cleanLine(`${change.label ?? change.operation ?? ""} ${moved}${change.path ?? ""}`), inner)));
    }
    if (block.patchInvalid === true) plain(word(block.patchText));
    else hunks(structuredResult(structuredFiles(block)).hunks);
    if (block.patchTruncated === true) note("The rest of this diff was not kept.");
    return lines;
  }
  const diff = blockDiff(block);
  const totals = diff === undefined ? "" : ` +${diff.added} -${diff.removed}`;
  add(theme.bold(truncateToWidth(`${cleanLine(word(block.path))}${totals}`, inner)));
  if (diff === undefined) note("This diff is too large to show.");
  else if ("tooLarge" in diff) note("This diff has too many lines to compare.");
  else hunks(diff.hunks);
  return lines;
}

export function toolDetails(item: ToolItem, theme: Theme, width: number): ToolDetails {
  const inner = Math.max(1, width - INDENT.length);
  const lines: string[] = [];
  const copies: CopyTarget[] = [];
  const sessions: SessionLine[] = [];
  const add = (...added: readonly string[]): void => { lines.push(...added.map(line => INDENT + line)); };
  const plain = (text: string): void => add(...wrapTextWithAnsi(cleanText(text).trimEnd(), inner));
  const note = (text: string): void => add(theme.warning(truncateToWidth(text, inner)));
  const section = (name: string, text: string, cut: boolean): void => {
    if (text.trim() === "") return;
    if (cut) add(theme.bold(name));
    else {
      copies.push({ line: lines.length, from: INDENT.length + name.length + 2, text });
      add(`${theme.bold(name)}  ${theme.dim(COPY_WORD)}`);
    }
    plain(text);
    if (cut) note("The rest was not kept.");
  };

  for (const place of item.locations ?? []) plain(`${place.path}${place.line === undefined ? "" : `:${place.line}`}`);
  for (const block of item.blocks ?? []) {
    if (block.kind !== "session") continue;
    if (block.open === undefined) { plain(cleanLine(block.label)); continue; }
    sessions.push({ line: lines.length, ...block.open });
    add(theme.accent(truncateToWidth(`Open conversation: ${cleanLine(block.label)}`, inner)));
  }
  section("Input", item.rawInput ?? "", item.rawInputTruncated === true);
  if (item.content.trim() !== "") plain(item.content);

  for (const block of item.diffs ?? []) lines.push(...diffLines({ ...block }, theme, width));

  for (const terminal of item.terminals ?? []) {
    if (terminal.command !== undefined) plain(`$ ${terminal.command}`);
    if (terminal.truncated) note("The start of this output was not kept.");
    if (terminal.text.trim() !== "") plain(terminal.text);
    add(theme.dim(truncateToWidth(cleanLine(terminal.statusLabel), inner)));
  }
  section("Output", item.rawOutput ?? "", item.rawOutputTruncated === true);
  return { lines: lines.length === 0 ? [INDENT + theme.dim("No details.")] : lines, copies, sessions };
}
