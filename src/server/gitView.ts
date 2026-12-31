// The git state of a project, for the header and for "Uncommitted changes".
// Git runs as it would in the user's terminal, filters of the repository
// included, so it runs only where the user has approved an agent. It is asked
// with commands that write nothing: `git diff` is not one of them, it can
// refresh the index. The diffs are compared here instead.

import { readProjectFile } from "../files/projectFiles.js";
import { lineDiff } from "../presentation/lineDiff.js";
import type { GitChange, GitChanges, GitDiffNote, GitFileDiff, GitProblem, GitStatus } from "../wire/gitView.js";
import { createRunGit, type GitResult, type RunGit } from "./gitCommand.js";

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

/** A change with what is needed to compare it. */
export type StatusEntry = GitChange & {
  /** The committed version; absent for a new file. */
  readonly blob?: string;
  readonly special?: "link" | "submodule";
};

type ReadyStatus = { readonly entries: readonly StatusEntry[]; readonly ahead?: number; readonly behind?: number };

/** Splits off `fields` words; the rest is a path and can hold spaces. */
function words(record: string, fields: number): { readonly head: readonly string[]; readonly path: string } | undefined {
  const parts = record.split(" ");
  return parts.length <= fields ? undefined : { head: parts.slice(0, fields), path: parts.slice(fields).join(" ") };
}

function specialOf(modes: readonly string[]): Pick<StatusEntry, "special"> {
  return modes.includes("160000") ? { special: "submodule" } : modes.includes("120000") ? { special: "link" } : {};
}

function kindOf(xy: string): "added" | "modified" | "deleted" {
  if (xy.includes("D")) return "deleted";
  return xy.includes("A") ? "added" : "modified";
}

/** Output of `git status --porcelain=v2 --branch -z`. Its paths start at the
 * top of the repository; `prefix` is the project's directory in there. */
export function parseStatus(output: string, prefix: string): ReadyStatus {
  const entries = new Map<string, StatusEntry>();
  let sync: { ahead: number; behind: number } | undefined;
  const inside = (path: string): string | undefined => path.startsWith(prefix) && path.length > prefix.length ? path.slice(prefix.length) : undefined;
  const add = (path: string, entry: Omit<StatusEntry, "path">): void => {
    const shown = inside(path);
    // A file that git forgot but that is still there is listed twice.
    if (shown !== undefined && !entries.has(shown)) entries.set(shown, { path: shown, ...entry });
  };
  const records = output.split("\0");
  for (let at = 0; at < records.length; at++) {
    const record = records[at]!;
    if (record.startsWith("# branch.ab ")) {
      const match = /^# branch\.ab \+(\d+) -(\d+)$/.exec(record);
      if (match !== null) sync = { ahead: Number(match[1]), behind: Number(match[2]) };
    } else if (record.startsWith("? ")) {
      add(record.slice(2), { kind: "untracked" });
    } else if (record.startsWith("1 ")) {
      const found = words(record, 8);
      if (found === undefined) continue;
      const [, xy = "", , mHead = "", mIndex = "", mWork = "", blob = ""] = found.head;
      const kind = kindOf(xy);
      add(found.path, { kind, ...(/^0+$/.test(blob) ? {} : { blob }), ...specialOf([mHead, mIndex, mWork]) });
    } else if (record.startsWith("2 ")) {
      const found = words(record, 9);
      const from = records[++at];
      if (found === undefined || from === undefined) continue;
      const [, , , mHead = "", mIndex = "", mWork = "", blob = "", , score = ""] = found.head;
      const oldPath = inside(from);
      add(found.path, {
        kind: score.startsWith("C") ? "added" : "moved", blob,
        ...(oldPath === undefined || score.startsWith("C") ? {} : { oldPath }), ...specialOf([mHead, mIndex, mWork]),
      });
    } else if (record.startsWith("u ")) {
      const found = words(record, 10);
      if (found === undefined) continue;
      // The second of the three versions is the user's own branch.
      const blob = found.head[8] ?? "";
      add(found.path, { kind: "conflict", ...(/^0*$/.test(blob) ? {} : { blob }), ...specialOf(found.head.slice(3, 7)) });
    }
  }
  return { entries: [...entries.values()], ...sync };
}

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

function statusOf({ entries, ahead, behind }: ReadyStatus): GitStatus {
  return {
    state: "ready", changed: entries.length, files: entries.slice(0, MAX_LISTED).map(changeOf),
    ...(ahead === undefined || behind === undefined ? {} : { ahead, behind }),
  };
}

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
    const place = await run(directory, ["rev-parse", "--show-prefix"]);
    if (place.kind !== "ok") return failed(place);
    const prefix = place.out.toString("utf8").replace(/\n$/, "");
    const listed = await run(directory, [
      "-c", "status.renames=true", "status", "--porcelain=v2", "--branch", "-z", "--untracked-files=all",
      // Whether a submodule has changes of its own is not asked: git would run in it.
      "--ignore-submodules=dirty", "--", ".",
    ]);
    return listed.kind === "ok" ? { answer: parseStatus(listed.out.toString("utf8"), prefix) } : failed(listed);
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

  async function blobsOf(directory: string, entries: readonly StatusEntry[]): Promise<Map<string, Buffer | "too-large"> | undefined> {
    const ids = [...new Set(entries.flatMap(entry => entry.blob === undefined || entry.special !== undefined ? [] : [entry.blob]))];
    if (ids.length === 0) return new Map();
    const sizes = await run(directory, ["cat-file", "--batch-check"], { input: `${ids.join("\n")}\n` });
    if (sizes.kind !== "ok") return undefined;
    const found = new Map<string, Buffer | "too-large">();
    let total = 0;
    const wanted: string[] = [];
    for (const line of sizes.out.toString("latin1").split("\n")) {
      const [id = "", type, size] = line.split(" ");
      if (type !== "blob") continue;
      if (Number(size) > MAX_BLOB_BYTES || total + Number(size) > MAX_ALL_BYTES) found.set(id, "too-large");
      else { total += Number(size); wanted.push(id); }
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
    const compared = status.entries.slice(0, MAX_COMPARED);
    const blobs = await blobsOf(directory, compared);
    if (blobs === undefined) return { state: "failed" };
    const files: GitFileDiff[] = [];
    let lines = 0;
    for (const entry of compared) {
      const diff = lines >= MAX_ALL_LINES ? { hunks: [], note: "not-loaded" as const } : await compare(directory, entry, blobs);
      // A large comparison takes a moment; other requests come between two files.
      await new Promise(resolve => setImmediate(resolve));
      lines += diff.hunks.reduce((sum, hunk) => sum + hunk.lines.length, 0);
      files.push({ ...changeOf(entry), ...diff });
    }
    return { state: "ready", changed: status.entries.length, files };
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
