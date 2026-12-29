// Exact reverse application of one parsed `git_patch` file to the
// text currently on disk. The native "Review diff" only opens when this
// succeeds AND the reconstructed old text forward-applies to the file exactly;
// anything less is refused (the caller does not offer the action).
//
// Pure: no fs, no path resolution, no host imports. Line text keeps its `\r`
// so a CRLF file and a patch written against it compare byte-for-byte.

import type { GitPatchFile } from "./gitPatch.js";

type ReverseApplyResult =
  | { ok: true; oldText: string }
  | { ok: false; reason: string };

type TextLines = { lines: string[]; trailingNewline: boolean };

function splitTextLines(text: string): TextLines {
  if (text === "") return { lines: [], trailingNewline: false };
  const lines = text.split("\n");
  const trailingNewline = text.endsWith("\n");
  if (trailingNewline) lines.pop();
  return { lines, trailingNewline };
}

function joinLines(lines: readonly string[], trailingNewline: boolean): string {
  if (lines.length === 0) return "";
  return lines.join("\n") + (trailingNewline ? "\n" : "");
}

function lastLineOfSide(file: GitPatchFile, side: "old" | "new"): { line?: GitPatchFile["hunks"][number]["lines"][number] } {
  const lastHunk = file.hunks[file.hunks.length - 1];
  if (lastHunk === undefined) return {};
  for (let i = lastHunk.lines.length - 1; i >= 0; i--) {
    const line = lastHunk.lines[i]!;
    if (side === "old" ? line.op === " " || line.op === "-" : line.op === " " || line.op === "+") {
      return { line };
    }
  }
  return {};
}

/** A side ends inside the last hunk when its covered range reaches there. */
function endsInLastHunk(file: GitPatchFile, side: "old" | "new", lineCount: number): boolean {
  const lastHunk = file.hunks[file.hunks.length - 1];
  if (lastHunk === undefined) return false;
  // A zero-count range names the line before the change; its last implicated line is the range start.
  const lastLine = (start: number, count: number): number => start + (count === 0 ? 0 : count - 1);
  const end = side === "old"
    ? lastLine(lastHunk.oldStart, lastHunk.oldCount)
    : lastLine(lastHunk.newStart, lastHunk.newCount);
  return end >= lineCount;
}

/**
 * Reverse-apply one file's hunks to `newText` (the file on disk). The hunks
 * must all match the new-side lines exactly and must not overlap; the
 * reconstructed old text is then forward-applied and compared to `newText`
 * again, so "succeeded" means "round-trips exactly".
 */
export function reverseApplyFile(file: GitPatchFile, newText: string): ReverseApplyResult {
  if (file.operation !== "modify") return { ok: false, reason: "not a modify diff" };
  if (file.hunks.length === 0) return { ok: false, reason: "no textual hunks" };
  const parsed = splitTextLines(newText);
  const oldLines: string[] = [];
  let newIndex = 0;
  for (const hunk of file.hunks) {
    if (hunk.newStart < 1 && hunk.newCount > 0) return { ok: false, reason: "invalid hunk range" };
    // A zero-length range names the line *before* the change, not the first line.
    const start = hunk.newCount === 0 ? hunk.newStart : hunk.newStart - 1;
    if (start < newIndex) return { ok: false, reason: "overlapping hunks" };
    if (start > parsed.lines.length) return { ok: false, reason: "hunk starts past the file" };
    for (; newIndex < start; newIndex++) oldLines.push(parsed.lines[newIndex]!);
    for (const line of hunk.lines) {
      if (line.op === " ") {
        if (parsed.lines[newIndex] !== line.text) return { ok: false, reason: "context mismatch" };
        oldLines.push(line.text);
        newIndex++;
      } else if (line.op === "+") {
        if (parsed.lines[newIndex] !== line.text) return { ok: false, reason: "added line mismatch" };
        newIndex++;
      } else {
        oldLines.push(line.text);
      }
    }
  }
  for (; newIndex < parsed.lines.length; newIndex++) oldLines.push(parsed.lines[newIndex]!);

  const oldLast = lastLineOfSide(file, "old").line;
  const oldTrailing = endsInLastHunk(file, "old", oldLines.length)
    ? oldLast?.noNewline !== true
    : parsed.trailingNewline;
  const oldText = joinLines(oldLines, oldTrailing);

  const forward = applyToOld(file, oldText);
  if (!forward.ok) return forward;
  if (forward.text !== newText) return { ok: false, reason: "round trip mismatch" };
  return { ok: true, oldText };
}

/** Forward application used only for the exactness check above. */
function applyToOld(file: GitPatchFile, oldText: string): { ok: true; text: string } | { ok: false; reason: string } {
  const parsed = splitTextLines(oldText);
  const out: string[] = [];
  let oldIndex = 0;
  for (const hunk of file.hunks) {
    if (hunk.oldStart < 1 && hunk.oldCount > 0) return { ok: false, reason: "invalid hunk range" };
    const start = hunk.oldCount === 0 ? hunk.oldStart : hunk.oldStart - 1;
    if (start < oldIndex) return { ok: false, reason: "overlapping hunks" };
    if (start > parsed.lines.length) return { ok: false, reason: "hunk starts past the old file" };
    for (; oldIndex < start; oldIndex++) out.push(parsed.lines[oldIndex]!);
    for (const line of hunk.lines) {
      if (line.op === " ") {
        if (parsed.lines[oldIndex] !== line.text) return { ok: false, reason: "context mismatch" };
        out.push(line.text);
        oldIndex++;
      } else if (line.op === "-") {
        if (parsed.lines[oldIndex] !== line.text) return { ok: false, reason: "removed line mismatch" };
        oldIndex++;
      } else {
        out.push(line.text);
      }
    }
  }
  for (; oldIndex < parsed.lines.length; oldIndex++) out.push(parsed.lines[oldIndex]!);
  const newLast = lastLineOfSide(file, "new").line;
  const trailing = endsInLastHunk(file, "new", out.length)
    ? newLast?.noNewline !== true
    : parsed.trailingNewline;
  return { ok: true, text: joinLines(out, trailing) };
}
