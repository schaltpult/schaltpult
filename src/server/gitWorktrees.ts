// The linked worktrees of a project's repository, where agents often work and
// commit beside the project. Each is compared with the commit where it left the
// project's branch, so that its commits count as well as what is not committed.
// Like the rest of the git view it only reads; `diff-tree` compares commits and
// never touches an index.

import { access, realpath } from "node:fs/promises";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import type { GitResult, RunGit } from "./gitCommand.js";
import { parseStatus, specialOf, STATUS_ARGS, type StatusEntry } from "./gitStatus.js";

/** Worktrees read at once; each costs some runs of git. */
const MAX_WORKTREES = 20;
/** After this time no other worktree is begun: the project's own answer waits. */
const BUDGET_MS = 5_000;

export type LinkedWorktree = {
  /** Its branch, or its folder's name without one. */
  readonly name: string;
  /** From the project's directory, or absolute when it lies outside; with `/`. */
  readonly path: string;
  /** What stands for the project's directory in it. */
  readonly directory: string;
  /** Its own top folder, as git names it. */
  readonly top: string;
  /** Absent when it is on no branch. */
  readonly branch?: string;
  /** Undefined when git could not read it. */
  readonly found?: { readonly commits: number; readonly entries: readonly StatusEntry[] };
};

type Listed = { readonly path: string; readonly head: string; readonly branch?: string; readonly usable: boolean };

const KNOWN_FIELDS = new Set(["worktree", "HEAD", "branch", "bare", "detached", "locked", "prunable"]);

/** Output of `git worktree list --porcelain`; the main one comes first. One
 * field per line, records separated by an empty line. `--porcelain` does not
 * quote paths: a path that contains a newline is not supported. */
export function parseWorktrees(output: string): Listed[] {
  const listed: Listed[] = [];
  let fields = new Map<string, string>();
  const push = (): void => {
    if (fields.size === 0) return;
    const path = fields.get("worktree");
    if (path !== undefined) {
      const head = fields.get("HEAD") ?? "";
      const branch = fields.get("branch")?.replace(/^refs\/heads\//, "");
      listed.push({ path, head, usable: !fields.has("bare") && !fields.has("prunable") && /[1-9a-f]/.test(head), ...(branch === undefined ? {} : { branch }) });
    }
    fields = new Map();
  };
  for (const line of output.split(/\r?\n/)) {
    if (line === "") { push(); continue; }
    const cut = line.indexOf(" ");
    const key = cut === -1 ? line : line.slice(0, cut);
    if (!KNOWN_FIELDS.has(key)) continue;
    fields.set(key, cut === -1 ? "" : line.slice(cut + 1));
  }
  push();
  return listed;
}

/** Output of `git diff-tree -r -z --no-renames --relative` for two commits. */
export function parseTreeDiff(output: string): StatusEntry[] {
  const parts = output.split("\0");
  const entries: StatusEntry[] = [];
  for (let at = 0; at + 1 < parts.length; at += 2) {
    const [before = "", after = "", blob = "", , letter = ""] = parts[at]!.replace(/^:/, "").split(" ");
    const kind = letter === "A" ? "added" : letter === "D" ? "deleted" : "modified";
    entries.push({ path: parts[at + 1]!, kind, ...(kind === "added" ? {} : { blob }), ...specialOf([before, after]) });
  }
  return entries;
}

/** What the commits changed and what is not committed yet, as one change of
 * each file against the commit where the worktree began. */
export function joinChanges(committed: readonly StatusEntry[], uncommitted: readonly StatusEntry[]): StatusEntry[] {
  const all = new Map(committed.map(entry => [entry.path, entry]));
  for (const later of uncommitted) {
    const earlier = all.get(later.path);
    if (earlier === undefined) { all.set(later.path, later); continue; }
    const { blob } = earlier;
    if (later.kind === "deleted" && blob === undefined) { all.delete(later.path); continue; }
    const special = later.special ?? earlier.special;
    all.set(later.path, {
      path: later.path,
      kind: later.kind === "deleted" || later.kind === "conflict" ? later.kind : blob === undefined ? "added" : "modified",
      ...(blob === undefined ? {} : { blob }), ...(special === undefined ? {} : { special }),
    });
  }
  return [...all.values()];
}

const textOf = (result: GitResult): string | undefined => result.kind === "ok" ? result.out.toString("utf8") : undefined;
const slashes = (path: string): string => sep === "\\" ? path.replaceAll("\\", "/") : path;

function shownFrom(base: string, path: string): string {
  const way = relative(base, path);
  return slashes(way === "" || way === ".." || way.startsWith(`..${sep}`) || isAbsolute(way) ? path : way);
}

export type RepositoryPlace = { readonly directory: string; readonly prefix: string; readonly gitDir: string; readonly commonDir: string };

export type Worktrees = {
  /** Those that differ from the project's branch, or could not be read. */
  readonly linked: readonly LinkedWorktree[];
  /** How many were not looked at. */
  readonly skipped: number;
  /** All folders of worktrees within the project, for git lists them as new files. */
  readonly folders: ReadonlySet<string>;
  /** The list command failed; `linked` is empty. */
  readonly failure?: Exclude<GitResult, { kind: "ok" }>;
};

const NONE: Worktrees = { linked: [], skipped: 0, folders: new Set() };

/** How the list names a worktree: its project folder when present, else its top. */
export function worktreeShownPath(directory: string, prefix: string, top: string, projectInside: boolean): string {
  return shownFrom(directory, projectInside ? join(resolve(top), prefix) : resolve(top));
}

type ListedRepository = { readonly main?: Listed; readonly others: readonly Listed[]; readonly failure?: Exclude<GitResult, { kind: "ok" }> };

async function listRepository(run: RunGit, place: RepositoryPlace): Promise<ListedRepository> {
  if (!isMainCheckout(place)) return { others: [] };
  const common = resolve(place.directory, place.commonDir);
  // Most repositories have none; that costs no run of git.
  if (!await access(join(common, "worktrees")).then(() => true, () => false)) return { others: [] };
  const listed = await run(place.directory, ["worktree", "list", "--porcelain"]);
  if (listed.kind !== "ok") return { others: [], failure: listed };
  const [main, ...others] = parseWorktrees(listed.out.toString("utf8"));
  return { ...(main === undefined ? {} : { main }), others };
}

/** Whether the project is, or lies in, the repository's own checkout. */
export const isMainCheckout = ({ directory, gitDir, commonDir }: RepositoryPlace): boolean =>
  commonDir !== "" && resolve(directory, gitDir) === resolve(directory, commonDir);

export const PLACE_ARGS = ["rev-parse", "--show-prefix", "--git-dir", "--git-common-dir"] as const;

export function placeOf(directory: string, out: Buffer): RepositoryPlace {
  const [prefix = "", gitDir = "", commonDir = ""] = out.toString("utf8").split("\n");
  return { directory, prefix, gitDir, commonDir };
}

export type WorktreeLookup =
  | { readonly kind: "found"; readonly tree: Pick<LinkedWorktree, "name" | "path" | "directory" | "top" | "branch"> }
  | { readonly kind: "missing" }
  | { readonly kind: "failed"; readonly failure: Exclude<GitResult, { kind: "ok" }> };

/** Finds one worktree by the path the list shows or by its branch, among every
 * one git lists; no limit of 20, no time budget, no reading of its changes. */
export async function findWorktree(run: RunGit, place: RepositoryPlace, wanted: { readonly path: string } | { readonly branch: string }): Promise<WorktreeLookup> {
  const { directory, prefix } = place;
  const { main, others, failure } = await listRepository(run, place);
  if (failure !== undefined) return { kind: "failed", failure };
  if (main === undefined) return { kind: "missing" };
  const top = resolve(directory, ...prefix.split("/").filter(part => part !== "").map(() => ".."));
  for (const other of others) {
    if (!other.usable) continue;
    const own = resolve(other.path);
    if (own === top) continue;
    const inside = join(own, prefix);
    const there = await access(inside).then(() => true, () => false);
    const path = worktreeShownPath(directory, prefix, other.path, there);
    if ("path" in wanted ? path !== wanted.path : other.branch !== wanted.branch) continue;
    return {
      kind: "found",
      tree: {
        name: other.branch ?? slashes(own).split("/").at(-1)!, path, directory: inside, top: other.path,
        ...(other.branch === undefined ? {} : { branch: other.branch }),
      },
    };
  }
  return { kind: "missing" };
}

/** A project that is a linked worktree itself shows only its own changes.
 * With `all`, those without a difference are there too. */
export async function readWorktrees(run: RunGit, place: RepositoryPlace, now: () => number, options: { readonly all?: true; readonly budgetMs?: number } = {}): Promise<Worktrees> {
  const { directory, prefix } = place;
  const common = resolve(directory, place.commonDir);
  const { main, others, failure } = await listRepository(run, place);
  if (failure !== undefined) return { ...NONE, failure };
  if (main === undefined) return NONE;
  const top = resolve(directory, ...prefix.split("/").filter(part => part !== "").map(() => ".."));
  const folders = new Set(others.map(({ path }) => `${shownFrom(directory, resolve(path))}/`));
  if (!main.usable) return { ...NONE, folders };
  const usable = others.filter(other => other.usable);
  const linked: LinkedWorktree[] = [];
  const end = now() + (options.budgetMs ?? BUDGET_MS);
  let looked = 0;
  for (const other of usable.slice(0, MAX_WORKTREES)) {
    if (now() >= end) break;
    looked += 1;
    const own = resolve(other.path);
    if (own === top) continue;
    const inside = join(own, prefix);
    // The branch may not have the project's folder.
    const there = await access(inside).then(() => true, () => false);
    if (!there && options.all !== true) continue;
    const found = there ? await readOne(inside, other.head) : undefined;
    if (options.all !== true && found !== undefined && found.commits === 0 && found.entries.length === 0) continue;
    linked.push({
      name: other.branch ?? slashes(own).split("/").at(-1)!, path: worktreeShownPath(directory, prefix, other.path, there), directory: inside, top: other.path,
      ...(other.branch === undefined ? {} : { branch: other.branch }),
      ...(found === undefined ? {} : { found }),
    });
  }
  return { linked, skipped: usable.length - looked, folders };

  async function readOne(inside: string, head: string): Promise<LinkedWorktree["found"]> {
    const shared = textOf(await run(inside, ["rev-parse", "--git-common-dir"]))?.replace(/\n$/, "");
    if (shared === undefined) return undefined;
    // The list is a note in the repository; the folder can hold another one by now.
    const [a, b] = await Promise.all([resolve(inside, shared), common].map(path => realpath(path).catch(() => path)));
    if (a !== b) return undefined;
    const status = textOf(await run(inside, ["-c", "status.renames=false", ...STATUS_ARGS]));
    if (status === undefined) return undefined;
    const { entries } = parseStatus(status, prefix);
    if (head === main!.head) return { commits: 0, entries };
    const commits = Number(textOf(await run(inside, ["rev-list", "--count", `${main!.head}..${head}`])) ?? NaN);
    if (!Number.isSafeInteger(commits)) return undefined;
    if (commits === 0) return { commits, entries };
    const base = textOf(await run(inside, ["merge-base", main!.head, head]))?.trim();
    if (base === undefined) return undefined;
    const tree = textOf(await run(inside, ["diff-tree", "-r", "-z", "--raw", "--no-renames", "--relative", base, head]));
    return tree === undefined ? undefined : { commits, entries: joinChanges(parseTreeDiff(tree), entries) };
  }
}
