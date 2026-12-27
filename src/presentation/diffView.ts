// The captured diffs of a tool row as lines, for every client. The fields come
// from the wire unchecked, so each is checked here.

import { isObjectLike, isPlainObject } from "../util/guards.js";
import { lineDiff, type LineDiffResult, type LineDiffTooLarge } from "./lineDiff.js";

export type StructuredHunkLine = { op: " " | "+" | "-"; text: string; oldNo?: number; newNo?: number };
export type StructuredHunk = { header?: string; lines: StructuredHunkLine[] };
export type StructuredFile = { path?: string; oldPath?: string; operation?: string; hunks: StructuredHunk[] };
export type StructuredChange = { operation?: string; label?: string; path?: string; oldPath?: string; fileType?: string };

export function structuredChanges(d: Record<string, unknown>): StructuredChange[] | undefined {
  if (!Array.isArray(d.changes)) return undefined;
  return d.changes.filter((entry): entry is StructuredChange =>
    isPlainObject(entry));
}

export function structuredFiles(d: Record<string, unknown>): StructuredFile[] {
  if (!Array.isArray(d.files)) return [];
  const out: StructuredFile[] = [];
  for (const entry of d.files) {
    if (!isPlainObject(entry)) continue;
    const file = entry;
    const hunks: StructuredHunk[] = [];
    if (Array.isArray(file.hunks)) {
      for (const rawHunk of file.hunks) {
        if (!isPlainObject(rawHunk)) continue;
        const hunk = rawHunk;
        const lines: StructuredHunkLine[] = [];
        if (Array.isArray(hunk.lines)) {
          for (const rawLine of hunk.lines) {
            if (!isPlainObject(rawLine)) continue;
            const line = rawLine;
            if ((line.op !== " " && line.op !== "+" && line.op !== "-") || typeof line.text !== "string") continue;
            lines.push({
              op: line.op,
              text: line.text,
              ...(typeof line.oldNo === "number" ? { oldNo: line.oldNo } : {}),
              ...(typeof line.newNo === "number" ? { newNo: line.newNo } : {}),
            });
          }
        }
        hunks.push({
          ...(typeof hunk.header === "string" ? { header: hunk.header } : {}),
          lines,
        });
      }
    }
    out.push({
      ...(typeof file.path === "string" ? { path: file.path } : {}),
      ...(typeof file.oldPath === "string" ? { oldPath: file.oldPath } : {}),
      ...(typeof file.operation === "string" ? { operation: file.operation } : {}),
      hunks,
    });
  }
  return out;
}

export function structuredResult(files: readonly StructuredFile[]): LineDiffResult {
  const hunks = files.flatMap((file) => file.hunks.map((hunk) => ({ lines: hunk.lines })));
  let added = 0;
  let removed = 0;
  for (const hunk of hunks) {
    for (const line of hunk.lines) {
      if (line.op === "+") added++;
      else if (line.op === "-") removed++;
    }
  }
  return { hunks, added, removed };
}

const compared = new WeakMap<object, LineDiffResult | LineDiffTooLarge>();

/** The lines of a captured old/new text; undefined when a side is missing or
 * cut. Comparing is slow and the same block is asked for again and again, so
 * the result stays as long as the block does. */
export function blockDiff(block: Record<string, unknown>): LineDiffResult | LineDiffTooLarge | undefined {
  if (typeof block.newText !== "string" || block.oldTruncated === true || block.newTruncated === true) return undefined;
  let known = compared.get(block);
  if (known === undefined) {
    known = lineDiff(typeof block.oldText === "string" ? block.oldText : null, block.newText);
    compared.set(block, known);
  }
  return known;
}

/** Summed added/removed over the item's comparable diffs — the same numbers
 * the inline blocks show. A truncated side is skipped: its text is partial. */
export function diffTotals(item: object): { added: number; removed: number } {
  const listed = (item as { diffs?: unknown }).diffs;
  const diffs: readonly unknown[] = Array.isArray(listed) ? listed : [];
  let added = 0;
  let removed = 0;
  for (const entry of diffs) {
    if (!isObjectLike(entry)) continue;
    const d = entry;
    const structured = structuredChanges(d);
    if (structured !== undefined) {
      const result = structuredResult(structuredFiles(d));
      added += result.added;
      removed += result.removed;
      continue;
    }
    const out = blockDiff(d);
    if (out === undefined) continue;
    added += out.added;
    removed += out.removed;
  }
  return { added, removed };
}
