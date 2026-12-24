// Notes on lines of "Review changes": the user writes them while reading, and
// they go into the message box together. Kept by the client until then.

import { fenced, fileReference } from "./fileReferences.js";

export const REVIEW_NOTE_COPY = {
  hint: "Click a line to comment on it; Shift+click extends the selection. With the keyboard: arrow keys, Shift+arrow keys, Enter.",
  full: "The message box cannot take the comments now, or they are too long for one message.",
  placeholder: "What should change here?",
  save: "Add comment",
  cancel: "Cancel",
  remove: "Remove comment",
  label: "Comment on the selected lines",
} as const;

export type NotedLine = { readonly op: " " | "+" | "-"; readonly text: string; readonly oldNo?: number; readonly newNo?: number };

export type ReviewNote = {
  readonly id: string;
  /** Relative to the chat's directory. */
  readonly path: string;
  readonly lines: readonly NotedLine[];
  readonly text: string;
};

/** More quoted lines than this say no more than the line numbers. */
const MAX_QUOTED_LINES = 12;

/** The new file's numbers; for removed lines alone, the old file's. */
export function notePlace(note: Pick<ReviewNote, "path" | "lines">): string {
  const numbers = (key: "newNo" | "oldNo"): number[] => note.lines.flatMap(line => line[key] === undefined ? [] : [line[key]]);
  const next = numbers("newNo");
  const old = next.length > 0 ? [] : numbers("oldNo");
  const found = next.length > 0 ? next : old;
  const range = found.length === 0 ? undefined : { first: Math.min(...found), last: Math.max(...found) };
  return `${fileReference(note.path, range)}${old.length > 0 ? " (removed)" : ""}`;
}

/** The one message made of all notes, in the order of the files. */
export function reviewNotesText(notes: readonly ReviewNote[]): string {
  return notes.map(note => {
    const shown = note.lines.slice(0, MAX_QUOTED_LINES).map(line => `${line.op}${line.text}`);
    if (note.lines.length > MAX_QUOTED_LINES) shown.push(` … ${note.lines.length - MAX_QUOTED_LINES} more lines`);
    return `${notePlace(note)}\n${fenced(shown.join("\n"), "diff")}\n${note.text.trim()}\n`;
  }).join("\n");
}

export const insertNotesLabel = (count: number): string => `Put ${count === 1 ? "1 comment" : `${count} comments`} into the message`;

/** A comment being written; it survives closing the panel. */
export type NoteDraft = Omit<ReviewNote, "id">;

export type ReviewNotes = {
  list(): readonly ReviewNote[];
  add(note: Omit<ReviewNote, "id">): ReviewNote | undefined;
  remove(id: string): void;
  clear(): void;
  draft(): NoteDraft | undefined;
  setDraft(draft: NoteDraft | undefined): void;
};

export function createReviewNotes(): ReviewNotes {
  let notes: readonly ReviewNote[] = [];
  let draft: NoteDraft | undefined;
  let last = 0;
  return {
    list: () => notes,
    add(note) {
      if (note.text.trim() === "" || note.lines.length === 0) return undefined;
      const added = { ...note, id: `note-${++last}` };
      notes = [...notes, added];
      return added;
    },
    remove(id) { notes = notes.filter(note => note.id !== id); },
    clear() { notes = []; },
    draft: () => draft,
    setDraft(next) { draft = next; },
  };
}
