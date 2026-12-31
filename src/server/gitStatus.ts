// What `git status` lists, read into changes that can be compared.

import type { GitChange } from "../wire/gitView.js";

/** Behind the settings of the caller; run in the project's directory. */
export const STATUS_ARGS = [
  "status", "--porcelain=v2", "--branch", "-z", "--untracked-files=all",
  // Whether a submodule has changes of its own is not asked: git would run in it.
  "--ignore-submodules=dirty", "--", ".",
] as const;

/** A change with what is needed to compare it. */
export type StatusEntry = GitChange & {
  /** The committed version; absent for a new file. */
  readonly blob?: string;
  readonly special?: "link" | "submodule";
};

export type ReadyStatus = { readonly entries: readonly StatusEntry[]; readonly ahead?: number; readonly behind?: number };

/** Splits off `fields` words; the rest is a path and can hold spaces. */
function words(record: string, fields: number): { readonly head: readonly string[]; readonly path: string } | undefined {
  const parts = record.split(" ");
  return parts.length <= fields ? undefined : { head: parts.slice(0, fields), path: parts.slice(fields).join(" ") };
}

export function specialOf(modes: readonly string[]): Pick<StatusEntry, "special"> {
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
