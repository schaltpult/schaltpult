// The git state of a project in words, and its uncommitted changes in the form
// the review page of every client draws ("Review changes" shows the same form
// for what the tools of one chat reported).

import type { GitChangeKind, GitChanges, GitDiffNote, GitFileDiff, GitStatus } from "../wire/gitView.js";
import type { ChangeReview } from "./changeReview.js";
import { COMMAND_COPY } from "./commandCopy.js";

const copy = COMMAND_COPY["transcript.uncommittedChanges"];

export const UNCOMMITTED_COPY = {
  title: copy.label,
  refresh: copy.refresh,
  empty: "Nothing differs from the last commit.",
  scope: "All files of this project that differ from the last commit, also those you or other programs changed. Files that git ignores are left out.",
  loading: "Reading the changes…",
  refused: "Git does not read this project, because its folder belongs to another user.",
  failed: "Could not read the changes. Git took too long or reported an error.",
  unavailable: "Git is not available for this project.",
} as const;

const KIND_LABEL: Record<GitChangeKind, string> = {
  added: "Added", modified: "Modified", deleted: "Deleted", moved: "Moved", untracked: "New, not in git", conflict: "Conflict",
};

/** One letter for a list of files, as git writes it. */
export const KIND_LETTER: Record<GitChangeKind, string> = {
  added: "A", modified: "M", deleted: "D", moved: "R", untracked: "?", conflict: "!",
};

export const kindLabel = (kind: GitChangeKind): string => KIND_LABEL[kind];

const NOTE_TEXT: Record<GitDiffNote, string> = {
  binary: "A binary file has no lines to show.",
  "too-large": "Too large to compare here.",
  link: "A symbolic link has no lines to show.",
  submodule: "A submodule: it points to another commit.",
  lfs: "Kept in Git LFS, so there are no lines to compare.",
  unreadable: "This file could not be read.",
  "not-loaded": "Not compared: there are too many changes.",
};

const files = (count: number): string => `${count} changed file${count === 1 ? "" : "s"}`;

const changedCount = (count: number): string => `${count} changed`;

/** `↑2 ↓1 · 5 changed`, to go behind the branch; empty when nothing is known or to be said. */
export function gitCounts(status: GitStatus | undefined): string {
  if (status?.state !== "ready") return "";
  const sync = [status.ahead ? `↑${status.ahead}` : "", status.behind ? `↓${status.behind}` : ""].filter(part => part !== "").join(" ");
  return [sync, status.changed === 0 ? "" : changedCount(status.changed)].filter(part => part !== "").join(" · ");
}

/** The branch with its counts: `main ↑2 ↓1 · 5 changed`, `main · 5 changed`. */
export function gitLine(branch: string, status: GitStatus | undefined): string {
  const counts = gitCounts(status);
  return counts === "" ? branch : `${branch}${/^[↑↓]/.test(counts) ? " " : " · "}${counts}`;
}

/** The counts in words, for a tooltip and a screen reader. */
export function gitCountsInWords(status: GitStatus | undefined): string {
  if (status?.state !== "ready") return "";
  const commits = (count: number): string => `${count} commit${count === 1 ? "" : "s"}`;
  return [
    ...(status.ahead ? [`${commits(status.ahead)} ahead`] : []),
    ...(status.behind ? [`${commits(status.behind)} behind`] : []),
    ...(status.changed === 0 ? [] : [files(status.changed)]),
  ].join(", ");
}

/** The first changed files, for a short list beside the chat. */
export type UncommittedList = {
  /** `5 changed`, `none`, or `not available`. */
  readonly fact: string;
  readonly files: readonly {
    readonly path: string;
    readonly name: string;
    /** The folder, or where a moved file was; empty at the top of the project. */
    readonly about: string;
    readonly letter: string;
    readonly kind: string;
  }[];
  /** How many files are not in `files`. */
  readonly more: number;
};

const LISTED_FILES = 10;

/** Undefined where git has nothing to say: no repository, no approved agent, or
 * not asked yet. That git could not read the project is said, never as "none". */
export function uncommittedList(status: GitStatus | undefined): UncommittedList | undefined {
  if (status === undefined || status.state === "unavailable") return undefined;
  if (status.state !== "ready") return { fact: "not available", files: [], more: 0 };
  if (status.changed === 0) return { fact: "none", files: [], more: 0 };
  const listed = status.files.slice(0, LISTED_FILES);
  return {
    fact: changedCount(status.changed), more: Math.max(0, status.changed - listed.length),
    files: listed.map(({ path, oldPath, kind }) => {
      // Git lists a repository inside the project as one folder, `tools/other/`.
      const cut = path.lastIndexOf("/", path.length - 2);
      return { path, name: path.slice(cut + 1), about: oldPath === undefined ? path.slice(0, Math.max(0, cut)) : `from ${oldPath}`, letter: KIND_LETTER[kind], kind: KIND_LABEL[kind] };
    }),
  };
}

function reviewed(file: GitFileDiff): ChangeReview["files"][number] {
  const { path, oldPath, kind, hunks, note } = file;
  const change = { operation: kind, label: KIND_LABEL[kind], path, ...(oldPath === undefined ? {} : { oldPath }) };
  return {
    path, shownPath: path, kind: KIND_LABEL[kind],
    edits: [{
      itemId: "", toolCallId: "", title: note === undefined ? "" : NOTE_TEXT[note], running: false, diffIndex: 0, only: true,
      block: { path, changes: [change], files: [{ path, hunks }] },
    }],
  };
}

const reviews = new WeakMap<object, ChangeReview>();

export function uncommittedReview(changes: GitChanges | { readonly state: "loading" }): ChangeReview {
  if (changes.state !== "ready") return { files: [], failed: 0 };
  let review = reviews.get(changes);
  if (review === undefined) {
    review = { files: changes.files.map(reviewed), failed: 0 };
    reviews.set(changes, review);
  }
  return review;
}

/** Why the list is empty or not whole; empty when neither is so. */
export function uncommittedNote(changes: GitChanges | { readonly state: "loading" }): string {
  if (changes.state !== "ready") return UNCOMMITTED_COPY[changes.state];
  const left = changes.changed - changes.files.length;
  return left > 0 ? `${files(left)} more ${left === 1 ? "is" : "are"} not listed.` : "";
}
