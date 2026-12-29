// Browser-safe Files wire contract: data types and limits
// only — no runtime imports, no node:*, no fs. Both the server reader and the
// webapp renderer type-import this module, so it stays import-pure.

/** Whole-file ceiling: a larger file is refused whole, never truncated. */
export const MAX_FILE_BYTES = 1_048_576;
/** Whole-file line ceiling, checked after decode. */
export const MAX_FILE_LINES = 20_000;
/** Binary sniff window: a NUL in the first this-many bytes means binary. */
export const SNIFF_BYTES = 8_192;
/** Files region geometry (shell tokens mirror these). */
export const FILES_DEFAULT_WIDTH = 360;
export const FILES_MIN_WIDTH = 240;
export const FILES_MAX_WIDTH = 1600;
/** Versioned tab-local navigation hint; never a server authority. */
export const FILES_HINT_KEY = "schaltpult.files.v1";
export const FILES_HINT_VERSION = 1;
/** Longest accepted project-relative wire path. */
export const MAX_WIRE_PATH_LENGTH = 1_024;

/** A project-relative, "/"-separated wire path with no root, drive, backslash or dot segment. */
export function isWirePath(value: unknown): value is string {
  if (typeof value !== "string" || value === "" || value.length > MAX_WIRE_PATH_LENGTH) return false;
  if (value.includes("\u0000") || value.includes("\\")) return false;
  if (value.startsWith("/") || /^[A-Za-z]:/.test(value) || value.endsWith("/")) return false;
  return value.split("/").every((segment) => segment !== "" && segment !== "." && segment !== "..");
}

/** Stable refusal vocabulary; frames and logs carry the code, never a message. */
export type FilesRefusal =
  | "missing"
  | "unreadable"
  | "binary"
  | "unsupported-encoding"
  | "too-large"
  | "too-many-lines"
  | "not-a-file"
  | "outside-project"
  | "unsafe-link"
  | "changed"
  | "project-changed"
  | "identity-unavailable"
  | "symlink-loop"
  | "not-a-directory"
  | "malformed"
  | "unusable-location"
  | "unavailable";

/** One directory row. `linkTarget` is a display hint; every open re-checks. */
export type FilesEntryView = {
  name: string;
  kind: "dir" | "file";
  symlink: boolean;
  linkTarget?: "inside" | "outside" | "missing";
};

/** Normalize a host path to the wire form (project-relative, "/" separated). */
export function toWirePath(value: string): string {
  return value.replace(/\\/g, "/");
}
