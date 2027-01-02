// The worktrees of a project's repository and what the user asks of them. An
// answer always holds the list as it is afterwards; `problem` says what was
// not done, and the client has the words for it.

import { fieldsOf, isPlainObject, recordList } from "../util/guards.js";

export const WORKTREE_PROBLEMS = [
  /** No git, no repository, or no agent approved here. */
  "unavailable",
  /** The project is a linked worktree itself. */
  "linked",
  /** The repository has no commit to begin at. */
  "no-commit",
  "bad-name", "branch-exists",
  /** It holds uncommitted work. */
  "not-clean",
  /** It is on no branch, so its commits could be lost. */
  "no-branch",
  /** It is not in the list any more. */
  "gone",
  /** `detail` has what git said. */
  "failed",
] as const;
export type WorktreeProblem = typeof WORKTREE_PROBLEMS[number];

export type WorktreeRow = {
  /** Its branch, or its folder's name without one. */
  readonly name: string;
  /** From the project's directory, or absolute when it lies outside; with `/`. */
  readonly path: string;
  /** Against the project's branch; absent when it could not be read. */
  readonly found?: { readonly commits: number; readonly changed: number };
};

export type WorktreesAnswer = {
  readonly worktrees: readonly WorktreeRow[];
  readonly skipped?: number;
  readonly problem?: WorktreeProblem;
  readonly detail?: string;
  /** The new one. */
  readonly created?: { readonly name: string; readonly path: string };
  /** It was made, but git reported this on the way. */
  readonly warning?: string;
};

export type WorktreeRequest = { readonly projectId: string } & ({ readonly create: string } | { readonly remove: string });

const MAX_NAME = 200;
const MAX_PATH = 4096;
export const MAX_WORKTREE_WARNING = 300;

export function decodeWorktreeRequest(value: unknown): WorktreeRequest | undefined {
  if (!isPlainObject(value) || Object.keys(value).length !== 2) return undefined;
  const { projectId, create, remove } = value;
  if (typeof projectId !== "string") return undefined;
  if (typeof create === "string" && create.length <= MAX_NAME) return { projectId, create };
  if (typeof remove === "string" && remove !== "" && remove.length <= MAX_PATH) return { projectId, remove };
  return undefined;
}

const count = (value: unknown): number | undefined => typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : undefined;

function named(raw: Record<string, unknown>): { name: string; path: string } | undefined {
  const { name, path } = raw;
  return typeof name === "string" && typeof path === "string" && path !== "" ? { name, path } : undefined;
}

export function decodeWorktrees(value: unknown): WorktreesAnswer {
  const raw = fieldsOf(value);
  const problem = WORKTREE_PROBLEMS.find(each => each === raw.problem) ?? (Array.isArray(raw.worktrees) ? undefined : "failed");
  const created = named(fieldsOf(raw.created));
  const skipped = count(raw.skipped);
  return {
    worktrees: recordList(raw.worktrees).flatMap((each): WorktreeRow[] => {
      const place = named(each);
      if (place === undefined) return [];
      const found = fieldsOf(each.found);
      const commits = count(found.commits);
      const changed = count(found.changed);
      return [{ ...place, ...(commits === undefined || changed === undefined ? {} : { found: { commits, changed } }) }];
    }),
    ...(problem === undefined ? {} : { problem }),
    ...(typeof raw.detail === "string" ? { detail: raw.detail } : {}),
    ...(created === undefined ? {} : { created }),
    ...(typeof raw.warning === "string" && raw.warning !== "" ? { warning: raw.warning.slice(0, MAX_WORKTREE_WARNING) } : {}),
    ...(skipped === undefined || skipped === 0 ? {} : { skipped }),
  };
}
