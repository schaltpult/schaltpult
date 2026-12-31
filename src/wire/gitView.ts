// What the server tells a client about a project's git repository: the counts
// for the header, and the uncommitted changes with their diffs. A state other
// than `ready` says why there are no numbers; a client never shows a guess.

import { fieldsOf, isPlainObject, recordList } from "../util/guards.js";

export const GIT_CHANGE_KINDS = ["added", "modified", "deleted", "moved", "untracked", "conflict"] as const;
export type GitChangeKind = typeof GIT_CHANGE_KINDS[number];

/** Paths are relative to the project's directory, with `/`. */
export type GitChange = { readonly path: string; readonly oldPath?: string; readonly kind: GitChangeKind };

export type GitProblem =
  /** No git, no repository, or no agent approved here: nothing is offered. */
  | { readonly state: "unavailable" }
  /** Git does not read a repository of another user. */
  | { readonly state: "refused" }
  /** Too slow, too much, or an error of git. */
  | { readonly state: "failed" };

export type GitStatus = GitProblem | {
  readonly state: "ready";
  /** All changed files; `files` can be cut. */
  readonly changed: number;
  readonly files: readonly GitChange[];
  /** Commits before and behind the upstream branch; absent without one. */
  readonly ahead?: number;
  readonly behind?: number;
};

export const GIT_DIFF_NOTES = ["binary", "too-large", "link", "submodule", "lfs", "unreadable", "not-loaded"] as const;
export type GitDiffNote = typeof GIT_DIFF_NOTES[number];

export type GitDiffLine = { readonly op: " " | "+" | "-"; readonly text: string; readonly oldNo?: number; readonly newNo?: number };

export type GitFileDiff = GitChange & {
  readonly hunks: readonly { readonly lines: readonly GitDiffLine[] }[];
  /** Why there are no lines. */
  readonly note?: GitDiffNote;
};

export type GitChanges = GitProblem | { readonly state: "ready"; readonly changed: number; readonly files: readonly GitFileDiff[] };

const count = (value: unknown): number | undefined => typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : undefined;

function change(raw: Record<string, unknown>): GitChange[] {
  const { path, oldPath } = raw;
  const kind = GIT_CHANGE_KINDS.find(known => known === raw.kind);
  return typeof path !== "string" || path === "" || kind === undefined ? []
    : [{ path, kind, ...(typeof oldPath === "string" ? { oldPath } : {}) }];
}

function problem(raw: Record<string, unknown>): GitProblem {
  return raw.state === "refused" ? { state: "refused" } : raw.state === "failed" ? { state: "failed" } : { state: "unavailable" };
}

export function decodeGitStatus(value: unknown): GitStatus {
  const raw = fieldsOf(value);
  const changed = count(raw.changed);
  if (raw.state !== "ready" || changed === undefined) return problem(raw);
  const ahead = count(raw.ahead);
  const behind = count(raw.behind);
  return {
    state: "ready", changed, files: recordList(raw.files).flatMap(change),
    ...(ahead === undefined || behind === undefined ? {} : { ahead, behind }),
  };
}

export function decodeGitChanges(value: unknown): GitChanges {
  const raw = fieldsOf(value);
  const changed = count(raw.changed);
  if (raw.state !== "ready" || changed === undefined) return problem(raw);
  return {
    state: "ready", changed,
    files: recordList(raw.files).flatMap(file => change(file).map((known): GitFileDiff => {
      const note = GIT_DIFF_NOTES.find(each => each === file.note);
      // The lines are checked where they are drawn (`structuredFiles`).
      const hunks = Array.isArray(file.hunks) ? file.hunks.filter(isPlainObject) as unknown as GitFileDiff["hunks"] : [];
      return { ...known, hunks, ...(note === undefined ? {} : { note }) };
    })),
  };
}
