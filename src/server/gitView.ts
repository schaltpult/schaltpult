// The git state of a project, for the header and for "Uncommitted changes".
// Git runs as it would in the user's terminal, filters of the repository
// included, so it runs only where the user has approved an agent. It is asked
// with commands that write nothing: `git diff` is not one of them, it can
// refresh the index. The diffs are compared here instead.

import { readProjectFile } from "../files/projectFiles.js";
import { lineDiff } from "../presentation/lineDiff.js";
import type { GitChange, GitChanges, GitDiffNote, GitFileDiff, GitProblem, GitStatus, GitWorktreeChanges, GitWorktreeStatus } from "../wire/gitView.js";
import { createRunGit, type GitResult, type RunGit } from "./gitCommand.js";
import { parseStatus, STATUS_ARGS, type ReadyStatus as ListedStatus, type StatusEntry } from "./gitStatus.js";
import { PLACE_ARGS, placeOf, readWorktrees, type LinkedWorktree } from "./gitWorktrees.js";

/** A status answers every client that asks within this time. */
const FRESH_MS = 3_000;
/** A slow repository is asked less often: git works at most a tenth of the time. */
const REST_FACTOR = 10;
const FIRST_PAUSE_MS = 30_000;
const LONGEST_PAUSE_MS = 5 * 60_000;
/** Files named in a status; the count says how many there are. */
const MAX_LISTED = 1_000;
/** Files compared at once, and what one of them and all of them may hold. */
const MAX_COMPARED = 300;
const MAX_BLOB_BYTES = 256 * 1024;
const MAX_ALL_BYTES = 8 * 1024 * 1024;
const MAX_ALL_LINES = 20_000;
const MAX_LINE = 2_000;

type ReadyStatus = ListedStatus & { readonly worktrees: readonly LinkedWorktree[]; readonly skipped: number };

/** The blobs of one `git cat-file --batch`, by id. */
export function parseBlobs(output: Buffer): Map<string, Buffer> {
  const blobs = new Map<string, Buffer>();
  for (let at = 0; at < output.length;) {
    const end = output.indexOf(10, at);
    if (end === -1) break;
    const [id = "", type, size] = output.toString("latin1", at, end).split(" ");
    at = end + 1;
    if (size === undefined) continue; // `<id> missing`
    const length = Number(size);
    if (type === "blob") blobs.set(id, output.subarray(at, at + length));
    at += length + 1;
  }
  return blobs;
}

function problemOf(result: Exclude<GitResult, { kind: "ok" }>): GitProblem {
  if (result.kind === "missing") return { state: "unavailable" };
  if (result.kind === "limit") return { state: "failed" };
  if (result.stderr.includes("dubious ownership")) return { state: "refused" };
  // An old git does not know an option, and answers with its usage.
  if (/not a git repository|must be run in a work tree|usage: git|unknown option/.test(result.stderr)) return { state: "unavailable" };
  return { state: "failed" };
}

const changeOf = ({ path, oldPath, kind }: StatusEntry): GitChange => ({ path, kind, ...(oldPath === undefined ? {} : { oldPath }) });

const skippedOf = ({ skipped }: ReadyStatus): { skippedWorktrees?: number } => skipped === 0 ? {} : { skippedWorktrees: skipped };

function statusOf(status: ReadyStatus): GitStatus {
  const { entries, ahead, behind } = status;
  let room = MAX_LISTED - entries.length;
  const worktrees = status.worktrees.map(({ name, path, found }): GitWorktreeStatus => {
    if (found === undefined) return { name, path, state: "failed" };
    const files = found.entries.slice(0, Math.max(0, room)).map(changeOf);
    room -= files.length;
    return { name, path, state: "ready", commits: found.commits, changed: found.entries.length, files };
  });
  return {
    state: "ready", changed: entries.length, files: entries.slice(0, MAX_LISTED).map(changeOf),
    ...(ahead === undefined || behind === undefined ? {} : { ahead, behind }),
    ...(worktrees.length === 0 ? {} : { worktrees }), ...skippedOf(status),
  };
}

/** What is left for one answer; the worktrees share it with the project. */
type Room = { files: number; bytes: number; lines: number };

type Project = {
  asking?: Promise<ReadyStatus | GitProblem>;
  comparing?: Promise<GitChanges>;
  answer?: GitStatus;
  /** No new status before this time. */
  restUntil: number;
  pause: number;
  noted?: string;
};

export type GitView = {
  /** The answer to a client that asks now and then; can be some seconds old. */
  status(projectId: string, directory: string): Promise<GitStatus>;
  /** The user asks: always read now. */
  changes(projectId: string, directory: string): Promise<GitChanges>;
};

export function createGitView(deps: {
  /** The user has approved an agent for this project. */
  readonly approved: (projectId: string) => boolean;
  /** One line for the project's diagnostics, when the state changes. */
  readonly note: (projectId: string, text: string) => void;
  readonly run?: RunGit;
  readonly now?: () => number;
}): GitView {
  const run = deps.run ?? createRunGit();
  // Not the time of day: that can jump, and a pause would last for hours.
  const now = deps.now ?? (() => performance.now());
  const projects = new Map<string, Project>();
  /** After a git that is not there, the computer is looked at again later. */
  let missingUntil = 0;

  function projectOf(projectId: string): Project {
    let project = projects.get(projectId);
    if (project === undefined) {
      project = { restUntil: 0, pause: 0 };
      projects.set(projectId, project);
    }
    return project;
  }

  /** A missing git is for the diagnostics alone; no client says it. */
  function noteOnce(projectId: string, project: Project, text: string | undefined): void {
    if (project.noted === text) return;
    if (text !== undefined) deps.note(projectId, text);
    if (text === undefined) delete project.noted;
    else project.noted = text;
  }

  async function read(directory: string): Promise<{ answer: ReadyStatus | GitProblem; why?: string }> {
    const failed = (result: Exclude<GitResult, { kind: "ok" }>): { answer: GitProblem; why?: string } => {
      const answer = problemOf(result);
      if (result.kind === "missing") {
        missingUntil = now() + LONGEST_PAUSE_MS;
        return { answer, why: "git is not installed: only the branch is shown" };
      }
      // A directory without a repository is nothing to report.
      return answer.state === "unavailable" ? { answer }
        : { answer, why: result.kind === "limit" ? "git status took too long or listed too much" : `git status failed: ${result.stderr.trim()}` };
    };
    const place = await run(directory, PLACE_ARGS);
    if (place.kind !== "ok") return failed(place);
    const repository = placeOf(directory, place.out);
    const listed = await run(directory, ["-c", "status.renames=true", ...STATUS_ARGS]);
    if (listed.kind !== "ok") return failed(listed);
    const status = parseStatus(listed.out.toString("utf8"), repository.prefix);
    const { linked, skipped, folders } = await readWorktrees(run, repository, now);
    // Git lists a worktree within the project as one new folder.
    const entries = status.entries.filter(entry => entry.kind !== "untracked" || !folders.has(entry.path));
    return { answer: { ...status, entries, worktrees: linked, skipped } };
  }

  function ask(projectId: string, directory: string): Promise<ReadyStatus | GitProblem> {
    const project = projectOf(projectId);
    project.asking ??= (async () => {
      const began = now();
      try {
        const { answer, why } = await read(directory);
        noteOnce(projectId, project, why);
        const ready = "entries" in answer;
        project.pause = ready || answer.state !== "failed" ? 0 : Math.min(LONGEST_PAUSE_MS, project.pause === 0 ? FIRST_PAUSE_MS : project.pause * 2);
        project.restUntil = now() + Math.max(project.pause, FRESH_MS, (now() - began) * REST_FACTOR);
        project.answer = ready ? statusOf(answer) : answer;
        return answer;
      } finally {
        delete project.asking;
      }
    })();
    return project.asking;
  }

  const mayRun = (projectId: string): boolean => deps.approved(projectId) && now() >= missingUntil;

  async function blobsOf(directory: string, entries: readonly StatusEntry[], room: Room): Promise<Map<string, Buffer | "too-large"> | undefined> {
    const ids = [...new Set(entries.flatMap(entry => entry.blob === undefined || entry.special !== undefined ? [] : [entry.blob]))];
    if (ids.length === 0) return new Map();
    const sizes = await run(directory, ["cat-file", "--batch-check"], { input: `${ids.join("\n")}\n` });
    if (sizes.kind !== "ok") return undefined;
    const found = new Map<string, Buffer | "too-large">();
    const wanted: string[] = [];
    for (const line of sizes.out.toString("latin1").split("\n")) {
      const [id = "", type, size] = line.split(" ");
      if (type !== "blob") continue;
      if (Number(size) > MAX_BLOB_BYTES || Number(size) > room.bytes) found.set(id, "too-large");
      else { room.bytes -= Number(size); wanted.push(id); }
    }
    if (wanted.length === 0) return found;
    const read = await run(directory, ["cat-file", "--batch"], { input: `${wanted.join("\n")}\n`, maxBytes: 2 * MAX_ALL_BYTES });
    if (read.kind !== "ok") return undefined;
    for (const [id, blob] of parseBlobs(read.out)) found.set(id, blob);
    return found;
  }

  async function compare(directory: string, entry: StatusEntry, blobs: ReadonlyMap<string, Buffer | "too-large">): Promise<Pick<GitFileDiff, "hunks" | "note">> {
    const without = (note: GitDiffNote): Pick<GitFileDiff, "hunks" | "note"> => ({ hunks: [], note });
    if (entry.special !== undefined) return without(entry.special);
    let before: string | null = null;
    if (entry.blob !== undefined) {
      const blob = blobs.get(entry.blob);
      if (blob === undefined) return without("unreadable");
      if (blob === "too-large") return without("too-large");
      if (blob.includes(0)) return without("binary");
      before = blob.toString("utf8");
      // The commit holds a note about the file, the directory the file itself.
      if (before.startsWith("version https://git-lfs.github.com/spec/")) return without("lfs");
    }
    let after = "";
    if (entry.kind !== "deleted") {
      const file = await readProjectFile(directory, entry.path);
      if (!file.ok) return without(file.reason === "binary" ? "binary" : file.reason === "too-large" || file.reason === "too-many-lines" ? "too-large" : "unreadable");
      if (file.bytes > MAX_BLOB_BYTES) return without("too-large");
      after = file.text;
    }
    const diff = lineDiff(before, after, { trim: true });
    if ("tooLarge" in diff) return without("too-large");
    const cut = (text: string): string => text.length > MAX_LINE ? `${text.slice(0, MAX_LINE)}…` : text;
    return { hunks: diff.hunks.map(hunk => ({ lines: hunk.lines.map(line => ({ ...line, text: cut(line.text) })) })) };
  }

  async function compareAll(projectId: string, directory: string): Promise<GitChanges> {
    // One that began before the click can miss the last change.
    await projectOf(projectId).asking?.catch(() => undefined);
    const status = await ask(projectId, directory);
    if (!("entries" in status)) return status;
    const room: Room = { files: MAX_COMPARED, bytes: MAX_ALL_BYTES, lines: MAX_ALL_LINES };
    const files = await compareEntries(directory, status.entries, room);
    if (files === undefined) return { state: "failed" };
    const worktrees: GitWorktreeChanges[] = [];
    for (const { name, path, directory: own, found } of status.worktrees) {
      const compared = found === undefined ? undefined : await compareEntries(own, found.entries, room);
      worktrees.push(found === undefined || compared === undefined ? { name, path, state: "failed" }
        : { name, path, state: "ready", commits: found.commits, changed: found.entries.length, files: compared });
    }
    return { state: "ready", changed: status.entries.length, files, ...(worktrees.length === 0 ? {} : { worktrees }), ...skippedOf(status) };
  }

  /** Undefined when git could not give the versions to compare with. */
  async function compareEntries(directory: string, entries: readonly StatusEntry[], room: Room): Promise<GitFileDiff[] | undefined> {
    const compared = entries.slice(0, room.files);
    room.files -= compared.length;
    const blobs = await blobsOf(directory, compared, room);
    if (blobs === undefined) return undefined;
    const files: GitFileDiff[] = [];
    for (const entry of compared) {
      const diff = room.lines <= 0 ? { hunks: [], note: "not-loaded" as const } : await compare(directory, entry, blobs);
      // A large comparison takes a moment; other requests come between two files.
      await new Promise(resolve => setImmediate(resolve));
      room.lines -= diff.hunks.reduce((sum, hunk) => sum + hunk.lines.length, 0);
      files.push({ ...changeOf(entry), ...diff });
    }
    return files;
  }

  return {
    async status(projectId, directory) {
      if (!mayRun(projectId)) return { state: "unavailable" };
      const project = projectOf(projectId);
      if (project.answer !== undefined && now() < project.restUntil) return project.answer;
      const answer = await ask(projectId, directory);
      return "entries" in answer ? statusOf(answer) : answer;
    },
    async changes(projectId, directory) {
      if (!mayRun(projectId)) return { state: "unavailable" };
      const project = projectOf(projectId);
      project.comparing ??= compareAll(projectId, directory).finally(() => { delete project.comparing; });
      return project.comparing;
    },
  };
}
