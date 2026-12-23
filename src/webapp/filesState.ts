// Pure Files navigation state for the browser shell. No DOM, no storage
// and no transport — the view feeds decoded pixels, sorted rows and sliced lines
// back through CSS. The tab-local hint is untrusted: every field is re-derived.

import {
  FILES_DEFAULT_WIDTH, FILES_HINT_KEY, FILES_HINT_VERSION, FILES_MAX_WIDTH, FILES_MIN_WIDTH,
  type FilesEntryView,
} from "../files/contract.js";
import { CHAT_MIN, SEPARATOR_SIZE } from "./splitMetrics.js";
import { createSplitterModel, isSplitterResetKey, splitterStepSize } from "./splitterModel.js";
import { isPlainObject, isObjectLike } from "../util/guards.js";

export type FilesHintScroll = { treeTop: number; contentTop: number; contentLeft: number };

/** The only persisted Files state. Never file text, never an absolute path. */
export type FilesHint = {
  v: number;
  projectId: string | null;
  selectedPath: string | null;
  expandedDirs: string[];
  wrap: boolean;
  hidden: boolean;
  scroll: FilesHintScroll;
  filesWidth: number;
};

export type FilesLayoutMode = "closed" | "column" | "takeover";

const MAX_EXPANDED = 200;

/** The tree/preview horizontal splitter geometry and its tab-local hint key
 * (mirrors the shell rail split's own sessionStorage number). */
export const FILES_TREE_MIN = 80;
export const FILES_TREE_MAX = 480;
export const FILES_TREE_DEFAULT = 180;
export const FILES_CONTENT_MIN = 120;
export const FILES_HEAD_MIN = 41;
export const FILES_TREE_HEIGHT_KEY = "schaltpult.files.treeHeight";

const FILES_TREE_MODEL = createSplitterModel({
  min: FILES_TREE_MIN,
  max: FILES_TREE_MAX,
  default: FILES_TREE_DEFAULT,
  reserved: [FILES_HEAD_MIN, FILES_CONTENT_MIN, SEPARATOR_SIZE],
  direction: "left",
});

const FILES_MODEL = createSplitterModel({
  min: FILES_MIN_WIDTH,
  max: FILES_MAX_WIDTH,
  default: FILES_DEFAULT_WIDTH,
  reserved: [SEPARATOR_SIZE, CHAT_MIN, SEPARATOR_SIZE],
  direction: "right",
});

/** A project-relative, "/"-separated wire path with no traversal or root. */
export function isProjectRelativePath(value: unknown): value is string {
  if (typeof value !== "string" || value === "" || value.length > 1024) return false;
  if (value.includes("\u0000") || value.includes("\\")) return false;
  if (value.startsWith("/") || /^[A-Za-z]:/.test(value) || value.endsWith("/")) return false;
  return value.split("/").every((segment) => segment !== "" && segment !== "." && segment !== "..");
}

function finiteNonNegative(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : null;
}

function defaults(projectId: string | null): FilesHint {
  return {
    v: FILES_HINT_VERSION,
    projectId,
    selectedPath: null,
    expandedDirs: [],
    wrap: false,
    hidden: false,
    scroll: { treeTop: 0, contentTop: 0, contentLeft: 0 },
    filesWidth: FILES_DEFAULT_WIDTH,
  };
}

function decodeScroll(raw: unknown): FilesHintScroll | null {
  if (!isObjectLike(raw)) return null;
  const record = raw;
  const treeTop = finiteNonNegative(record.treeTop);
  const contentTop = finiteNonNegative(record.contentTop);
  const contentLeft = finiteNonNegative(record.contentLeft);
  if (treeTop === null || contentTop === null || contentLeft === null) return null;
  return { treeTop, contentTop, contentLeft };
}

/** Total decode of the untrusted tab hint: any bad field falls back to defaults. */
export function decodeFilesHint(raw: string | null, projectId: string | null): FilesHint {
  if (typeof raw !== "string" || raw === "" || projectId === null) return defaults(projectId);
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return defaults(projectId);
  }
  if (!isPlainObject(parsed)) return defaults(projectId);
  const record = parsed;
  if (record.v !== FILES_HINT_VERSION || record.projectId !== projectId) return defaults(projectId);
  if (typeof record.wrap !== "boolean" || typeof record.hidden !== "boolean") return defaults(projectId);
  const filesWidth = record.filesWidth;
  if (typeof filesWidth !== "number" || !Number.isFinite(filesWidth)
    || filesWidth < FILES_MIN_WIDTH || filesWidth > FILES_MAX_WIDTH) return defaults(projectId);
  const scroll = decodeScroll(record.scroll);
  if (scroll === null) return defaults(projectId);
  if (record.selectedPath !== null && typeof record.selectedPath !== "string") return defaults(projectId);
  if (!Array.isArray(record.expandedDirs)) return defaults(projectId);
  if (record.expandedDirs.length > MAX_EXPANDED) return defaults(projectId);

  const selectedPath = isProjectRelativePath(record.selectedPath) ? record.selectedPath : null;
  const expandedDirs: string[] = [];
  for (const entry of record.expandedDirs) {
    if (isProjectRelativePath(entry) && !expandedDirs.includes(entry)) expandedDirs.push(entry);
  }
  return {
    v: FILES_HINT_VERSION,
    projectId,
    selectedPath,
    expandedDirs,
    wrap: record.wrap,
    hidden: record.hidden,
    scroll,
    filesWidth,
  };
}

/** The most projects whose hint is kept; the oldest goes first. */
export const MAX_FILES_HINTS = 16;

type HintStorage = Pick<Storage, "getItem" | "setItem">;

/** The stored hints as text, one per project, the latest last. */
function storedHints(storage: HintStorage): { projectId: string; raw: string }[] {
  try {
    const parsed: unknown = JSON.parse(storage.getItem(FILES_HINT_KEY) ?? "[]");
    if (!Array.isArray(parsed)) return [];
    return parsed.flatMap((entry: unknown) =>
      isPlainObject(entry) && typeof entry.projectId === "string" ? [{ projectId: entry.projectId, raw: JSON.stringify(entry) }] : []);
  } catch {
    return [];
  }
}

export function readFilesHint(storage: HintStorage | null, projectId: string | null): FilesHint {
  const stored = storage === null ? undefined : storedHints(storage).find(entry => entry.projectId === projectId);
  return decodeFilesHint(stored?.raw ?? null, projectId);
}

/** Throws when the storage refuses. */
export function writeFilesHint(storage: HintStorage, hint: FilesHint): void {
  const others = storedHints(storage).filter(entry => entry.projectId !== hint.projectId).slice(1 - MAX_FILES_HINTS);
  storage.setItem(FILES_HINT_KEY, `[${[...others.map(entry => entry.raw), encodeFilesHint(hint)].join(",")}]`);
}

/** Encode exactly the §6.6 key set; offending paths are dropped, never echoed. */
export function encodeFilesHint(hint: FilesHint): string {
  const expandedDirs = hint.expandedDirs
    .filter(isProjectRelativePath)
    .filter((path, index, all) => all.indexOf(path) === index)
    .slice(0, MAX_EXPANDED);
  const rawWidth = Number.isFinite(hint.filesWidth) ? hint.filesWidth : FILES_DEFAULT_WIDTH;
  return JSON.stringify({
    v: FILES_HINT_VERSION,
    projectId: hint.projectId,
    selectedPath: isProjectRelativePath(hint.selectedPath) ? hint.selectedPath : null,
    expandedDirs,
    wrap: hint.wrap === true,
    hidden: hint.hidden === true,
    scroll: {
      treeTop: Math.max(0, finiteNonNegative(hint.scroll.treeTop) ?? 0),
      contentTop: Math.max(0, finiteNonNegative(hint.scroll.contentTop) ?? 0),
      contentLeft: Math.max(0, finiteNonNegative(hint.scroll.contentLeft) ?? 0),
    },
    filesWidth: Math.min(Math.max(FILES_MIN_WIDTH, rawWidth), FILES_MAX_WIDTH),
  });
}

/** Hard 240–1600 bound, used while the viewport is not yet known. */
export function clampFilesWidthStatic(pref: number): number {
  return FILES_MODEL.clampStatic(pref);
}

/** Chat keeps 240px plus both 8px separators; Files takes what remains. */
export function clampFilesWidth(pref: number, viewportWidth: number, railWidth: number): number {
  return FILES_MODEL.clamp(pref, FILES_MODEL.available(viewportWidth, railWidth));
}

/** One derived layout mode — never a latched state. */
export function filesLayoutMode(open: boolean, viewportWidth: number, railWidth: number): FilesLayoutMode {
  if (!open) return "closed";
  const available = FILES_MODEL.available(viewportWidth, railWidth);
  return available >= FILES_MIN_WIDTH ? "column" : "takeover";
}

/** §6.2 separator keys: ArrowLeft grows Files, ArrowRight shrinks it. */
export function stepFiles(current: number, key: string, shift: boolean): number {
  return FILES_MODEL.step(current, key, shift);
}

/** The tree height preference from sessionStorage; absent/bad reads the default. */
export function decodeTreeHeight(raw: string | null): number {
  if (raw === null || raw.trim() === "") return FILES_TREE_DEFAULT;
  const value = Number(raw);
  return Number.isFinite(value) ? FILES_TREE_MODEL.clampStatic(value) : FILES_TREE_DEFAULT;
}

/** Clamp a tree height preference against the region's available height. */
export function clampTreeHeight(pref: number, regionHeight: number): number {
  return FILES_TREE_MODEL.clamp(pref, FILES_TREE_MODEL.available(regionHeight));
}

/** The separator's aria-valuemax for one region height. */
export function treeHeightMax(regionHeight: number): number {
  return Math.min(FILES_TREE_MAX, Math.max(FILES_TREE_MIN, FILES_TREE_MODEL.available(regionHeight)));
}

/** ArrowDown grows the top tree pane, ArrowUp shrinks it; reset keys restore
 * the default. Mirrors `stepSplit` for the horizontal separator. */
export function stepTreeHeight(current: number, key: string, shift: boolean, regionHeight: number): number {
  if (isSplitterResetKey(key)) return clampTreeHeight(FILES_TREE_DEFAULT, regionHeight);
  const step = splitterStepSize(shift);
  if (key === "ArrowDown") return clampTreeHeight(current + step, regionHeight);
  if (key === "ArrowUp") return clampTreeHeight(current - step, regionHeight);
  return current;
}

/** Directories first, case-insensitive; a raw-name tiebreak keeps order stable. */
export function sortEntries(entries: readonly FilesEntryView[]): FilesEntryView[] {
  return [...entries].sort((a, b) => {
    if (a.kind !== b.kind) return a.kind === "dir" ? -1 : 1;
    const folded = a.name.toLowerCase().localeCompare(b.name.toLowerCase());
    if (folded !== 0) return folded;
    return a.name < b.name ? -1 : a.name > b.name ? 1 : 0;
  });
}

/** Hidden filtering is a render-time row filter over the already-listed set. */
export function visibleEntries(entries: readonly FilesEntryView[], showHidden: boolean): FilesEntryView[] {
  return showHidden ? [...entries] : entries.filter((entry) => !entry.name.startsWith("."));
}

/** Toggle exactly one directory path; the hint stays bounded at 200 entries. */
export function toggleExpanded(expanded: readonly string[], path: string): string[] {
  if (expanded.includes(path)) return expanded.filter((entry) => entry !== path);
  if (expanded.length >= MAX_EXPANDED) return [...expanded];
  return [...expanded, path];
}

/** Split a body around one line without copying or normalizing its text. */
export function lineSlice(text: string, line: number): {
  before: string;
  mark: string | null;
  after: string;
  lineCount: number;
} {
  const lines = text.split("\n");
  const lineCount = lines.length;
  if (!Number.isInteger(line) || line < 1 || line > lineCount) {
    return { before: text, mark: null, after: "", lineCount };
  }
  const before = line === 1 ? "" : `${lines.slice(0, line - 1).join("\n")}\n`;
  const after = line === lineCount ? "" : `\n${lines.slice(line).join("\n")}`;
  return { before, mark: lines[line - 1] ?? "", after, lineCount };
}
