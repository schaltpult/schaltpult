// Makes and removes linked worktrees, the only two things Schaltpult lets git
// write, and only when the user asks. A new one lies inside the project, so that
// an agent whose sandbox is the project's directory reaches both the worktree
// and the repository it belongs to. Nothing is ever forced: git itself refuses
// to remove a worktree with uncommitted work, and its branch always stays.

import { access, lstat, mkdir, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { MAX_WORKTREE_WARNING, type WorktreeProblem, type WorktreesAnswer } from "../wire/worktrees.js";
import { createRunGit, type GitResult, type RunGit } from "./gitCommand.js";
import { findWorktree, isMainCheckout, PLACE_ARGS, placeOf, readWorktrees, worktreeShownPath, type RepositoryPlace } from "./gitWorktrees.js";

const FOLDER = ".worktrees";
/** A large checkout, or a large folder to delete. */
const WORK_MS = 5 * 60_000;
const LIST_MS = 15_000;
const MAX_DETAIL = 300;

export type WorktreeManager = {
  list(projectId: string, directory: string): Promise<WorktreesAnswer>;
  create(projectId: string, directory: string, name: string): Promise<WorktreesAnswer>;
  /** `path` as the list gave it. */
  remove(projectId: string, directory: string, path: string): Promise<WorktreesAnswer>;
};

type Outcome = Pick<WorktreesAnswer, "problem" | "detail" | "created" | "warning">;

/** A folder for a branch: `fix/login` becomes `fix-login`. */
export function folderName(branch: string): string {
  const name = branch.replace(/[^\p{L}\p{N}._-]+/gu, "-").replace(/^[.-]+|[.-]+$/g, "").slice(0, 80);
  return name === "" ? "worktree" : name;
}

function saidLine(result: Exclude<GitResult, { kind: "ok" }>): string | undefined {
  if (result.kind !== "exit") return undefined;
  const said = result.stderr.split("\n").map(line => line.trim()).filter(line => line !== "");
  const line = said.find(each => /^(fatal|error):/.test(each)) ?? said.at(-1);
  return line === undefined ? undefined : line.slice(0, MAX_DETAIL);
}

function failure(result: Exclude<GitResult, { kind: "ok" }>): Outcome {
  if (result.kind === "missing") return { problem: "unavailable" };
  if (result.kind === "limit") return { problem: "failed", detail: "git took too long" };
  const line = saidLine(result);
  return { problem: "failed", ...(line === undefined ? {} : { detail: line }) };
}

export function createWorktreeManager(deps: {
  /** The user has approved an agent for this project. */
  readonly approved: (projectId: string) => boolean;
  /** One line for the project's diagnostics. */
  readonly note: (projectId: string, text: string) => void;
  readonly run?: RunGit;
}): WorktreeManager {
  const run = deps.run ?? createRunGit();
  /** One change at a time in a project: two could choose the same folder. */
  const working = new Map<string, Promise<unknown>>();

  function inTurn<T>(projectId: string, work: () => Promise<T>): Promise<T> {
    const mine = (working.get(projectId) ?? Promise.resolve()).then(work, work);
    working.set(projectId, mine);
    const done = (): void => { if (working.get(projectId) === mine) working.delete(projectId); };
    mine.then(done, done);
    return mine;
  }

  async function placeFor(projectId: string, directory: string): Promise<RepositoryPlace | WorktreeProblem> {
    if (!deps.approved(projectId)) return "unavailable";
    const place = await run(directory, PLACE_ARGS);
    if (place.kind !== "ok") return "unavailable";
    const found = placeOf(directory, place.out);
    return isMainCheckout(found) ? found : "linked";
  }

  const read = (place: RepositoryPlace) => readWorktrees(run, place, () => performance.now(), { all: true, budgetMs: LIST_MS });

  async function answer(place: RepositoryPlace, more: Outcome = {}): Promise<WorktreesAnswer> {
    const { created, warning, ...outcome } = more;
    const { linked, skipped, failure: listFailure } = await read(place);
    return {
      // What was done or refused counts more than a list that cannot be read after it.
      ...(listFailure !== undefined && created === undefined ? failure(listFailure) : {}),
      worktrees: linked.map(({ name, path, found }) => ({ name, path, ...(found === undefined ? {} : { found: { commits: found.commits, changed: found.entries.length } }) })),
      ...(skipped === 0 ? {} : { skipped }), ...outcome,
      ...(created === undefined ? {} : { created }),
      ...(warning === undefined ? {} : { warning }),
    };
  }

  /** The path as the list shows it, computed from the worktree path we chose. */
  async function shownPathOf(place: RepositoryPlace, top: string): Promise<string> {
    const inside = join(resolve(top), place.prefix);
    const there = await access(inside).then(() => true, () => false);
    return worktreeShownPath(place.directory, place.prefix, top, there);
  }

  /** A folder of our own that git ignores as a whole, without a change to the
   * repository's files or settings. */
  async function freeFolder(directory: string, branch: string): Promise<string | undefined> {
    const parent = join(directory, FOLDER);
    await mkdir(parent).catch(() => undefined);
    // Not through a link: it could lead out of the project.
    if (await lstat(parent).then(stat => !stat.isDirectory(), () => true)) return undefined;
    await writeFile(join(parent, ".gitignore"), "*\n", { flag: "wx" }).catch(() => undefined);
    const name = folderName(branch);
    for (let at = 1; at < 100; at++) {
      const path = join(parent, at === 1 ? name : `${name}-${at}`);
      if (await lstat(path).then(() => false, () => true)) return path;
    }
    return undefined;
  }

  async function add(place: RepositoryPlace, branch: string): Promise<Outcome> {
    const { directory } = place;
    const checked = await run(directory, ["check-ref-format", "--branch", branch]);
    // `@{-1}` and friends expand to another branch here; a literal branch by that name is no branch.
    if (checked.kind !== "ok" || checked.out.toString("utf8").replace(/\r?\n$/, "") !== branch) return { problem: "bad-name" };
    if ((await run(directory, ["rev-parse", "--verify", "--quiet", "HEAD^{commit}"])).kind !== "ok") return { problem: "no-commit" };
    if ((await run(directory, ["show-ref", "--verify", "--quiet", `refs/heads/${branch}`])).kind === "ok") return { problem: "branch-exists" };
    const path = await freeFolder(directory, branch);
    if (path === undefined) return { problem: "failed", detail: `${FOLDER} is not a folder that can be written` };
    const branched = await run(directory, ["branch", "--no-track", "--", branch, "HEAD"]);
    if (branched.kind !== "ok") return failure(branched);
    const added = await run(directory, ["worktree", "add", "--quiet", "--", path, branch], { timeoutMs: WORK_MS });
    // By branch, which only our worktree can be on: git may name its folder
    // differently, as when the project was opened through a link.
    const listed = added.kind === "ok" || added.kind === "exit" ? await findWorktree(run, place, { branch }) : undefined;
    const shown = listed?.kind === "found" ? listed.tree.path : undefined;
    if (added.kind === "ok") return { created: { name: branch, path: shown ?? await shownPathOf(place, path) } };
    // A failing post-checkout hook exits non-zero after branch and folder are complete.
    if (shown !== undefined) {
      return { created: { name: branch, path: shown }, warning: (saidLine(added) ?? "git exited with an error").slice(0, MAX_WORKTREE_WARNING) };
    }
    // Our own branch exists now; without `-D` it goes only while it holds nothing of its own.
    await run(directory, ["branch", "--quiet", "-d", "--", branch]);
    return failure(added);
  }

  async function drop(place: RepositoryPlace, tree: { readonly top: string; readonly branch?: string } | undefined): Promise<Outcome> {
    if (tree === undefined) return { problem: "gone" };
    if (tree.branch === undefined) return { problem: "no-branch" };
    const removed = await run(place.directory, ["worktree", "remove", "--", tree.top], { timeoutMs: WORK_MS });
    if (removed.kind === "ok") return {};
    return removed.kind === "exit" && removed.stderr.includes("contains modified or untracked files") ? { problem: "not-clean" } : failure(removed);
  }

  return {
    async list(projectId, directory) {
      const place = await placeFor(projectId, directory);
      return typeof place === "string" ? { worktrees: [], problem: place } : answer(place);
    },
    create: (projectId, directory, name) => inTurn(projectId, async () => {
      const place = await placeFor(projectId, directory);
      if (typeof place === "string") return { worktrees: [], problem: place };
      const outcome = await add(place, name.trim().replace(/\s+/g, "-"));
      if (outcome.created !== undefined) deps.note(projectId, `worktree created for the branch ${outcome.created.name}`);
      return answer(place, outcome);
    }),
    remove: (projectId, directory, path) => inTurn(projectId, async () => {
      const place = await placeFor(projectId, directory);
      if (typeof place === "string") return { worktrees: [], problem: place };
      const found = await findWorktree(run, place, { path });
      const outcome = found.kind === "found" ? await drop(place, found.tree)
        : found.kind === "failed" ? failure(found.failure)
        : { problem: "gone" as const };
      if (outcome.problem === undefined) deps.note(projectId, `worktree removed: ${path}`);
      return answer(place, outcome);
    }),
  };
}
