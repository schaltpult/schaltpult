// The page "Worktrees" in words, for every client, and what an agent is told
// that shall work in one.

import type { WorktreeProblem, WorktreeRow, WorktreesAnswer } from "../wire/worktrees.js";
import { COMMAND_COPY, SHARED_TERMS } from "./commandCopy.js";
import { worktreeFact } from "./uncommittedChanges.js";

const copy = COMMAND_COPY["chat.worktrees"];

export const WORKTREES_COPY = {
  title: copy.label,
  help: copy.help,
  branch: copy.branch,
  create: copy.create,
  use: copy.use,
  remove: copy.remove,
  back: copy.back,
  cancel: copy.cancel,
  about: "A worktree is a second folder of this repository with a branch of its own, so an agent can work there without touching your files. It begins at your last commit; uncommitted changes and ignored files, such as installed packages, are not in it.",
  next: "Creating one puts the instructions for the agent into the message box. Nothing is sent by itself. The instructions are no sandbox: the agent can still reach the other files of the project.",
  empty: "There is no worktree.",
  loading: "Reading the worktrees…",
  working: "Git is working…",
  full: "The worktree is there, but its instructions did not fit into the message box.",
  removeAbout: "Its folder is deleted, with the files that git ignores. The branch and its commits stay. Git refuses when there is uncommitted work. Do not remove it while an agent works there.",
} as const;

const PROBLEM: Record<WorktreeProblem, string> = {
  unavailable: "Git is not available for this project, or no agent is approved in it yet.",
  linked: "This project is a worktree itself. Open the main folder of the repository to manage its worktrees.",
  "no-commit": "The repository has no commit yet, and a worktree needs one to begin at.",
  "bad-name": "Git does not take this as the name of a branch.",
  "branch-exists": "There is already a branch with this name. Choose another one.",
  "not-clean": "Not removed: it holds changes that are not committed.",
  "no-branch": "Not removed: it is on no branch, so its commits could be lost.",
  gone: "This worktree is not there any more.",
  failed: "That did not work.",
};

/** What went wrong and what is not listed; empty when there is nothing to say. */
export function worktreesNote({ problem, detail, skipped = 0 }: WorktreesAnswer): string {
  return [
    ...(problem === undefined ? [] : [PROBLEM[problem], ...(detail === undefined ? [] : [`(${detail})`])]),
    ...(skipped === 0 ? [] : [`${SHARED_TERMS.sidebar.worktrees({ count: skipped })} more not read.`]),
  ].join(" ");
}

/** `1 commit, 5 changed`; what a finished one says is that nothing differs. */
export function worktreeAbout({ found }: WorktreeRow): string {
  const fact = worktreeFact(found === undefined ? { state: "failed" } : { state: "ready", ...found });
  return fact === "" ? "nothing that your branch does not have" : fact;
}

export const removeQuestion = ({ name }: { readonly name: string }): string => copy.question({ name });

/** The worktree is there, but git reported something on the way. */
export const worktreeWarning = (warning: string): string => `The worktree is there, but git reported a problem: ${warning}`;

/** The words for the message box. The chat stays in the project's directory,
 * where the agent's sandbox reaches the repository, too. */
export const worktreeInstructions = ({ name, path }: { readonly name: string; readonly path: string }): string =>
  `Work only in the folder \`${path}\`. It is a git worktree of this project, on the branch \`${name}\`. Run commands there and do not change files outside of it. Commit your work on that branch. Do not merge it until I ask.\n\n`;

export const worktreeTitle = SHARED_TERMS.worktreeNamed;
