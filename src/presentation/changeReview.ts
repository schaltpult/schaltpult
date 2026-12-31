// The files a chat's tools reported as changed, for the review page of every
// client. It reads the transcript rows alone: what an agent changed without
// reporting a diff (a shell command, a subagent) is not in it, and the page
// says so. Rows come from the wire unchecked, so each field is checked here.

import { isObjectLike } from "../util/guards.js";
import { COMMAND_COPY } from "./commandCopy.js";
import { diffTotals, structuredChanges, structuredFiles, type StructuredChange, type StructuredFile } from "./diffView.js";

const review = COMMAND_COPY["transcript.reviewChanges"];

export const REVIEW_COPY = {
  action: review.label,
  title: review.title,
  empty: "No tool has reported a changed file.",
  scope: "Edits this chat's tools reported. Changes made by commands or subagents are not listed.",
  back: review.back,
  waiting: review.waiting,
} as const;

export type FileEdit = {
  readonly itemId: string;
  readonly toolCallId: string;
  readonly title: string;
  /** The tool has not ended, so the edit may still change or fail. */
  readonly running: boolean;
  /** Position in the tool's own list, which the host's diff commands name. */
  readonly diffIndex: number;
  /** The one comparison of the file, not one edit of several. */
  readonly only?: true;
  /** The captured diff, reduced to this file. */
  readonly block: Record<string, unknown>;
};

export type ChangedFile = {
  readonly path: string;
  /** Relative to the chat's directory where it lies inside. */
  readonly shownPath: string;
  /** The worktree it is in, with the path within it, where that is not the project's directory. */
  readonly group?: { readonly key: string; readonly title: string; readonly path: string };
  /** Added, Modified, Deleted, Moved, … */
  readonly kind: string;
  readonly edits: readonly FileEdit[];
};

export type ChangeReview = {
  readonly files: readonly ChangedFile[];
  /** Edits of failed tools; they are left out. */
  readonly failed: number;
};

type Slice = { readonly path: string; readonly kind: string; readonly block: Record<string, unknown> };

/** An agent names a file absolutely in one place and relatively in another. */
const samePath = (a: string | undefined, b: string | undefined): boolean =>
  a !== undefined && b !== undefined && a !== "" && b !== "" && (a === b || a.endsWith(`/${b}`) || b.endsWith(`/${a}`));

/** Every section of the patch goes to one change; what matches none stays with
 * the first, so that nothing is lost. */
function sectionsByChange(changes: readonly StructuredChange[], files: readonly StructuredFile[]): StructuredFile[][] {
  const groups: StructuredFile[][] = changes.map(() => []);
  files.forEach((file, position) => {
    let at = changes.findIndex(change => change.path === file.path);
    if (at === -1) at = changes.findIndex(change => samePath(change.path, file.path));
    if (at === -1 && files.length === changes.length) at = position;
    groups[Math.max(0, at)]!.push(file);
  });
  return groups;
}

/** Streaming repeats the same block many times; the work is done once. */
const slices = new WeakMap<object, readonly Slice[]>();
const totals = new WeakMap<object, { added: number; removed: number }>();

function slicesOf(block: Record<string, unknown>): readonly Slice[] {
  let known = slices.get(block);
  if (known === undefined) {
    known = slice(block);
    slices.set(block, known);
  }
  return known;
}

function slice(block: Record<string, unknown>): readonly Slice[] {
  const own = typeof block.path === "string" ? block.path : "";
  const changes = structuredChanges(block);
  if (changes === undefined) {
    return own === "" ? [] : [{ path: own, kind: block.oldText === null ? "Added" : "Modified", block }];
  }
  const facts = (change: StructuredChange) => ({
    path: typeof change.path === "string" && change.path !== "" ? change.path : own,
    kind: String(change.label ?? change.operation ?? "Modified"),
  });
  if (changes.length === 1) return [{ ...facts(changes[0]!), block }];
  const sections = sectionsByChange(changes, structuredFiles(block));
  // The whole patch belongs to no single file; an unreadable one is all there is to show.
  const { patchText, ...rest } = block;
  const base = block.patchInvalid === true ? { ...rest, patchText } : rest;
  return changes.map((change, index) => ({ ...facts(change), block: { ...base, changes: [change], files: sections[index] } }));
}

export function editTotals(edit: FileEdit): { added: number; removed: number } {
  let known = totals.get(edit.block);
  if (known === undefined) {
    known = diffTotals({ diffs: [edit.block] });
    totals.set(edit.block, known);
  }
  return known;
}

export function fileTotals(file: ChangedFile): { added: number; removed: number } {
  return file.edits.map(editTotals).reduce((sum, edit) => ({ added: sum.added + edit.added, removed: sum.removed + edit.removed }), { added: 0, removed: 0 });
}

function shown(path: string, directory: string | undefined): string {
  const base = directory?.replace(/[\\/]+$/, "") ?? "";
  return base !== "" && (path.startsWith(`${base}/`) || path.startsWith(`${base}\\`)) ? path.slice(base.length + 1) : path;
}

/** What became of the file over all its edits. */
function kindOf(kinds: readonly string[]): string {
  const last = kinds[kinds.length - 1]!;
  return last !== "Deleted" && kinds[0] === "Added" ? "Added" : last;
}

/** Files in the order of their first edit. */
export function reviewChanges(items: Iterable<object>, directory?: string): ChangeReview {
  const files = new Map<string, { path: string; kinds: string[]; edits: FileEdit[] }>();
  let failed = 0;
  for (const raw of items) {
    const item = raw as Record<string, unknown>;
    if (item.type !== "tool" || !Array.isArray(item.diffs)) continue;
    (item.diffs as unknown[]).forEach((block, diffIndex) => {
      if (!isObjectLike(block)) return;
      const parts = slicesOf(block as Record<string, unknown>);
      if (item.status === "failed") { failed += parts.length; return; }
      for (const part of parts) {
        const key = shown(part.path, directory);
        const file = files.get(key) ?? { path: part.path, kinds: [], edits: [] };
        files.set(key, file);
        file.kinds.push(part.kind);
        file.edits.push({
          itemId: String(item.id ?? ""), toolCallId: String(item.toolCallId ?? ""), title: String(item.title ?? ""),
          running: item.status !== "done" && item.status !== "cancelled", diffIndex, block: part.block,
        });
      }
    });
  }
  return {
    files: [...files].map(([shownPath, file]) => ({ path: file.path, shownPath, kind: kindOf(file.kinds), edits: file.edits })),
    failed,
  };
}

export function failedEditsText(failed: number): string {
  return failed === 0 ? "" : review.failedEdits({ count: failed });
}

export function reviewSummary(change: ChangeReview): string {
  const sum = change.files.map(fileTotals).reduce((all, file) => ({ added: all.added + file.added, removed: all.removed + file.removed }), { added: 0, removed: 0 });
  return review.summary({ files: change.files.length, added: sum.added, removed: sum.removed });
}
