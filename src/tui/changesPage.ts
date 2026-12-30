// "Review changes" in the terminal: the files, then all edits of one file.

import { SHARED_TERMS } from "../presentation/commandCopy.js";
import type { ChangedFile, ChangeReview } from "../presentation/changeReview.js";
import { editTotals, failedEditsText, fileTotals, REVIEW_COPY, reviewChanges, reviewSummary } from "../presentation/changeReview.js";
import { truncateToWidth, wrapTextWithAnsi } from "@earendil-works/pi-tui";
import { insertNotesLabel, notePlace, REVIEW_NOTE_COPY, reviewNotesText, type ReviewNote, type ReviewNotes } from "../presentation/reviewNotes.js";
import type { DiffLine } from "../presentation/lineDiff.js";
import type { MenuEntry, MenuPage } from "./chatMenu.js";
import type { TuiClient } from "./client.js";
import { cleanLine } from "./sanitize.js";
import type { Theme } from "./theme.js";
import type { Pickable } from "./views/linesView.js";
import { diffLines } from "./views/toolDetails.js";

export function chatReview(client: TuiClient): ChangeReview {
  return reviewChanges(client.feed.transcript.items(), client.feed.header()?.directory);
}

function counts(theme: Theme, { added, removed }: { added: number; removed: number }): string {
  return `${theme.success(`+${added}`)} ${theme.error(`-${removed}`)}`;
}

type Row = { readonly line: DiffLine; readonly edit: number };
type Drawn = { readonly lines: string[]; readonly picks: readonly Pickable[]; readonly rows: readonly Row[] };
export type ShownFile = {
  readonly path: string;
  readonly title: string;
  draw(width: number): Drawn;
};

/** The file `step` places after `path` in the list; undefined at its ends. */
export function shownFile(client: TuiClient, theme: Theme, path: string, notes: ReviewNotes, step = 0): ShownFile | undefined {
  const { files } = chatReview(client);
  const at = files.findIndex(file => file.shownPath === path);
  const file = at === -1 ? undefined : files[at + step];
  if (file === undefined) return undefined;
  return {
    path: file.shownPath,
    title: `${at + step + 1}/${files.length} ${cleanLine(file.shownPath)}  ${cleanLine(file.kind)}`,
    draw: width => drawFile(file, theme, width, notes.list().filter(note => note.path === file.shownPath)),
  };
}

function drawFile(file: ChangedFile, theme: Theme, width: number, notes: readonly ReviewNote[]): Drawn {
  const lines: string[] = [];
  const picks: Pickable[] = [];
  const rows: Row[] = [];
  file.edits.forEach((edit, index) => {
    if (index > 0) lines.push("");
    lines.push(truncateToWidth(`${theme.bold(`Edit ${index + 1} of ${file.edits.length}`)} ${counts(theme, editTotals(edit))}${edit.running ? theme.warning(" running") : ""} ${theme.dim(cleanLine(edit.title))}`, width));
    const top = lines.length;
    lines.push(...diffLines(edit.block, theme, width, (line, from, to) => {
      const pick = rows.push({ line, edit: index }) - 1;
      for (let row = from; row < to; row++) picks[top + row] = { pick, group: index };
    }));
  });
  if (notes.length > 0) lines.push("", theme.bold("Your comments"));
  for (const note of notes) lines.push(...wrapTextWithAnsi(`${theme.accent(cleanLine(notePlace(note)))}: ${cleanLine(note.text)}`, width));
  return { lines, picks, rows };
}

/** The chosen lines of a file, for a comment on them. */
export function chosenLines(file: ShownFile, first: number, last: number): readonly DiffLine[] {
  return file.draw(80).rows.slice(first, last + 1).map(row => row.line);
}

type ChangesHost = {
  notes(): ReviewNotes;
  view(path: string): void;
  /** Put a text into the message box; false when it cannot take it. */
  add(text: string): boolean;
  tell(text: string): void;
};

function commentEntries(host: ChangesHost): MenuEntry[] {
  const notes = host.notes();
  const count = notes.list().length;
  if (count === 0) return [];
  return [
    {
      id: "insert-comments", label: insertNotesLabel(count),
      run() {
        if (host.add(reviewNotesText(notes.list()))) notes.clear();
        else host.tell(REVIEW_NOTE_COPY.full);
      },
    },
    {
      id: "comments", label: "Remove a comment…",
      open: () => ({
        title: "Remove a comment", empty: SHARED_TERMS.emptyStates.panelEmpty.noComments,
        entries: () => notes.list().map(note => ({ id: note.id, label: cleanLine(notePlace(note)), detail: cleanLine(note.text), stays: true, run: () => notes.remove(note.id) })),
      }),
    },
  ];
}

export function changesPage(client: TuiClient, theme: Theme, host: ChangesHost): MenuPage {
  return {
    title: REVIEW_COPY.title,
    empty: REVIEW_COPY.empty,
    note: () => {
      const review = chatReview(client);
      return [review.files.length === 0 ? "" : reviewSummary(review), REVIEW_COPY.scope, failedEditsText(review.failed)].filter(text => text !== "").join(" ");
    },
    entries: () => [...commentEntries(host), ...chatReview(client).files.map(file => ({ file, total: fileTotals(file) })).map(({ file, total }) => ({
      id: file.shownPath,
      label: `${cleanLine(file.shownPath)}  (${cleanLine(file.kind)})`,
      ...(total.added + total.removed === 0 ? {} : { mark: counts(theme, total) }),
      run: () => host.view(file.shownPath),
    }))],
  };
}

/** The note above a list, cut to a few lines. */
export const noteLines = (note: string, theme: Theme, width: number): string[] => wrapTextWithAnsi(theme.dim(note), width).slice(0, 4);
