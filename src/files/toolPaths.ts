// Pure path helpers over page-held tool data: resolve agent-reported paths
// against a project root and derive the files edit-kind tool calls changed.
// No DOM, no node:*, no storage — raw paths in, bounded wire paths out.

import { isPlainObject } from "../util/guards.js";

export type ToolPathLocation = { path: string; line?: number };

export type ProjectPathResult =
  | { ok: true; path: string }
  | { ok: false; reason: "outside" | "invalid" };

/** Mirror of the host-side `files/read` line bound (`MAX_FILE_LINE`). */
const MAX_LOCATION_LINE = 10_000_000;
const MAX_PATH_LENGTH = 1024;
/** Host-attached receipt-time cwd bound (same 4096 cap as wire directory hints). */
export const MAX_TOOL_CWD_LENGTH = 4_096;

function normalizeSlashes(value: string): string {
  return value.replace(/\\/g, "/");
}

function stripTrailingSlashes(value: string): string {
  return value.replace(/\/+$/u, "");
}

function isAbsolutePath(value: string): boolean {
  return value.startsWith("/") || /^[A-Za-z]:\//.test(value);
}

function driveOf(value: string): string | null {
  const match = /^[A-Za-z]:/.exec(value);
  return match === null ? null : match[0]!;
}

/** Lexically normalize one absolute forward-slash path (resolving "." / ".."). */
function cleanAbsolute(value: string): string | null {
  const prefix = value.startsWith("/")
    ? "/"
    : /^[A-Za-z]:\//.test(value)
      ? `${value.slice(0, 2)}/`
      : null;
  if (prefix === null) return null;
  const out: string[] = [];
  for (const segment of value.slice(prefix.length).split("/")) {
    if (segment === "" || segment === ".") continue;
    if (segment === "..") {
      if (out.length > 0) out.pop();
      continue;
    }
    out.push(segment);
  }
  return `${prefix}${out.join("/")}`;
}

function isWirePath(value: string): boolean {
  if (value === "" || value.length > MAX_PATH_LENGTH) return false;
  if (value.includes("\u0000") || value.includes("\\")) return false;
  if (value.startsWith("/") || /^[A-Za-z]:/.test(value) || value.endsWith("/")) return false;
  return value.split("/").every((segment) => segment !== "" && segment !== "." && segment !== "..");
}

/** Resolve one agent-reported path (absolute or relative to `baseDir`) to a
 * project-relative wire path; anything escaping `projectRoot` is `outside`. */
export function resolveProjectPath(
  rawPath: string,
  projectRoot: string,
  baseDir: string = projectRoot,
): ProjectPathResult {
  if (typeof rawPath !== "string" || rawPath.length === 0 || rawPath.length > MAX_PATH_LENGTH) {
    return { ok: false, reason: "invalid" };
  }
  if (rawPath.includes("\u0000")) return { ok: false, reason: "invalid" };
  const path = normalizeSlashes(rawPath);
  if (path.startsWith("~")) return { ok: false, reason: "outside" };
  const rootRaw = stripTrailingSlashes(normalizeSlashes(projectRoot));
  const root = cleanAbsolute(rootRaw);
  if (root === null) return { ok: false, reason: "invalid" };

  let absolute: string | null;
  if (isAbsolutePath(path)) {
    absolute = cleanAbsolute(path);
  } else {
    const baseRaw = stripTrailingSlashes(normalizeSlashes(baseDir));
    const base = cleanAbsolute(baseRaw) ?? root;
    absolute = cleanAbsolute(`${base}/${path}`);
  }
  if (absolute === null) return { ok: false, reason: "invalid" };

  const fold = driveOf(root) !== null || driveOf(absolute) !== null;
  const rootCmp = fold ? root.toLowerCase() : root;
  const absCmp = fold ? absolute.toLowerCase() : absolute;
  if (absCmp === rootCmp || !absCmp.startsWith(`${rootCmp}/`)) return { ok: false, reason: "outside" };
  const relative = absolute.slice(root.length + 1);
  if (!isWirePath(relative)) return { ok: false, reason: "invalid" };
  return { ok: true, path: relative };
}

function parseLocation(raw: unknown): ToolPathLocation | null {
  if (!isPlainObject(raw)) return null;
  const path = raw.path;
  if (typeof path !== "string" || path.length === 0 || path.length > MAX_PATH_LENGTH) return null;
  const line = raw.line;
  if (typeof line === "number" && Number.isInteger(line) && line >= 1 && line <= MAX_LOCATION_LINE) {
    return { path, line };
  }
  return { path };
}

/** The optional receipt-time cwd a child tool item carries; malformed values read absent. */
export function toolCwdOf(item: unknown): string | undefined {
  if (!isPlainObject(item)) return undefined;
  const cwd = item.receiptCwd;
  if (typeof cwd !== "string" || cwd.length === 0 || cwd.length > MAX_TOOL_CWD_LENGTH) return undefined;
  return cwd.includes("\u0000") ? undefined : cwd;
}

/** The bounded location entries of one tool item, in wire order. */
export function toolLocationsOf(item: unknown): ToolPathLocation[] {
  if (!isPlainObject(item)) return [];
  const locations = item.locations;
  if (!Array.isArray(locations)) return [];
  const out: ToolPathLocation[] = [];
  for (const entry of locations) {
    const parsed = parseLocation(entry);
    if (parsed !== null) out.push(parsed);
  }
  return out;
}

/** The bounded location entries of one permission card (pending or settled). */
export function permissionLocationsOf(card: unknown): ToolPathLocation[] {
  return toolLocationsOf(card);
}

function rawPathsOf(item: Record<string, unknown>): string[] {
  const paths: string[] = [];
  for (const location of toolLocationsOf(item)) paths.push(location.path);
  const diffs = item.diffs;
  if (!Array.isArray(diffs)) return paths;
  for (const diff of diffs) {
    if (!isPlainObject(diff)) continue;
    if (typeof diff.path === "string" && diff.path.length > 0) paths.push(diff.path);
    for (const key of ["files", "changes"] as const) {
      const list = diff[key];
      if (!Array.isArray(list)) continue;
      for (const entry of list) {
        if (isPlainObject(entry) && typeof entry.path === "string" && entry.path.length > 0) paths.push(entry.path);
      }
    }
  }
  return paths;
}

/** Per-item base directory: a callback resolves each tool row against its own
 * receipt-time cwd; a string applies one base to every row (project root when absent). */
export type ToolBaseDir = string | ((item: Record<string, unknown>) => string | undefined);

/** Project-relative paths touched by edit-kind tool calls, sorted and unique. */
export function changedPathsFromItems(
  items: readonly unknown[],
  projectRoot: string | null | undefined,
  baseDir: ToolBaseDir = projectRoot ?? "",
): string[] {
  if (typeof projectRoot !== "string" || projectRoot.length === 0) return [];
  const out = new Set<string>();
  for (const item of items) {
    if (!isPlainObject(item) || item.type !== "tool" || item.kind !== "edit") continue;
    const base = typeof baseDir === "function" ? baseDir(item) ?? projectRoot : baseDir;
    for (const raw of rawPathsOf(item)) {
      const resolved = resolveProjectPath(raw, projectRoot, base);
      if (resolved.ok) out.add(resolved.path);
    }
  }
  return [...out].sort();
}
