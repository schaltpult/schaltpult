// How a message names a project file: `@path`. What the message box completes
// after an `@`, and the reference other places put into it, for every client.

import type { FilesEntryView } from "../files/contract.js";

const MAX_FILES = 200;

/** The `@path` the cursor stands behind; the group is the path. */
const FILE_TOKEN = /(?:^|\s)@([^\s@]*)$/;
/** A name with one of these cannot be written as a token. */
const UNWRITABLE = /[\s\x00-\x1f\x7f-\x9f@]/;

/** The path typed so far, or undefined when no `@` token ends at the cursor. */
export function typedFilePath(beforeCursor: string): string | undefined {
  return FILE_TOKEN.exec(beforeCursor)?.[1];
}

export type FileMatch = {
  /** `@dir/name`; a directory ends with a slash, and completion goes on in it. */
  readonly value: string;
  readonly name: string;
  readonly directory: boolean;
};

export type FileMatcher = (typed: string) => Promise<readonly FileMatch[]>;

export function createFileMatcher(listFiles: (directory: string) => Promise<readonly FilesEntryView[]>): FileMatcher {
  /** Directories that a listing has shown. A word with a slash can be something
   * else, as in `@types/node`, and the host reports a listing it refuses. */
  const known = new Set([""]);
  async function list(directory: string): Promise<readonly FilesEntryView[]> {
    if (!known.has(directory)) {
      await list(directory.slice(0, Math.max(0, directory.lastIndexOf("/"))));
      if (!known.has(directory)) return [];
    }
    const entries = await listFiles(directory);
    for (const entry of entries) if (entry.kind === "dir") known.add(directory === "" ? entry.name : `${directory}/${entry.name}`);
    return entries;
  }
  return async typedPath => {
    const cut = typedPath.lastIndexOf("/") + 1;
    const directory = typedPath.slice(0, cut);
    const typed = typedPath.slice(cut).toLowerCase();
    const starts = (entry: FilesEntryView): boolean => entry.name.toLowerCase().startsWith(typed);
    return (await list(directory.replace(/\/$/, "")))
      .filter(entry => entry.name.toLowerCase().includes(typed) && !UNWRITABLE.test(entry.name))
      .sort((a, b) => Number(starts(b)) - Number(starts(a)))
      .slice(0, MAX_FILES)
      .map(entry => {
        const name = `${entry.name}${entry.kind === "dir" ? "/" : ""}`;
        return { value: `@${directory}${name}`, name, directory: entry.kind === "dir" };
      });
  };
}

/** The text with the token before the cursor replaced by the match. */
export function applyFileMatch(text: string, cursor: number, typed: string, match: FileMatch): { text: string; cursor: number } {
  const start = cursor - typed.length - 1;
  const inserted = match.directory ? match.value : `${match.value} `;
  const rest = match.directory ? text.slice(cursor) : text.slice(cursor).replace(/^ /, "");
  return { text: text.slice(0, start) + inserted + rest, cursor: start + inserted.length };
}

export type LineRange = { readonly first: number; readonly last: number };

/** `@src/a.ts lines 3-7`; a path that is no token stands in backquotes. */
export function fileReference(path: string, lines?: LineRange): string {
  const name = UNWRITABLE.test(path) ? `\`${path}\`` : `@${path}`;
  if (lines === undefined) return name;
  return `${name} ${lines.first === lines.last ? `line ${lines.first}` : `lines ${lines.first}-${lines.last}`}`;
}

/** A fence longer than any run of backquotes in the text. */
export function fenced(text: string, language = ""): string {
  const longest = Math.max(2, ...[...text.matchAll(/`+/g)].map(run => run[0].length));
  const fence = "`".repeat(longest + 1);
  return `${fence}${language}\n${text.replace(/\n$/, "")}\n${fence}`;
}
