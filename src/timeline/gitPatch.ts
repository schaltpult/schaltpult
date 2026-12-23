// Pure parser for ACP v2 `git_patch` text. Absolute paths, no `a/`
// `b/` prefixes, one or more `diff --git` sections, rename/copy headers,
// `/dev/null`, "\ No newline at end of file" and Git-quoted paths.
//
// Hostile input is bounded: the caller caps the text before parsing (the
// reducer caps at RAW_DETAIL_CAP) and this module refuses absurd section,
// file or line counts. No regex backtracking, no recursion, no Node imports
// (the module is safe to bundle into a renderer if needed).

type GitPatchLine = {
  op: " " | "+" | "-";
  text: string;
  /** 1-based line number on the old side; absent on added lines. */
  oldNo?: number;
  /** 1-based line number on the new side; absent on removed lines. */
  newNo?: number;
  /** Git's "\ No newline at end of file" marker applies to this line. */
  noNewline?: boolean;
};

export type GitPatchHunk = {
  oldStart: number;
  oldCount: number;
  newStart: number;
  newCount: number;
  /** Text after the closing `@@` (the enclosing function, when Git knows it). */
  section?: string;
  lines: GitPatchLine[];
};

export type GitPatchOperation = "add" | "delete" | "modify" | "move" | "copy";

export type GitPatchFile = {
  /** Absolute path after the operation. */
  path: string;
  /** Absolute path before a move/copy. */
  oldPath?: string;
  operation: GitPatchOperation;
  hunks: GitPatchHunk[];
  /** A binary section (`Binary files … differ` / `GIT binary patch`). */
  binary: boolean;
};

export type GitPatchResult =
  | { ok: true; files: GitPatchFile[] }
  | { ok: false; reason: string };

/** Section/file/line bounds keep a hostile patch from allocating without end. */
const MAX_SECTIONS = 500;
const MAX_HUNKS_PER_FILE = 500;
const MAX_LINES_PER_PATCH = 100_000;

type HeaderPaths = { first: string; second?: string };

/** Reads one whitespace-delimited token, honouring Git's C-style quoting. */
function readToken(line: string, start: number): { token: string; next: number } | undefined {
  let i = start;
  while (i < line.length && line[i] === " ") i++;
  if (i >= line.length) return undefined;
  if (line[i] !== '"') {
    const end = line.indexOf(" ", i);
    const stop = end === -1 ? line.length : end;
    return { token: line.slice(i, stop), next: stop };
  }
  i++;
  let out = "";
  while (i < line.length) {
    const ch = line[i]!;
    if (ch === '"') return { token: out, next: i + 1 };
    if (ch !== "\\") { out += ch; i++; continue; }
    const esc = line[i + 1];
    i += 2;
    if (esc === undefined) return undefined;
    switch (esc) {
      case '"': out += '"'; break;
      case "\\": out += "\\"; break;
      case "n": out += "\n"; break;
      case "t": out += "\t"; break;
      case "r": out += "\r"; break;
      case "b": out += "\b"; break;
      case "f": out += "\f"; break;
      case "v": out += "\v"; break;
      case "a": out += "\x07"; break;
      default:
        if (esc >= "0" && esc <= "7") {
          // Up to three octal digits encode one byte; collect the byte run and
          // decode it as UTF-8 only once the token is complete.
          let digits = esc;
          while (digits.length < 3 && i < line.length && line[i]! >= "0" && line[i]! <= "7") {
            digits += line[i]!;
            i++;
          }
          out += `\u0000${digits.padStart(3, "0")}`;
        } else {
          return undefined;
        }
    }
  }
  return undefined;
}

/** Git quotes non-ASCII bytes as octal; decode the accumulated byte runs. */
function decodeOctalRuns(token: string): string {
  if (!token.includes("\u0000")) return token;
  let out = "";
  let i = 0;
  while (i < token.length) {
    if (token[i] !== "\u0000") { out += token[i]; i++; continue; }
    const bytes: number[] = [];
    while (i < token.length && token[i] === "\u0000") {
      const digits = token.slice(i + 1, i + 4);
      const value = Number.parseInt(digits, 8);
      if (digits.length !== 3 || !Number.isSafeInteger(value)) return token;
      bytes.push(value & 0xff);
      i += 4;
    }
    out += new TextDecoder().decode(new Uint8Array(bytes));
  }
  return out;
}

function unquotePath(raw: string): string | undefined {
  const trimmed = raw.trim();
  if (trimmed.length === 0) return undefined;
  if (!trimmed.startsWith('"')) return decodeOctalRuns(trimmed);
  const parsed = readToken(trimmed, 0);
  if (parsed === undefined) return undefined;
  // Reject trailing garbage after the closing quote (a malformed header).
  if (trimmed.slice(parsed.next).trim().length > 0) return undefined;
  return decodeOctalRuns(parsed.token);
}

function headerPaths(rest: string): HeaderPaths | undefined {
  const first = readToken(rest, 0);
  if (first === undefined) return undefined;
  const second = readToken(rest, first.next);
  if (second === undefined) return { first: decodeOctalRuns(first.token) };
  const trailing = rest.slice(second.next).trim();
  if (trailing.length === 0) {
    return { first: decodeOctalRuns(first.token), second: decodeOctalRuns(second.token) };
  }
  const equal = equalNamePaths(rest);
  if (equal === undefined) return undefined;
  return { first: decodeOctalRuns(equal.first), second: decodeOctalRuns(equal.second) };
}

/** Unquoted equal-name header (`diff --git X X`, or Git's `a/X b/X`): both
 *  names have equal length, so the midpoint space is the only split. */
function equalNamePaths(rest: string): { first: string; second: string } | undefined {
  if (rest.length % 2 === 0) return undefined;
  const mid = (rest.length - 1) / 2;
  if (rest[mid] !== " " || mid === 0) return undefined;
  const first = rest.slice(0, mid);
  const second = rest.slice(mid + 1);
  if (first === second) return { first, second };
  if (first.startsWith("a/") && second.startsWith("b/") && first.slice(2) === second.slice(2)) {
    return { first, second };
  }
  return undefined;
}

/** `/dev/null` is the missing side; strip a diff timestamp after a tab. */
function sidePath(raw: string): string | null | undefined {
  let value = raw;
  const tab = value.indexOf("\t");
  if (tab >= 0) value = value.slice(0, tab);
  value = value.trim();
  if (value === "/dev/null") return null;
  const path = unquotePath(value);
  return path === undefined ? undefined : path;
}

const HUNK_HEADER = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@(?: (.*))?$/;

type DraftHunk = {
  oldStart: number;
  oldCount: number;
  newStart: number;
  newCount: number;
  section?: string;
  lines: GitPatchLine[];
  /** Running counters: kept so line numbering stays O(1) per line. */
  oldSeen: number;
  newSeen: number;
};

type DraftFile = {
  headerNames?: HeaderPaths;
  oldPath?: string | null;
  newPath?: string | null;
  renameFrom?: string;
  renameTo?: string;
  copyFrom?: string;
  copyTo?: string;
  hint?: GitPatchOperation;
  binary: boolean;
  hunks: DraftHunk[];
};

function splitPatchLines(text: string): string[] {
  const raw = text.split("\n");
  if (text.endsWith("\n")) raw.pop();
  // A patch that was itself written with CRLF would otherwise poison every
  // header; strip one CR per line only when the whole patch uses it.
  if (raw.length > 0 && raw.every((line) => line.endsWith("\r"))) {
    return raw.map((line) => line.slice(0, -1));
  }
  return raw;
}

function hunkCounts(lines: readonly GitPatchLine[]): { oldCount: number; newCount: number } {
  let oldCount = 0;
  let newCount = 0;
  for (const line of lines) {
    if (line.op === " " || line.op === "-") oldCount++;
    if (line.op === " " || line.op === "+") newCount++;
  }
  return { oldCount, newCount };
}

/** Convert headers + hunks to one file; undefined means a malformed section. */
function finishFile(draft: DraftFile): GitPatchFile | undefined {
  if (draft.hunks.length > MAX_HUNKS_PER_FILE) return undefined;
  for (const hunk of draft.hunks) {
    const counts = hunkCounts(hunk.lines);
    // A patch whose declared counts disagree with its body cannot be applied
    // exactly; refuse it rather than render a plausible lie.
    if (counts.oldCount !== hunk.oldCount || counts.newCount !== hunk.newCount) return undefined;
  }
  let path: string | undefined;
  let oldPath: string | undefined;
  let operation: GitPatchOperation = draft.hint ?? "modify";
  if (draft.copyFrom !== undefined && draft.copyTo !== undefined) {
    operation = "copy";
    oldPath = draft.copyFrom;
    path = draft.copyTo;
  } else if (draft.renameFrom !== undefined && draft.renameTo !== undefined) {
    operation = "move";
    oldPath = draft.renameFrom;
    path = draft.renameTo;
  } else if (draft.oldPath === null && typeof draft.newPath === "string") {
    operation = "add";
    path = draft.newPath;
  } else if (draft.newPath === null && typeof draft.oldPath === "string") {
    operation = "delete";
    path = draft.oldPath;
  } else if (typeof draft.oldPath === "string" && typeof draft.newPath === "string") {
    if (draft.oldPath !== draft.newPath) {
      operation = "move";
      oldPath = draft.oldPath;
    }
    path = draft.newPath;
  } else if (typeof draft.newPath === "string") {
    path = draft.newPath;
  } else if (typeof draft.oldPath === "string") {
    path = draft.oldPath;
  }
  if (path === undefined) {
    // Binary sections often carry only `diff --git <old> <new>`.
    const names = draft.headerNames;
    if (names !== undefined) {
      path = names.second ?? names.first;
      if (names.second !== undefined && names.second !== names.first && operation !== "add" && operation !== "delete") {
        oldPath = names.first;
        operation = "move";
      }
    }
  }
  if (path === undefined || path.length === 0) return undefined;
  return {
    path,
    ...(oldPath !== undefined ? { oldPath } : {}),
    operation,
    hunks: draft.hunks.map((hunk) => ({
      oldStart: hunk.oldStart,
      oldCount: hunk.oldCount,
      newStart: hunk.newStart,
      newCount: hunk.newCount,
      ...(hunk.section !== undefined ? { section: hunk.section } : {}),
      lines: hunk.lines,
    })),
    binary: draft.binary,
  };
}

/**
 * Parse Git `--patch` text. The result is all-or-nothing: one malformed
 * section rejects the whole patch so the renderer can fall back to the raw
 * escaped text instead of showing a partially trusted diff.
 */
export function parseGitPatch(text: string): GitPatchResult {
  if (text.trim().length === 0) return { ok: false, reason: "empty patch" };
  const lines = splitPatchLines(text);
  if (lines.length > MAX_LINES_PER_PATCH) return { ok: false, reason: "patch too large" };
  const files: GitPatchFile[] = [];
  let draft: DraftFile | undefined;
  let hunk: DraftHunk | undefined;
  let hunkLine = 0;

  const closeHunk = (): boolean => {
    if (draft === undefined || hunk === undefined) return true;
    draft.hunks.push(hunk);
    hunk = undefined;
    return true;
  };
  const closeFile = (): boolean => {
    if (draft === undefined) return true;
    const file = finishFile(draft);
    draft = undefined;
    if (file === undefined) return false;
    files.push(file);
    return files.length <= MAX_SECTIONS;
  };

  for (const line of lines) {
    if (line.startsWith("diff --git ")) {
      if (!closeHunk() || !closeFile()) return { ok: false, reason: "malformed diff section" };
      draft = { headerNames: headerPaths(line.slice("diff --git ".length)), binary: false, hunks: [] };
      continue;
    }
    if (draft === undefined) return { ok: false, reason: "content before the first diff section" };

    if (hunk !== undefined && line.startsWith("\\")) {
      const previous = hunk.lines[hunk.lines.length - 1];
      if (previous === undefined) return { ok: false, reason: "dangling no-newline marker" };
      previous.noNewline = true;
      continue;
    }

    if (hunk !== undefined && hunk.oldSeen === hunk.oldCount && hunk.newSeen === hunk.newCount) {
      if (!closeHunk()) return { ok: false, reason: "malformed hunk" };
      if (line === "" || line === "-- " || line === "--") continue;
      if (!line.startsWith("@@ ")) return { ok: false, reason: "malformed hunk line" };
    }

    if (line.startsWith("@@ ")) {
      if (!closeHunk()) return { ok: false, reason: "malformed hunk" };
      const match = HUNK_HEADER.exec(line);
      if (match === null) return { ok: false, reason: "malformed hunk header" };
      const oldStart = Number(match[1]);
      const oldCount = match[2] === undefined ? 1 : Number(match[2]);
      const newStart = Number(match[3]);
      const newCount = match[4] === undefined ? 1 : Number(match[4]);
      if (![oldStart, oldCount, newStart, newCount].every((n) => Number.isSafeInteger(n) && n >= 0)) {
        return { ok: false, reason: "hunk header out of range" };
      }
      hunk = {
        oldStart,
        oldCount,
        newStart,
        newCount,
        ...(match[5] !== undefined && match[5].length > 0 ? { section: match[5] } : {}),
        lines: [],
        oldSeen: 0,
        newSeen: 0,
      };
      continue;
    }

    if (hunk !== undefined) {
      const op = line[0];
      if (op !== " " && op !== "+" && op !== "-") return { ok: false, reason: "malformed hunk line" };
      const value = line.slice(1);
      const parsed: GitPatchLine = { op, text: value };
      if (op === " " || op === "-") parsed.oldNo = hunk.oldStart + hunk.oldSeen++;
      if (op === " " || op === "+") parsed.newNo = hunk.newStart + hunk.newSeen++;
      hunk.lines.push(parsed);
      hunkLine++;
      if (hunkLine > MAX_LINES_PER_PATCH) return { ok: false, reason: "patch too large" };
      continue;
    }

    if (line.startsWith("--- ")) {
      const path = sidePath(line.slice(4));
      if (path === undefined) return { ok: false, reason: "malformed --- path" };
      draft.oldPath = path;
      continue;
    }
    if (line.startsWith("+++ ")) {
      const path = sidePath(line.slice(4));
      if (path === undefined) return { ok: false, reason: "malformed +++ path" };
      draft.newPath = path;
      continue;
    }
    if (line.startsWith("rename from ")) { draft.renameFrom = unquotePath(line.slice(12)); continue; }
    if (line.startsWith("rename to ")) { draft.renameTo = unquotePath(line.slice(10)); continue; }
    if (line.startsWith("copy from ")) { draft.copyFrom = unquotePath(line.slice(10)); continue; }
    if (line.startsWith("copy to ")) { draft.copyTo = unquotePath(line.slice(8)); continue; }
    if (line.startsWith("new file mode ")) { draft.hint = "add"; continue; }
    if (line.startsWith("deleted file mode ")) { draft.hint = "delete"; continue; }
    if (line.startsWith("Binary files ") || line === "GIT binary patch") { draft.binary = true; continue; }
    // Mode/index/similarity lines carry no renderable state.
  }
  if (!closeHunk() || !closeFile()) return { ok: false, reason: "malformed diff section" };
  if (files.length === 0) return { ok: false, reason: "no diff sections" };
  return { ok: true, files };
}
