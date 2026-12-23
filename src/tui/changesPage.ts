// "Review changes" in the terminal: the files, then all edits of one file.

import type { ChangedFile, ChangeReview } from "../presentation/changeReview.js";
import { editTotals, failedEditsText, fileTotals, REVIEW_COPY, reviewChanges, reviewSummary } from "../presentation/changeReview.js";
import { truncateToWidth, wrapTextWithAnsi } from "@earendil-works/pi-tui";
import type { MenuPage } from "./chatMenu.js";
import type { TuiClient } from "./client.js";
import { cleanLine } from "./sanitize.js";
import type { Theme } from "./theme.js";
import { diffLines } from "./views/toolDetails.js";

export function chatReview(client: TuiClient): ChangeReview {
  return reviewChanges(client.feed.transcript.items(), client.feed.header()?.directory);
}

function counts(theme: Theme, { added, removed }: { added: number; removed: number }): string {
  return `${theme.success(`+${added}`)} ${theme.error(`-${removed}`)}`;
}

export type ShownFile = { readonly title: string; lines(width: number): string[] };

/** The file `step` places after `path` in the list; undefined at its ends. */
export function shownFile(client: TuiClient, theme: Theme, path: string, step = 0): (ShownFile & { readonly path: string }) | undefined {
  const { files } = chatReview(client);
  const at = files.findIndex(file => file.shownPath === path);
  const file = at === -1 ? undefined : files[at + step];
  if (file === undefined) return undefined;
  return {
    path: file.shownPath,
    title: `${at + step + 1}/${files.length} ${cleanLine(file.shownPath)}  ${file.kind}`,
    lines: width => fileLines(file, theme, width),
  };
}

function fileLines(file: ChangedFile, theme: Theme, width: number): string[] {
  return file.edits.flatMap((edit, index) => [
    ...(index === 0 ? [] : [""]),
    truncateToWidth(`${theme.bold(`Edit ${index + 1} of ${file.edits.length}`)} ${counts(theme, editTotals(edit))}${edit.running ? theme.warning(" running") : ""} ${theme.dim(cleanLine(edit.title))}`, width),
    ...diffLines(edit.block, theme, width),
  ]);
}

export function changesPage(client: TuiClient, theme: Theme, view: (path: string) => void): MenuPage {
  return {
    title: REVIEW_COPY.title,
    empty: REVIEW_COPY.empty,
    note: () => {
      const review = chatReview(client);
      return [review.files.length === 0 ? "" : reviewSummary(review), REVIEW_COPY.scope, failedEditsText(review.failed)].filter(text => text !== "").join(" ");
    },
    entries: () => chatReview(client).files.map(file => ({ file, total: fileTotals(file) })).map(({ file, total }) => ({
      id: file.shownPath,
      label: `${cleanLine(file.shownPath)}  (${cleanLine(file.kind)})`,
      ...(total.added + total.removed === 0 ? {} : { mark: counts(theme, total) }),
      run: () => view(file.shownPath),
    })),
  };
}

/** The note above a list, cut to a few lines. */
export const noteLines = (note: string, theme: Theme, width: number): string[] => wrapTextWithAnsi(theme.dim(note), width).slice(0, 4);
