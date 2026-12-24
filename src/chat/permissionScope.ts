// What an "always allow" rule covers. One function turns a permission request
// into the scope a rule for it would have. The same function makes the offer on
// the card and checks a later request: a rule matches when both scopes are the
// same text. When anything is unclear there is no scope, and the user is asked.
//
// The command and the files are what the agent reports. Rules save clicks; they
// are not a sandbox.

import { lstatSync, realpathSync } from "node:fs";
import { isAbsolute, join, parse, relative, resolve, sep } from "node:path";
import type { PermissionFacts } from "../connection/rawPermissionRequests.js";
import { isPlainObject } from "../util/guards.js";
import { literalText } from "../util/literalText.js";

/** All paths are real ones, without symlinks. `fields` and `input` are canonical JSON. */
export type PermissionScope =
  /** Read and search requests whose files are all inside `directory`. */
  | { readonly type: "read"; readonly directory: string; readonly fields: string }
  /** One command, equal in full, in `cwd`. */
  | { readonly type: "command"; readonly directory: string; readonly cwd: string; readonly tool: string | null; readonly input: string };

export type ScopeRequest = {
  readonly facts: PermissionFacts;
  /** The chat's project directory. */
  readonly directory: string;
  /** Where the asking agent or subagent works. */
  readonly cwd: string;
};

/** The two fields that never belong to a rule, at the top level only. */
const IGNORED = new Set(["description", "timeout"]);
const COMMAND_FIELDS = ["command", "cmd", "argv"];
const CWD_FIELDS = ["cwd", "workdir", "working_directory", "workingDirectory"];
/** What differs from one read to the next. Their paths are checked; every field
 * that is not here has to be equal. */
const READ_FIELDS = new Set([
  ...CWD_FIELDS, "path", "paths", "file", "files", "file_path", "filePath", "filepath", "absolute_path", "abs_path",
  "directory", "dir", "pattern", "patterns", "query", "regex", "glob", "globs", "include", "exclude",
  "offset", "limit", "line", "lines", "start_line", "end_line", "startLine", "endLine", "head_limit", "headLimit",
]);

/** A longer rule could not be shown in full. */
const MAX_INPUT = 4_000;
const MAX_DEPTH = 16;
const MAX_LOCATIONS = 50;
const MAX_STRINGS = 30;

class Unclear extends Error {}
function unclear(): never { throw new Unclear(); }

/** JSON with sorted keys: equal text means equal data. */
function canonical(value: unknown, depth = 0): string {
  if (depth > MAX_DEPTH) return unclear();
  if (value === null || typeof value === "string" || typeof value === "boolean") return JSON.stringify(value);
  if (typeof value === "number") return Number.isFinite(value) ? JSON.stringify(value) : unclear();
  if (Array.isArray(value)) return `[${value.map(entry => canonical(entry, depth + 1)).join(",")}]`;
  if (!isPlainObject(value)) return unclear();
  return `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${canonical(value[key], depth + 1)}`).join(",")}}`;
}

function canonicalFields(input: Record<string, unknown>, keep: (key: string) => boolean): string {
  // Entries, not an object: a field may be called "__proto__".
  const text = `{${Object.keys(input).filter(keep).sort().map(key => `${JSON.stringify(key)}:${canonical(input[key])}`).join(",")}}`;
  return text.length > MAX_INPUT ? unclear() : text;
}

/** The real path; undefined when nothing is there. */
function realPath(path: string): string | undefined {
  if (path.includes("\0")) return unclear();
  try {
    return realpathSync.native(path);
  } catch (error) {
    const { code } = error as NodeJS.ErrnoException;
    // No such name can exist, so nothing can be read there.
    if (code === "ENAMETOOLONG") return undefined;
    if (code !== "ENOENT" && code !== "ENOTDIR") return unclear();
  }
  // A link that leads nowhere now can lead somewhere later.
  try { lstatSync(path); } catch { return undefined; }
  return unclear();
}

const existing = (path: string): string => realPath(path) ?? unclear();

function isInside(root: string, path: string): boolean {
  const way = relative(root, path);
  return way === "" || (way !== ".." && !way.startsWith(`..${sep}`) && !isAbsolute(way));
}

const windows = process.platform === "win32";
const SEPARATORS = windows ? /[\\/]/ : /\//;

/** Where following `value` from `base` leads as far as it exists. */
function reach(base: string, value: string): string {
  let current = isAbsolute(value) ? existing(parse(value).root) : base;
  for (const part of (isAbsolute(value) ? value.slice(parse(value).root.length) : value).split(SEPARATORS)) {
    if (part === "" || part === ".") continue;
    const next = realPath(join(current, part));
    if (next === undefined) return current;
    current = next;
  }
  return current;
}

const hasParent = (path: string): boolean => path.split(/[\\/]/).includes("..");

/** Text that can mean a place other than the one it spells: the way up, a home
 * directory, a variable, a link, another path after the first one, or a pattern
 * that can become one of these. */
function isEvasive(value: string): boolean {
  const start = isAbsolute(value) ? parse(value).root.length : 0;
  const bare = (windows ? value.replace(/\\/g, "/") : value);
  const rest = bare.slice(start);
  // "{.,}./x", "[.][.]/x" and "\.\./x" all lead up.
  const plain = rest.replace(/[{}[\](),|'"\\]/g, "");
  return [rest, plain].some(text =>
    text.includes("..")
    || /[~`\0-\x1f\x7f]/.test(text)
    || /\$[A-Za-z_{(]|%[^%/]+%|%[0-9a-f]{2}|:\/\//i.test(text)
    // A dot and a wildcard can match "..".
    || /(?:^|[/{,(|])\.[*?[@!+(]|[*?\]]\.(?:\/|$)/.test(text)
    // A second absolute path, or a pattern that can begin with one.
    || /(?:^|[^\p{L}\p{N}_.*-])\//u.test(text)
    || (windows && /[A-Za-z]:/.test(text)));
}

function stringsOf(value: unknown, found: string[], depth = 0): string[] {
  if (depth > MAX_DEPTH) return unclear();
  if (typeof value === "string") found.push(value);
  else if (Array.isArray(value)) for (const entry of value) stringsOf(entry, found, depth + 1);
  else if (isPlainObject(value)) for (const key of Object.keys(value)) stringsOf(value[key], found, depth + 1);
  return found.length > MAX_STRINGS ? unclear() : found;
}

const isReadValue = (value: unknown): boolean =>
  value === null || typeof value === "string" || typeof value === "number"
  || (Array.isArray(value) && value.every(entry => typeof entry === "string"));

function readScope({ facts, cwd }: ScopeRequest, directory: string): PermissionScope {
  const { locations, rawInput } = facts;
  if (!Array.isArray(locations) || locations.length === 0 || locations.length > MAX_LOCATIONS) return unclear();
  const places = locations.map((location: unknown): string => {
    const path = isPlainObject(location) ? location.path : undefined;
    if (typeof path !== "string" || !isAbsolute(path) || hasParent(path)) return unclear();
    return existing(path);
  });
  if (!places.every(place => isInside(directory, place))) return unclear();
  if (rawInput === undefined || rawInput === null) return { type: "read", directory, fields: "{}" };
  if (!isPlainObject(rawInput)) return unclear();
  // Something that runs is not a read, whatever its kind says.
  if (COMMAND_FIELDS.some(key => Object.hasOwn(rawInput, key))) return unclear();
  const strings: string[] = [];
  for (const key of Object.keys(rawInput)) {
    if (IGNORED.has(key)) continue;
    if (READ_FIELDS.has(key) && !isReadValue(rawInput[key])) return unclear();
    stringsOf(rawInput[key], strings);
  }
  if (strings.some(isEvasive)) return unclear();
  // Which directory a relative path starts from is the agent's business: from
  // each one it could be, the path has to stay inside.
  const starts = [...new Set([directory, existing(cwd)])];
  const bases = new Set([...starts, ...places]);
  for (const text of strings) for (const base of starts) bases.add(reach(base, text));
  for (const text of strings) for (const base of bases) if (!isInside(directory, reach(base, text))) return unclear();
  return { type: "read", directory, fields: canonicalFields(rawInput, key => !IGNORED.has(key) && !READ_FIELDS.has(key)) };
}

const isCommand = (value: unknown): boolean => typeof value === "string"
  ? value.trim() !== ""
  : Array.isArray(value) && value.length > 0 && value.every(part => typeof part === "string");

function commandScope({ facts, cwd }: ScopeRequest, directory: string): PermissionScope {
  const { rawInput, tool } = facts;
  if (!isPlainObject(rawInput)) return unclear();
  const commands = COMMAND_FIELDS.filter(key => Object.hasOwn(rawInput, key));
  if (commands.length !== 1 || !isCommand(rawInput[commands[0]!])) return unclear();
  if (tool !== undefined && tool !== null && typeof tool !== "string") return unclear();
  const named = CWD_FIELDS.map(key => rawInput[key]).filter(value => value !== undefined && value !== null);
  if (named.length > 1 || named.some(value => typeof value !== "string" || value === "")) return unclear();
  return {
    type: "command", directory, tool: tool ?? null,
    cwd: existing(resolve(cwd, (named[0] as string | undefined) ?? ".")),
    input: canonicalFields(rawInput, key => !IGNORED.has(key)),
  };
}

/** The scope of a rule for this request; undefined: ask. */
export function permissionScope(request: ScopeRequest): PermissionScope | undefined {
  try {
    const directory = existing(request.directory);
    switch (request.facts.kind) {
      case "read":
      case "search": return readScope(request, directory);
      case "execute": return commandScope(request, directory);
      default: return undefined;
    }
  } catch (error) {
    if (error instanceof Unclear) return undefined;
    throw error;
  }
}

/** The whole scope as one text; what a match compares. */
export const scopeKey = (scope: PermissionScope): string => scope.type === "read"
  ? JSON.stringify([scope.type, scope.directory, scope.fields])
  : JSON.stringify([scope.type, scope.directory, scope.cwd, scope.tool, scope.input]);

/** A stored scope; undefined unless every part is there. */
export function parseScope(value: unknown): PermissionScope | undefined {
  if (!isPlainObject(value) || typeof value.directory !== "string") return undefined;
  const { type, directory, fields, cwd, tool, input } = value;
  if (type === "read" && isJsonObject(fields)) return { type, directory, fields };
  if (type === "command" && typeof cwd === "string" && (tool === null || typeof tool === "string") && isJsonObject(input)) {
    return { type, directory, cwd, tool, input };
  }
  return undefined;
}
function isJsonObject(text: unknown): text is string {
  if (typeof text !== "string") return false;
  try { return isPlainObject(JSON.parse(text)); } catch { return false; }
}

// --- In words ----------------------------------------------------------------

const written = (value: unknown): string => literalText(typeof value === "string" ? value : JSON.stringify(value));

/** A command whose spaces or signs would not show is written as a JSON string. */
const writtenCommand = (value: unknown): string =>
  typeof value === "string" && (literalText(value) !== value || value.trim() !== value) ? literalText(JSON.stringify(value)) : written(value);

/** Everything the rule compares, one part per line. */
export function describeScope(scope: PermissionScope): { title: string; lines: string[] } {
  const fields = Object.entries(JSON.parse(scope.type === "read" ? scope.fields : scope.input) as Record<string, unknown>);
  const others = fields.filter(([key]) => scope.type === "read" || !COMMAND_FIELDS.includes(key))
    .map(([key, value]) => `With ${literalText(key)}: ${literalText(JSON.stringify(value))}`);
  if (scope.type === "read") {
    return {
      title: "Read and search in this project",
      lines: [`Every read and search whose files are all inside ${written(scope.directory)}`, ...others],
    };
  }
  const command = fields.find(([key]) => COMMAND_FIELDS.includes(key))?.[1];
  return {
    title: "This exact command",
    lines: [
      `Command: ${writtenCommand(command)}`,
      `Runs in: ${written(scope.cwd)}`,
      ...(scope.tool === null ? [] : [`Tool: ${written(scope.tool)}`]),
      ...others,
    ],
  };
}

const MAX_NAME = 160;
/** One line that names the rule in the record of an automatic answer. */
export function scopeName(scope: PermissionScope): string {
  const { title, lines } = describeScope(scope);
  if (scope.type === "read") return title;
  const name = `${title}, ${lines[0]!.replace(/^C/, "c").replace(/\s*\n\s*/g, " ")}`;
  return name.length > MAX_NAME ? `${name.slice(0, MAX_NAME)}…` : name;
}
