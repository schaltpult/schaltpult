// A bounded, dependency-free line diff for the browser's
// tool rows. Pure — no DOM, no host state. The renderer turns each DiffLine
// into text-only nodes; this module never produces markup.
//
// Bound: an LCS table over (oldLines + 1) × (newLines + 1) cells, each side
// capped at `maxLines` (default 2000). Beyond the cap nothing is compared; a
// linear prefix/suffix trim gives a cheap, documented approximation instead.

export type DiffOp = " " | "+" | "-";

export interface DiffLine {
  op: DiffOp;
  text: string;
  /** 1-based number in the old text; absent on added lines. */
  oldNo?: number;
  /** 1-based number in the new text; absent on removed lines. */
  newNo?: number;
}

export interface DiffHunk {
  lines: DiffLine[];
}

export interface LineDiffResult {
  hunks: DiffHunk[];
  added: number;
  removed: number;
}

/** `added` / `removed` are an upper bound from a prefix/suffix trim, never a
 * full comparison — the cap exists so a huge diff cannot block the renderer. */
export interface LineDiffTooLarge {
  tooLarge: true;
  added: number;
  removed: number;
}

const DIFF_CONTEXT = 3;
const DIFF_MAX_LINES = 2000;

export interface LineDiffOptions {
  /** Unchanged lines kept on each side of a change (default 3). */
  context?: number;
  /** Per-side line cap before the fallback (default 2000). */
  maxLines?: number;
}

/** Splits on `\n`, folds CRLF, and never invents a phantom last line for a
 * trailing newline: "" is zero lines and "a\n" is one. */
export function splitLines(text: string): string[] {
  if (text === "") return [];
  const normalized = text.replace(/\r\n/g, "\n");
  const lines = normalized.split("\n");
  if (normalized.endsWith("\n")) lines.pop();
  return lines;
}

/** Cheap counts for the over-cap path: trim the common prefix and suffix and
 * report what is left on each side. Exact for pure inserts, deletes and single
 * middle edits; an upper bound for anything more entangled. */
function boundedCounts(oldLines: readonly string[], newLines: readonly string[]): { added: number; removed: number } {
  const limit = Math.min(oldLines.length, newLines.length);
  let prefix = 0;
  while (prefix < limit && oldLines[prefix] === newLines[prefix]) prefix++;
  let suffix = 0;
  while (suffix < limit - prefix && oldLines[oldLines.length - 1 - suffix] === newLines[newLines.length - 1 - suffix]) suffix++;
  return {
    removed: oldLines.length - prefix - suffix,
    added: newLines.length - prefix - suffix,
  };
}

/** LCS over lines, then a backtrack that emits removals before additions so a
 * rewritten block reads "- old… + new…". */
function compareLines(oldLines: readonly string[], newLines: readonly string[]): DiffLine[] {
  const n = oldLines.length;
  const m = newLines.length;
  const width = m + 1;
  // (n + 1) × (m + 1) LCS lengths; the cap keeps the largest value at 2000,
  // so a Uint16Array of at most ~8 MB is enough.
  const table = new Uint16Array((n + 1) * width);
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      table[i * width + j] = oldLines[i] === newLines[j]
        ? table[(i + 1) * width + j + 1]! + 1
        : Math.max(table[(i + 1) * width + j]!, table[i * width + j + 1]!);
    }
  }
  const ops: DiffLine[] = [];
  let i = 0;
  let j = 0;
  while (i < n || j < m) {
    if (i < n && j < m && oldLines[i] === newLines[j]) {
      ops.push({ op: " ", text: oldLines[i]!, oldNo: i + 1, newNo: j + 1 });
      i++;
      j++;
    } else if (j >= m || (i < n && table[(i + 1) * width + j]! >= table[i * width + j + 1]!)) {
      ops.push({ op: "-", text: oldLines[i]!, oldNo: i + 1 });
      i++;
    } else {
      ops.push({ op: "+", text: newLines[j]!, newNo: j + 1 });
      j++;
    }
  }
  return ops;
}

/** Groups the op list into hunks with `context` unchanged lines on each side.
 * Ranges that touch or overlap merge, which is the unified-diff rule: a gap of
 * at most 2 × context stays in one hunk, a wider gap becomes an ellipsis. */
function buildHunks(ops: readonly DiffLine[], context: number): DiffHunk[] {
  const ranges: Array<[number, number]> = [];
  for (let i = 0; i < ops.length; i++) {
    if (ops[i]!.op === " ") continue;
    const start = Math.max(0, i - context);
    let end = i;
    while (end + 1 < ops.length && ops[end + 1]!.op !== " ") end++;
    const stop = Math.min(ops.length - 1, end + context);
    const last = ranges[ranges.length - 1];
    if (last !== undefined && start <= last[1] + 1) last[1] = Math.max(last[1], stop);
    else ranges.push([start, stop]);
    i = end;
  }
  return ranges.map(([start, stop]) => ({ lines: ops.slice(start, stop + 1) }));
}

/**
 * Line diff of `oldText` (null = a new file) against `newText`.
 *
 * Cost: O(n × m) time and memory over the capped line counts, plus O(n + m)
 * for the hunk pass. Over the cap it is O(n + m) and returns `tooLarge`.
 */
export function lineDiff(
  oldText: string | null,
  newText: string,
  opts: LineDiffOptions = {},
): LineDiffResult | LineDiffTooLarge {
  const context = Math.max(0, opts.context ?? DIFF_CONTEXT);
  const maxLines = Math.max(1, opts.maxLines ?? DIFF_MAX_LINES);
  const oldLines = oldText === null ? [] : splitLines(oldText);
  const newLines = splitLines(newText);
  if (oldLines.length > maxLines || newLines.length > maxLines) {
    return { tooLarge: true, ...boundedCounts(oldLines, newLines) };
  }
  const ops = compareLines(oldLines, newLines);
  let added = 0;
  let removed = 0;
  for (const line of ops) {
    if (line.op === "+") added++;
    else if (line.op === "-") removed++;
  }
  return { hunks: buildHunks(ops, context), added, removed };
}
